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

const EMPTY_NAVS: Readonly<Record<string, RuntimeNavigationDef>> = Object.freeze({});
const EMPTY_OPS: readonly RuntimeOperationDef[] = Object.freeze([]);

function hasAnyOwnKey(record: Readonly<Record<string, unknown>>): boolean {
  for (const _ in record) {
    return true;
  }
  return false;
}

function assignOwnRecord<T>(target: Record<string, T>, source: Readonly<Record<string, T>>): void {
  if (!Object.hasOwn(source, '__proto__')) {
    Object.assign(target, source);
    return;
  }
  for (const key in source) {
    if (key === '__proto__') {
      Object.defineProperty(target, key, {
        value: source[key]!,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    } else {
      target[key] = source[key]!;
    }
  }
}

type BoundOpSideIndex = {
  // entityKey -> targetKey (short or qualified) -> ops
  readonly entityByShort: Map<string, Map<string, RuntimeOperationDef[]>>;
  readonly entityByQualified: Map<string, Map<string, RuntimeOperationDef[]>>;
  readonly collByShort: Map<string, Map<string, RuntimeOperationDef[]>>;
  readonly collByQualified: Map<string, Map<string, RuntimeOperationDef[]>>;
  readonly entityResolvedCache: Map<string, Map<string, readonly RuntimeOperationDef[]>>;
  readonly collResolvedCache: Map<string, Map<string, readonly RuntimeOperationDef[]>>;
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

  private readonly nsPrefix: string;
  private readonly aliasPrefix: string;
  private readonly entityCache = new Map<string, ResolvedEntityType>();
  private readonly complexCache = new Map<string, ResolvedComplexType>();
  private entitySetsByTypeCache: Map<string, string[]> | undefined;
  private boundActionsIndex: BoundOpSideIndex | undefined;
  private boundFunctionsIndex: BoundOpSideIndex | undefined;
  private unboundActionsByShort: Map<string, RuntimeOperationDef> | undefined;
  private unboundActionsByQualified: Map<string, RuntimeOperationDef> | undefined;
  private unboundFunctionsByShort: Map<string, RuntimeOperationDef[]> | undefined;
  private unboundFunctionsByQualified: Map<string, RuntimeOperationDef[]> | undefined;

  public constructor(schema: RuntimeSchema) {
    this.schema = schema;
    this.nsPrefix = schema.namespace ? `${schema.namespace}.` : '';
    this.aliasPrefix = schema.alias ? `${schema.alias}.` : '';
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
    const cachedDirect = this.entityCache.get(name);
    if (cachedDirect) {
      return cachedDirect;
    }

    const key = this.resolveKey(name, this.schema.entityTypes);
    if (!key) {
      return undefined;
    }

    const cached = this.entityCache.get(key);
    if (cached) {
      if (name !== key) {
        this.entityCache.set(name, cached);
      }
      return cached;
    }

    const leaf = this.schema.entityTypes[key]!;
    if (leaf.baseType === undefined) {
      const resolved: ResolvedEntityType = {
        name: key,
        abstract: leaf.abstract ?? false,
        keys: leaf.keys,
        properties: leaf.properties,
        navigations: leaf.navigations,
      };
      this.entityCache.set(key, resolved);
      if (name !== key) {
        this.entityCache.set(name, resolved);
      }
      return resolved;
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
    let anyAncestorProps = false;
    let anyAncestorNavs = false;
    for (let i = 0; i < chain.length - 1; i++) {
      const itemDef = chain[i]!.def;
      if (itemDef.keys.length > 0) {
        keys = itemDef.keys;
      }
      if (!anyAncestorProps && hasAnyOwnKey(itemDef.properties)) {
        anyAncestorProps = true;
      }
      if (!anyAncestorNavs && hasAnyOwnKey(itemDef.navigations)) {
        anyAncestorNavs = true;
      }
    }
    if (leaf.keys.length > 0) {
      keys = leaf.keys;
    }

    let properties: Readonly<Record<string, TypeRef>>;
    if (!anyAncestorProps) {
      properties = leaf.properties;
    } else {
      const mergedProps: Record<string, TypeRef> = {};
      for (let i = 0; i < chain.length; i++) {
        assignOwnRecord(mergedProps, chain[i]!.def.properties);
      }
      properties = mergedProps;
    }

    let navigations: Readonly<Record<string, RuntimeNavigationDef>>;
    if (!anyAncestorNavs) {
      navigations = leaf.navigations;
    } else {
      const mergedNavs: Record<string, RuntimeNavigationDef> = {};
      for (let i = 0; i < chain.length; i++) {
        assignOwnRecord(mergedNavs, chain[i]!.def.navigations);
      }
      navigations = mergedNavs;
    }

    const resolved: ResolvedEntityType = {
      name: key,
      baseType: leaf.baseType,
      abstract: leaf.abstract ?? false,
      keys,
      properties,
      navigations,
    };

    this.entityCache.set(key, resolved);
    if (name !== key) {
      this.entityCache.set(name, resolved);
    }
    return resolved;
  }

  public getComplexType(name: string): ResolvedComplexType | undefined {
    const cachedDirect = this.complexCache.get(name);
    if (cachedDirect) {
      return cachedDirect;
    }

    const key = this.resolveKey(name, this.schema.complexTypes);
    if (!key) {
      return undefined;
    }

    const cached = this.complexCache.get(key);
    if (cached) {
      if (name !== key) {
        this.complexCache.set(name, cached);
      }
      return cached;
    }

    const leaf = this.schema.complexTypes[key]!;
    if (leaf.baseType === undefined) {
      const resolved: ResolvedComplexType = {
        name: key,
        properties: leaf.properties,
        navigations: leaf.navigations ?? EMPTY_NAVS,
      };
      this.complexCache.set(key, resolved);
      if (name !== key) {
        this.complexCache.set(name, resolved);
      }
      return resolved;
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

    let anyAncestorProps = false;
    let anyAncestorNavs = false;
    for (let i = 0; i < chain.length - 1; i++) {
      const itemDef = chain[i]!.def;
      if (!anyAncestorProps && hasAnyOwnKey(itemDef.properties)) {
        anyAncestorProps = true;
      }
      if (!anyAncestorNavs && itemDef.navigations && hasAnyOwnKey(itemDef.navigations)) {
        anyAncestorNavs = true;
      }
    }

    let properties: Readonly<Record<string, TypeRef>>;
    if (!anyAncestorProps) {
      properties = leaf.properties;
    } else {
      const mergedProps: Record<string, TypeRef> = {};
      for (let i = 0; i < chain.length; i++) {
        assignOwnRecord(mergedProps, chain[i]!.def.properties);
      }
      properties = mergedProps;
    }

    let navigations: Readonly<Record<string, RuntimeNavigationDef>>;
    if (!anyAncestorNavs) {
      navigations = leaf.navigations ?? EMPTY_NAVS;
    } else {
      const mergedNavs: Record<string, RuntimeNavigationDef> = {};
      for (let i = 0; i < chain.length; i++) {
        const navs = chain[i]!.def.navigations;
        if (navs) {
          assignOwnRecord(mergedNavs, navs);
        }
      }
      navigations = mergedNavs;
    }

    const resolved: ResolvedComplexType = {
      name: key,
      baseType: leaf.baseType,
      properties,
      navigations,
    };

    this.complexCache.set(key, resolved);
    if (name !== key) {
      this.complexCache.set(name, resolved);
    }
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
        (Object.hasOwn(this.schema.entitySets, boundTarget) ||
          Object.hasOwn(this.schema.singletons, boundTarget))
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
    const sideIndex = this.getBoundActionsIndex();
    const overloads = this.resolveBoundFromIndex(sideIndex, entityType, name, collection);
    return overloads[0];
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
    const sideIndex = this.getBoundFunctionsIndex();
    return this.resolveBoundFromIndex(sideIndex, entityType, name, collection);
  }

  /** Resolves an unbound action via `actionImports`. */
  public resolveUnboundAction(name: string): RuntimeOperationDef | undefined {
    const importTarget = this.schema.actionImports[name];
    if (!importTarget) {
      return undefined;
    }
    this.ensureUnboundActionsIndex();
    return importTarget.includes('.')
      ? this.unboundActionsByQualified!.get(importTarget)
      : this.unboundActionsByShort!.get(importTarget);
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
      return EMPTY_OPS;
    }
    this.ensureUnboundFunctionsIndex();
    const matches = importTarget.includes('.')
      ? this.unboundFunctionsByQualified!.get(importTarget)
      : this.unboundFunctionsByShort!.get(importTarget);
    return matches ?? EMPTY_OPS;
  }

  /** Picks the best-matching overload given optional `paramNames`. */
  public pickOverload(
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
    for (let i = 0; i < overloads.length; i++) {
      const op = overloads[i]!;
      const opKeys = Object.keys(op.parameters);
      if (opKeys.length === providedSet.size && opKeys.every((k) => providedSet.has(k))) {
        return op;
      }
    }

    // 2. Compatible subset (all provided keys valid, all required params present)
    for (let i = 0; i < overloads.length; i++) {
      const op = overloads[i]!;
      const allProvidedKnown = paramNames.every((p) => Object.hasOwn(op.parameters, p));
      if (!allProvidedKnown) {
        continue;
      }
      let allRequiredPresent = true;
      for (const paramName in op.parameters) {
        if (op.parameters[paramName]!.nullable !== true && !providedSet.has(paramName)) {
          allRequiredPresent = false;
          break;
        }
      }
      if (allRequiredPresent) {
        return op;
      }
    }

    return overloads[0];
  }

  /** Returns the namespace-qualified name for an operation (`<namespace>.<name>`). */
  public getOperationQualifiedName(op: RuntimeOperationDef): string {
    const ns = op.namespace ?? this.schema.namespace;
    if (!ns || op.name.includes('.')) {
      return op.name;
    }
    return `${ns}.${op.name}`;
  }

  private appendBoundEntry(
    entityMap: Map<string, Map<string, RuntimeOperationDef[]>>,
    entityKey: string,
    targetKey: string,
    op: RuntimeOperationDef,
  ): void {
    let opMap = entityMap.get(entityKey);
    if (!opMap) {
      opMap = new Map<string, RuntimeOperationDef[]>();
      entityMap.set(entityKey, opMap);
    }
    let list = opMap.get(targetKey);
    if (!list) {
      opMap.set(targetKey, [op]);
    } else if (list[list.length - 1] !== op) {
      list.push(op);
    }
  }

  private buildBoundSideIndex(operations: readonly RuntimeOperationDef[]): BoundOpSideIndex {
    const entityByShort = new Map<string, Map<string, RuntimeOperationDef[]>>();
    const entityByQualified = new Map<string, Map<string, RuntimeOperationDef[]>>();
    const collByShort = new Map<string, Map<string, RuntimeOperationDef[]>>();
    const collByQualified = new Map<string, Map<string, RuntimeOperationDef[]>>();

    for (let i = 0; i < operations.length; i++) {
      const op = operations[i]!;
      if (!op.isBound || !op.bindingEntityType) {
        continue;
      }
      const boundEntity =
        this.resolveKey(op.bindingEntityType, this.schema.entityTypes) ??
        this.stripQualifier(op.bindingEntityType);
      const shortMap = op.bindingCollection ? collByShort : entityByShort;
      const qualMap = op.bindingCollection ? collByQualified : entityByQualified;

      this.appendBoundEntry(shortMap, boundEntity, op.name, op);
      this.appendBoundEntry(qualMap, boundEntity, this.getOperationQualifiedName(op), op);
      if (this.aliasPrefix) {
        this.appendBoundEntry(qualMap, boundEntity, `${this.aliasPrefix}${op.name}`, op);
      }
      if (!op.namespace && this.nsPrefix) {
        this.appendBoundEntry(qualMap, boundEntity, `${this.nsPrefix}${op.name}`, op);
      }
      this.appendBoundEntry(qualMap, boundEntity, op.name, op);
    }

    return {
      entityByShort,
      entityByQualified,
      collByShort,
      collByQualified,
      entityResolvedCache: new Map<string, Map<string, readonly RuntimeOperationDef[]>>(),
      collResolvedCache: new Map<string, Map<string, readonly RuntimeOperationDef[]>>(),
    };
  }

  private getBoundActionsIndex(): BoundOpSideIndex {
    if (!this.boundActionsIndex) {
      this.boundActionsIndex = this.buildBoundSideIndex(this.schema.actions);
    }
    return this.boundActionsIndex;
  }

  private getBoundFunctionsIndex(): BoundOpSideIndex {
    if (!this.boundFunctionsIndex) {
      this.boundFunctionsIndex = this.buildBoundSideIndex(this.schema.functions);
    }
    return this.boundFunctionsIndex;
  }

  private resolveBoundFromIndex(
    sideIndex: BoundOpSideIndex,
    entityType: string,
    name: string,
    collection: boolean,
  ): readonly RuntimeOperationDef[] {
    const startKey =
      this.resolveKey(entityType, this.schema.entityTypes) ?? this.stripQualifier(entityType);
    const cacheRoot = collection ? sideIndex.collResolvedCache : sideIndex.entityResolvedCache;
    let perEntityCache = cacheRoot.get(startKey);
    if (perEntityCache) {
      const cached = perEntityCache.get(name);
      if (cached !== undefined) {
        return cached;
      }
    }

    const byEntity = name.includes('.')
      ? collection
        ? sideIndex.collByQualified
        : sideIndex.entityByQualified
      : collection
        ? sideIndex.collByShort
        : sideIndex.entityByShort;

    let result: readonly RuntimeOperationDef[] = EMPTY_OPS;
    if (byEntity.size > 0) {
      const visited = new Set<string>();
      let currType: string | undefined = startKey;

      while (currType && !visited.has(currType)) {
        visited.add(currType);
        const matches = byEntity.get(currType)?.get(name);
        if (matches && matches.length > 0) {
          result = matches;
          break;
        }
        const def: RuntimeEntityTypeDef | undefined = this.schema.entityTypes[currType];
        currType = def?.baseType
          ? (this.resolveKey(def.baseType, this.schema.entityTypes) ??
              this.stripQualifier(def.baseType))
          : undefined;
      }
    }

    if (!perEntityCache) {
      perEntityCache = new Map<string, readonly RuntimeOperationDef[]>();
      cacheRoot.set(startKey, perEntityCache);
    }
    perEntityCache.set(name, result);
    return result;
  }

  private ensureUnboundActionsIndex(): void {
    if (this.unboundActionsByShort) {
      return;
    }
    const byShort = new Map<string, RuntimeOperationDef>();
    const byQual = new Map<string, RuntimeOperationDef>();
    const actions = this.schema.actions;

    for (let i = 0; i < actions.length; i++) {
      const op = actions[i]!;
      if (op.isBound) {
        continue;
      }
      if (!byShort.has(op.name)) {
        byShort.set(op.name, op);
      }
      const qual = this.getOperationQualifiedName(op);
      if (!byQual.has(qual)) {
        byQual.set(qual, op);
      }
      if (this.aliasPrefix) {
        const aliasQual = `${this.aliasPrefix}${op.name}`;
        if (!byQual.has(aliasQual)) {
          byQual.set(aliasQual, op);
        }
      }
      if (!op.namespace && this.nsPrefix) {
        const nsQual = `${this.nsPrefix}${op.name}`;
        if (!byQual.has(nsQual)) {
          byQual.set(nsQual, op);
        }
      }
      if (!byQual.has(op.name)) {
        byQual.set(op.name, op);
      }
    }

    this.unboundActionsByShort = byShort;
    this.unboundActionsByQualified = byQual;
  }

  private ensureUnboundFunctionsIndex(): void {
    if (this.unboundFunctionsByShort) {
      return;
    }
    const byShort = new Map<string, RuntimeOperationDef[]>();
    const byQual = new Map<string, RuntimeOperationDef[]>();
    const functions = this.schema.functions;

    const pushUnique = (map: Map<string, RuntimeOperationDef[]>, key: string, op: RuntimeOperationDef): void => {
      let list = map.get(key);
      if (!list) {
        map.set(key, [op]);
      } else if (list[list.length - 1] !== op) {
        list.push(op);
      }
    };

    for (let i = 0; i < functions.length; i++) {
      const op = functions[i]!;
      if (op.isBound) {
        continue;
      }
      pushUnique(byShort, op.name, op);
      pushUnique(byQual, this.getOperationQualifiedName(op), op);
      if (this.aliasPrefix) {
        pushUnique(byQual, `${this.aliasPrefix}${op.name}`, op);
      }
      if (!op.namespace && this.nsPrefix) {
        pushUnique(byQual, `${this.nsPrefix}${op.name}`, op);
      }
      pushUnique(byQual, op.name, op);
    }

    this.unboundFunctionsByShort = byShort;
    this.unboundFunctionsByQualified = byQual;
  }

  private getEntitySetsByTypeMap(): Map<string, string[]> {
    if (this.entitySetsByTypeCache) {
      return this.entitySetsByTypeCache;
    }
    const map = new Map<string, string[]>();
    const sets = this.schema.entitySets;
    for (const setName in sets) {
      const setDef = sets[setName]!;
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
    if (Object.hasOwn(map, name)) {
      return name;
    }
    const stripped = this.stripQualifier(name);
    return stripped !== name && Object.hasOwn(map, stripped) ? stripped : undefined;
  }

  private stripQualifier(name: string): string {
    if (this.nsPrefix && name.startsWith(this.nsPrefix)) {
      return name.slice(this.nsPrefix.length);
    }
    if (this.aliasPrefix && name.startsWith(this.aliasPrefix)) {
      return name.slice(this.aliasPrefix.length);
    }
    return name;
  }
}
