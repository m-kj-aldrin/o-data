import type {
  RuntimeComplexTypeDef,
  RuntimeEntitySetDef,
  RuntimeEntityTypeDef,
  RuntimeEnumDef,
  RuntimeKeyRef,
  RuntimeNavigationDef,
  RuntimeOperationDef,
  RuntimeSchema,
  RuntimeSingletonDef,
  TypeRef,
} from './types.js';

/** Flattened EntityType definition with inherited keys, properties, and navigations resolved. */
export type ResolvedEntityType = {
  readonly name: string;
  readonly baseType?: string;
  readonly abstract: boolean;
  readonly keys: readonly RuntimeKeyRef[];
  readonly properties: Readonly<Record<string, TypeRef>>;
  readonly navigations: Readonly<Record<string, RuntimeNavigationDef>>;
};

/** Flattened ComplexType definition with inherited properties and navigations resolved. */
export type ResolvedComplexType = {
  readonly name: string;
  readonly baseType?: string;
  readonly properties: Readonly<Record<string, TypeRef>>;
  readonly navigations: Readonly<Record<string, RuntimeNavigationDef>>;
};

const schemaIndexCache = new WeakMap<RuntimeSchema, SchemaIndex>();

/**
 * Returns a cached `SchemaIndex` for the given `RuntimeSchema`.
 * Cached in a `WeakMap` so each schema's inheritance closures and lookup tables are computed lazily once.
 */
export function getSchemaIndex(schema: RuntimeSchema): SchemaIndex {
  let index = schemaIndexCache.get(schema);
  if (!index) {
    index = new SchemaIndex(schema);
    schemaIndexCache.set(schema, index);
  }
  return index;
}

/**
 * Runtime index over a `RuntimeSchema` providing cycle-safe `baseType` closure,
 * `NavigationPropertyBinding`-aware target EntitySet resolution, and bound/unbound operation lookup.
 */
export class SchemaIndex {
  public readonly schema: RuntimeSchema;

  private readonly entityCache = new Map<string, ResolvedEntityType>();
  private readonly complexCache = new Map<string, ResolvedComplexType>();
  private entitySetsByTypeCache: Map<string, string[]> | undefined;

  public constructor(schema: RuntimeSchema) {
    this.schema = schema;
  }

  public getEnum(name: string): RuntimeEnumDef | undefined {
    const key = this.resolveKey(name, this.schema.enums);
    return key ? this.schema.enums[key] : undefined;
  }

  public getEntitySet(name: string): RuntimeEntitySetDef | undefined {
    return this.schema.entitySets[name];
  }

  public getSingleton(name: string): RuntimeSingletonDef | undefined {
    return this.schema.singletons[name];
  }

  public getEntityType(name: string): ResolvedEntityType | undefined {
    const key = this.resolveKey(name, this.schema.entityTypes);
    if (!key) {
      return undefined;
    }

    const cached = this.entityCache.get(key);
    if (cached) {
      return cached;
    }

    const chain: Array<{ readonly name: string; readonly def: RuntimeEntityTypeDef }> = [];
    const visited = new Set<string>();
    let currKey: string | undefined = key;

    while (currKey && !visited.has(currKey)) {
      visited.add(currKey);
      const def: RuntimeEntityTypeDef | undefined = this.schema.entityTypes[currKey];
      if (!def) {
        break;
      }
      chain.push({ name: currKey, def });
      currKey = def.baseType ? this.resolveKey(def.baseType, this.schema.entityTypes) : undefined;
    }

    chain.reverse();

    let keys: readonly RuntimeKeyRef[] = [];
    const properties: Record<string, TypeRef> = {};
    const navigations: Record<string, RuntimeNavigationDef> = {};

    for (const item of chain) {
      if (item.def.keys.length > 0) {
        keys = item.def.keys;
      }
      Object.assign(properties, item.def.properties);
      Object.assign(navigations, item.def.navigations);
    }

    const leaf = this.schema.entityTypes[key]!;
    const resolved: ResolvedEntityType = {
      name: key,
      ...(leaf.baseType !== undefined ? { baseType: leaf.baseType } : {}),
      abstract: leaf.abstract ?? false,
      keys,
      properties,
      navigations,
    };

    this.entityCache.set(key, resolved);
    return resolved;
  }

  public getComplexType(name: string): ResolvedComplexType | undefined {
    const key = this.resolveKey(name, this.schema.complexTypes);
    if (!key) {
      return undefined;
    }

    const cached = this.complexCache.get(key);
    if (cached) {
      return cached;
    }

    const chain: Array<{ readonly name: string; readonly def: RuntimeComplexTypeDef }> = [];
    const visited = new Set<string>();
    let currKey: string | undefined = key;

    while (currKey && !visited.has(currKey)) {
      visited.add(currKey);
      const def: RuntimeComplexTypeDef | undefined = this.schema.complexTypes[currKey];
      if (!def) {
        break;
      }
      chain.push({ name: currKey, def });
      currKey = def.baseType ? this.resolveKey(def.baseType, this.schema.complexTypes) : undefined;
    }

    chain.reverse();

    const properties: Record<string, TypeRef> = {};
    const navigations: Record<string, RuntimeNavigationDef> = {};

    for (const item of chain) {
      Object.assign(properties, item.def.properties);
      if (item.def.navigations) {
        Object.assign(navigations, item.def.navigations);
      }
    }

    const leaf = this.schema.complexTypes[key]!;
    const resolved: ResolvedComplexType = {
      name: key,
      ...(leaf.baseType !== undefined ? { baseType: leaf.baseType } : {}),
      properties,
      navigations,
    };

    this.complexCache.set(key, resolved);
    return resolved;
  }

  /** Returns `true` if `subType` equals `superType` or inherits from it along `baseType`. */
  public isSubTypeOf(subType: string, superType: string): boolean {
    const subKey = this.resolveKey(subType, this.schema.entityTypes);
    const superKey = this.resolveKey(superType, this.schema.entityTypes);
    if (!subKey || !superKey) {
      return false;
    }

    const visited = new Set<string>();
    let curr: string | undefined = subKey;
    while (curr && !visited.has(curr)) {
      if (curr === superKey) {
        return true;
      }
      visited.add(curr);
      const def: RuntimeEntityTypeDef | undefined = this.schema.entityTypes[curr];
      curr = def?.baseType ? this.resolveKey(def.baseType, this.schema.entityTypes) : undefined;
    }

    return false;
  }

  /** Lists all EntitySet names whose `entityType` resolves to `entityType`. */
  public getEntitySetsForType(entityType: string): readonly string[] {
    const map = this.getEntitySetsByTypeMap();
    const key = this.resolveKey(entityType, this.schema.entityTypes) ?? this.stripQualifier(entityType);
    return map.get(key) ?? [];
  }

  /**
   * Resolves the target EntitySet (or Singleton) for a navigation property from `fromContainer`.
   * Checks explicit `navigationBindings` on the container first, then falls back to a unique
   * concrete EntitySet matching `targetType`. Returns `undefined` for abstract or ambiguous
   * multi-set targets without an explicit binding.
   */
  public resolveNavigationTargetEntitySet(
    fromContainer: string,
    navName: string,
    targetType?: string,
  ): string | undefined {
    const container = this.schema.entitySets[fromContainer] ?? this.schema.singletons[fromContainer];

    if (container?.navigationBindings) {
      const boundTarget = container.navigationBindings[navName];
      if (
        boundTarget !== undefined &&
        (boundTarget in this.schema.entitySets || boundTarget in this.schema.singletons)
      ) {
        return boundTarget;
      }
    }

    let rawTarget = targetType;
    if (!rawTarget && container) {
      const containerEntity = this.getEntityType(container.entityType);
      rawTarget = containerEntity?.navigations[navName]?.target;
    }

    if (!rawTarget) {
      return undefined;
    }

    const normalizedTarget =
      this.resolveKey(rawTarget, this.schema.entityTypes) ?? this.stripQualifier(rawTarget);
    const targetDef = this.getEntityType(normalizedTarget);

    if (targetDef?.abstract) {
      return undefined;
    }

    const matchingSets = this.getEntitySetsByTypeMap().get(normalizedTarget);
    if (!matchingSets || matchingSets.length !== 1) {
      return undefined;
    }

    return matchingSets[0];
  }

  /**
   * Resolves a bound action on `entityType` (walking `baseType` with cycle protection),
   * distinguishing entity-bound (`collection = false`) vs collection-bound (`collection = true`).
   */
  public resolveBoundAction(
    entityType: string,
    name: string,
    collection = false,
  ): RuntimeOperationDef | undefined {
    return this.resolveBoundOperation(this.schema.actions, entityType, name, collection);
  }

  /**
   * Resolves a bound function on `entityType` (walking `baseType` with cycle protection),
   * distinguishing entity-bound (`collection = false`) vs collection-bound (`collection = true`),
   * and optionally disambiguating parameter overloads via `paramNames`.
   */
  public resolveBoundFunction(
    entityType: string,
    name: string,
    collection = false,
    paramNames?: readonly string[],
  ): RuntimeOperationDef | undefined {
    const overloads = this.resolveBoundFunctionOverloads(entityType, name, collection);
    return this.pickOverload(overloads, paramNames);
  }

  /**
   * Returns all bound function overloads matching `(entityType, collection, name)` at the
   * closest inheritance level along the `baseType` chain.
   */
  public resolveBoundFunctionOverloads(
    entityType: string,
    name: string,
    collection = false,
  ): readonly RuntimeOperationDef[] {
    return this.resolveBoundOperationOverloads(this.schema.functions, entityType, name, collection);
  }

  /** Resolves an unbound action via `actionImports`. */
  public resolveUnboundAction(name: string): RuntimeOperationDef | undefined {
    const importTarget = this.schema.actionImports[name];
    if (!importTarget) {
      return undefined;
    }
    return this.schema.actions.find(
      (op) => !op.isBound && this.matchesOperationTarget(op, importTarget),
    );
  }

  /** Resolves an unbound function via `functionImports`, optionally disambiguating by `paramNames`. */
  public resolveUnboundFunction(
    name: string,
    paramNames?: readonly string[],
  ): RuntimeOperationDef | undefined {
    const overloads = this.resolveUnboundFunctionOverloads(name);
    return this.pickOverload(overloads, paramNames);
  }

  /** Returns all unbound function overloads matching a `functionImports` entry. */
  public resolveUnboundFunctionOverloads(name: string): readonly RuntimeOperationDef[] {
    const importTarget = this.schema.functionImports[name];
    if (!importTarget) {
      return [];
    }
    return this.schema.functions.filter(
      (op) => !op.isBound && this.matchesOperationTarget(op, importTarget),
    );
  }

  /** Returns the namespace-qualified name for an operation (`<namespace>.<name>`). */
  public getOperationQualifiedName(op: RuntimeOperationDef): string {
    const ns = op.namespace ?? this.schema.namespace;
    if (!ns || op.name.includes('.')) {
      return op.name;
    }
    return `${ns}.${op.name}`;
  }

  private resolveBoundOperation(
    operations: readonly RuntimeOperationDef[],
    entityType: string,
    name: string,
    collection: boolean,
  ): RuntimeOperationDef | undefined {
    const overloads = this.resolveBoundOperationOverloads(operations, entityType, name, collection);
    return overloads[0];
  }

  private resolveBoundOperationOverloads(
    operations: readonly RuntimeOperationDef[],
    entityType: string,
    name: string,
    collection: boolean,
  ): readonly RuntimeOperationDef[] {
    const startKey =
      this.resolveKey(entityType, this.schema.entityTypes) ?? this.stripQualifier(entityType);
    const visited = new Set<string>();
    let currType: string | undefined = startKey;

    while (currType && !visited.has(currType)) {
      visited.add(currType);

      const matches = operations.filter((op) => {
        if (!op.isBound) {
          return false;
        }
        if (Boolean(op.bindingCollection) !== Boolean(collection)) {
          return false;
        }
        if (!op.bindingEntityType) {
          return false;
        }
        const boundEntity =
          this.resolveKey(op.bindingEntityType, this.schema.entityTypes) ??
          this.stripQualifier(op.bindingEntityType);
        if (boundEntity !== currType) {
          return false;
        }
        return this.matchesOperationTarget(op, name);
      });

      if (matches.length > 0) {
        return matches;
      }

      const def: RuntimeEntityTypeDef | undefined = this.schema.entityTypes[currType];
      currType = def?.baseType
        ? (this.resolveKey(def.baseType, this.schema.entityTypes) ??
            this.stripQualifier(def.baseType))
        : undefined;
    }

    return [];
  }

  private pickOverload(
    overloads: readonly RuntimeOperationDef[],
    paramNames?: readonly string[],
  ): RuntimeOperationDef | undefined {
    if (overloads.length === 0) {
      return undefined;
    }
    if (!paramNames || overloads.length === 1) {
      return overloads[0];
    }

    const providedSet = new Set(paramNames);

    // 1. Exact key match
    for (const op of overloads) {
      const opKeys = Object.keys(op.parameters);
      if (opKeys.length === providedSet.size && opKeys.every((k) => providedSet.has(k))) {
        return op;
      }
    }

    // 2. Compatible subset (all provided keys valid, all required params present)
    for (const op of overloads) {
      const allProvidedKnown = paramNames.every((p) => p in op.parameters);
      if (!allProvidedKnown) {
        continue;
      }
      const allRequiredPresent = Object.entries(op.parameters).every(
        ([paramName, ref]) => ref.nullable === true || providedSet.has(paramName),
      );
      if (allRequiredPresent) {
        return op;
      }
    }

    return overloads[0];
  }

  private matchesOperationTarget(op: RuntimeOperationDef, target: string): boolean {
    if (!target.includes('.')) {
      return op.name === target;
    }
    if (this.getOperationQualifiedName(op) === target) {
      return true;
    }
    if (this.schema.alias && `${this.schema.alias}.${op.name}` === target) {
      return true;
    }
    if (!op.namespace && this.schema.namespace && `${this.schema.namespace}.${op.name}` === target) {
      return true;
    }
    return op.name === target;
  }

  private getEntitySetsByTypeMap(): Map<string, string[]> {
    if (this.entitySetsByTypeCache) {
      return this.entitySetsByTypeCache;
    }
    const map = new Map<string, string[]>();
    for (const [setName, setDef] of Object.entries(this.schema.entitySets)) {
      const normalized =
        this.resolveKey(setDef.entityType, this.schema.entityTypes) ??
        this.stripQualifier(setDef.entityType);
      const list = map.get(normalized);
      if (list) {
        list.push(setName);
      } else {
        map.set(normalized, [setName]);
      }
    }
    this.entitySetsByTypeCache = map;
    return map;
  }

  private resolveKey<T>(name: string, map: Readonly<Record<string, T>>): string | undefined {
    if (name in map) {
      return name;
    }
    const stripped = this.stripQualifier(name);
    return stripped in map ? stripped : undefined;
  }

  private stripQualifier(name: string): string {
    if (this.schema.namespace) {
      const nsPrefix = `${this.schema.namespace}.`;
      if (name.startsWith(nsPrefix)) {
        return name.slice(nsPrefix.length);
      }
    }
    if (this.schema.alias) {
      const aliasPrefix = `${this.schema.alias}.`;
      if (name.startsWith(aliasPrefix)) {
        return name.slice(aliasPrefix.length);
      }
    }
    return name;
  }
}
