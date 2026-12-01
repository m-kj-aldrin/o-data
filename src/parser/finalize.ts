import { assignOwnProperties, setOwnProperty } from './config.js';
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
} from '../schema/types.js';
import type {
  CsdlComplexTypeDef,
  CsdlEntityTypeDef,
  CsdlEnumDef,
  CsdlModel,
  CsdlOperationDef,
} from './parse.js';

// ============================================================================
// Finalized CSDL IR (Pass 3 -> Pass 4)
// ============================================================================

export interface FinalizedCsdlModel {
  readonly runtime: RuntimeSchema;
  readonly entityNamespaces: Readonly<Record<string, string>>;
  readonly complexNamespaces: Readonly<Record<string, string>>;
  readonly enumNamespaces: Readonly<Record<string, string>>;
}

// ============================================================================
// Deterministic Sorting & Helpers
// ============================================================================

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function getSortedKeys(record: Readonly<Record<string, unknown>>): string[] {
  const keys = Object.keys(record);
  const len = keys.length;
  if (len <= 1) {
    return keys;
  }
  for (let i = 1; i < len; i++) {
    if (keys[i - 1]! > keys[i]!) {
      return keys.sort(compareAscii);
    }
  }
  return keys;
}

function sortRecord<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  const sorted: Record<string, T> = {};
  const keys = getSortedKeys(record);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    setOwnProperty(sorted, key, record[key]!);
  }
  return sorted;
}

function getTypeRefTargets(ref: TypeRef): string | undefined {
  return ref.kind === 'primitive' ? undefined : ref.target;
}

function isValidTypeRef(
  ref: TypeRef,
  enums: ReadonlySet<string>,
  complexes: ReadonlySet<string>,
  entities: ReadonlySet<string>,
): boolean {
  switch (ref.kind) {
    case 'primitive':
      return true;
    case 'enum':
      return enums.has(ref.target);
    case 'complex':
      return complexes.has(ref.target);
    case 'entity':
      return entities.has(ref.target);
  }
}

function hasKeysInSurvivingChain(
  startFqn: string | undefined,
  entityTypes: Readonly<Record<string, CsdlEntityTypeDef>>,
): boolean {
  if (!startFqn) {
    return false;
  }
  const visited = new Set<string>();
  let curr: string | undefined = startFqn;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const def: CsdlEntityTypeDef | undefined = entityTypes[curr];
    if (!def) {
      break;
    }
    if (def.keys.length > 0) {
      return true;
    }
    curr = def.baseType;
  }
  return false;
}

function buildRuntimeKeysMap(
  fqns: readonly string[],
  defs: Readonly<Record<string, { readonly name: string; readonly namespace: string; readonly fqn: string }>>,
  primaryNamespace: string,
): {
  readonly fqnToRuntimeKey: ReadonlyMap<string, string>;
  readonly runtimeKeyToNamespace: Record<string, string>;
} {
  const shortCounts = new Map<string, number>();
  for (let i = 0; i < fqns.length; i++) {
    const shortName = defs[fqns[i]!]!.name;
    shortCounts.set(shortName, (shortCounts.get(shortName) ?? 0) + 1);
  }

  const fqnToRuntimeKey = new Map<string, string>();
  const runtimeKeyToNamespace: Record<string, string> = {};
  const usedKeys = new Set<string>();

  // Assign primary-namespace entries first so they keep clean short names on collision.
  const ordered = [...fqns].sort((a, b) => {
    const aPrimary = defs[a]!.namespace === primaryNamespace ? 0 : 1;
    const bPrimary = defs[b]!.namespace === primaryNamespace ? 0 : 1;
    if (aPrimary !== bPrimary) {
      return aPrimary - bPrimary;
    }
    return compareAscii(a, b);
  });

  for (let i = 0; i < ordered.length; i++) {
    const fqn = ordered[i]!;
    const def = defs[fqn]!;
    const count = shortCounts.get(def.name) ?? 1;
    let runtimeKey =
      count === 1 || (def.namespace === primaryNamespace && !usedKeys.has(def.name))
        ? def.name
        : def.fqn;
    if (usedKeys.has(runtimeKey)) {
      runtimeKey = fqn;
    }
    usedKeys.add(runtimeKey);
    fqnToRuntimeKey.set(fqn, runtimeKey);
    runtimeKeyToNamespace[runtimeKey] = def.namespace;
  }

  return { fqnToRuntimeKey, runtimeKeyToNamespace };
}

function remapTypeRef(
  ref: TypeRef,
  enumMap: ReadonlyMap<string, string>,
  complexMap: ReadonlyMap<string, string>,
  entityMap: ReadonlyMap<string, string>,
): TypeRef {
  const nullable = ref.nullable === true;
  const collection = ref.collection === true;

  switch (ref.kind) {
    case 'primitive':
      if (nullable) {
        return collection
          ? { kind: 'primitive', type: ref.type, nullable: true, collection: true }
          : { kind: 'primitive', type: ref.type, nullable: true };
      }
      return collection
        ? { kind: 'primitive', type: ref.type, collection: true }
        : { kind: 'primitive', type: ref.type };
    case 'enum': {
      const target = enumMap.get(ref.target) ?? ref.target;
      if (nullable) {
        return collection
          ? { kind: 'enum', target, nullable: true, collection: true }
          : { kind: 'enum', target, nullable: true };
      }
      return collection ? { kind: 'enum', target, collection: true } : { kind: 'enum', target };
    }
    case 'complex': {
      const target = complexMap.get(ref.target) ?? ref.target;
      if (nullable) {
        return collection
          ? { kind: 'complex', target, nullable: true, collection: true }
          : { kind: 'complex', target, nullable: true };
      }
      return collection ? { kind: 'complex', target, collection: true } : { kind: 'complex', target };
    }
    case 'entity': {
      const target = entityMap.get(ref.target) ?? ref.target;
      if (nullable) {
        return collection
          ? { kind: 'entity', target, nullable: true, collection: true }
          : { kind: 'entity', target, nullable: true };
      }
      return collection ? { kind: 'entity', target, collection: true } : { kind: 'entity', target };
    }
  }
}

function compareOperations(a: RuntimeOperationDef, b: RuntimeOperationDef): number {
  const boundDiff = Number(a.isBound) - Number(b.isBound);
  if (boundDiff !== 0) {
    return boundDiff;
  }
  const entDiff = compareAscii(a.bindingEntityType ?? '', b.bindingEntityType ?? '');
  if (entDiff !== 0) {
    return entDiff;
  }
  const collDiff = Number(Boolean(a.bindingCollection)) - Number(Boolean(b.bindingCollection));
  if (collDiff !== 0) {
    return collDiff;
  }
  const nameDiff = compareAscii(a.name, b.name);
  if (nameDiff !== 0) {
    return nameDiff;
  }
  const nsDiff = compareAscii(a.namespace ?? '', b.namespace ?? '');
  if (nsDiff !== 0) {
    return nsDiff;
  }
  return compareAscii(
    Object.keys(a.parameters).sort(compareAscii).join(','),
    Object.keys(b.parameters).sort(compareAscii).join(','),
  );
}

// ============================================================================
// Pass 3: Inheritance Closure, Cascade Pruning, Dead-Type GC & Invariants
// ============================================================================

/**
 * Pass 3 of the CSDL compiler.
 * Performs inheritance closure (inlining skipped/masked ancestor keys,
 * properties, navigations, and bound operations onto the nearest surviving
 * descendant with cycle protection), cascade pruning of dangling navigations
 * and operations, mark-and-sweep GC of unreachable complex/enum types, and
 * strict referential-integrity validation.
 */
export function finalizeCsdlModel(model: CsdlModel): FinalizedCsdlModel {
  const droppedEntities = model.droppedAncestors?.entityTypes ?? {};
  const droppedComplexes = model.droppedAncestors?.complexTypes ?? {};
  const droppedOps = model.droppedAncestors?.operations ?? [];

  // --------------------------------------------------------------------------
  // 3.1 Inheritance closure (with cycle protection)
  // --------------------------------------------------------------------------

  // ComplexTypes closure
  const closedComplexes: Record<string, CsdlComplexTypeDef> = {};
  for (const fqn in model.complexTypes) {
    const ct = model.complexTypes[fqn]!;
    if (ct.baseType === undefined) {
      closedComplexes[fqn] = ct;
      continue;
    }

    const visited = new Set<string>([fqn]);
    const skippedChain: CsdlComplexTypeDef[] = [];
    let nearestSurvivingBase: string | undefined;
    let danglingBase: string | undefined;
    let hitCycle = false;
    let curr: string | undefined = ct.baseType;

    while (curr) {
      if (visited.has(curr)) {
        hitCycle = true;
        break;
      }
      visited.add(curr);

      if (model.complexTypes[curr]) {
        nearestSurvivingBase = curr;
        break;
      }
      const dropped: CsdlComplexTypeDef | undefined = droppedComplexes[curr];
      if (dropped) {
        skippedChain.push(dropped);
        curr = dropped.baseType;
        continue;
      }
      danglingBase = curr;
      break;
    }

    if (skippedChain.length === 0 && !hitCycle) {
      closedComplexes[fqn] = ct;
      continue;
    }

    const resolvedBase = danglingBase ?? nearestSurvivingBase;
    if (skippedChain.length === 0) {
      const { baseType: _ignoredBase, ...ctRest } = ct;
      closedComplexes[fqn] = {
        ...ctRest,
        ...(resolvedBase !== undefined ? { baseType: resolvedBase } : {}),
      };
      continue;
    }

    const mergedProperties: Record<string, TypeRef> = {};
    const mergedNavigations: Record<string, RuntimeNavigationDef> = {};
    for (let i = skippedChain.length - 1; i >= 0; i--) {
      const anc = skippedChain[i]!;
      assignOwnProperties(mergedProperties, anc.properties);
      assignOwnProperties(mergedNavigations, anc.navigations);
    }
    assignOwnProperties(mergedProperties, ct.properties);
    assignOwnProperties(mergedNavigations, ct.navigations);

    const { baseType: _ignoredBase, ...ctRest } = ct;
    closedComplexes[fqn] = {
      ...ctRest,
      ...(resolvedBase !== undefined ? { baseType: resolvedBase } : {}),
      properties: mergedProperties,
      navigations: mergedNavigations,
    };
  }

  // Index surviving and dropped bound operations by entity FQN ONLY when droppedOps exist
  const survivingOps: CsdlOperationDef[] = [...model.actions, ...model.functions];
  let survivingOpSigsByEntity: Map<string, Set<string>> | undefined;
  let droppedOpsByEntity: Map<string, CsdlOperationDef[]> | undefined;

  if (droppedOps.length > 0) {
    droppedOpsByEntity = new Map<string, CsdlOperationDef[]>();
    for (let i = 0; i < droppedOps.length; i++) {
      const op = droppedOps[i]!;
      if (!op.isBound || !op.bindingEntityType) {
        continue;
      }
      const list = droppedOpsByEntity.get(op.bindingEntityType);
      if (list) {
        list.push(op);
      } else {
        droppedOpsByEntity.set(op.bindingEntityType, [op]);
      }
    }

    if (droppedOpsByEntity.size > 0) {
      survivingOpSigsByEntity = new Map<string, Set<string>>();
      for (let i = 0; i < survivingOps.length; i++) {
        const op = survivingOps[i]!;
        if (!op.isBound || !op.bindingEntityType) {
          continue;
        }
        let set = survivingOpSigsByEntity.get(op.bindingEntityType);
        if (!set) {
          set = new Set<string>();
          survivingOpSigsByEntity.set(op.bindingEntityType, set);
        }
        set.add(`${op.kind}:${op.bindingCollection ? '1' : '0'}:${op.name}`);
      }
    } else {
      droppedOpsByEntity = undefined;
    }
  }

  // EntityTypes closure
  const closedEntities: Record<string, CsdlEntityTypeDef> = {};
  const inlinedBoundOps: CsdlOperationDef[] = [];

  for (const fqn in model.entityTypes) {
    const et = model.entityTypes[fqn]!;
    if (et.baseType === undefined) {
      closedEntities[fqn] = et;
      continue;
    }

    const visited = new Set<string>([fqn]);
    const skippedChain: CsdlEntityTypeDef[] = [];
    let nearestSurvivingBase: string | undefined;
    let danglingBase: string | undefined;
    let hitCycle = false;
    let curr: string | undefined = et.baseType;

    while (curr) {
      if (visited.has(curr)) {
        hitCycle = true;
        break;
      }
      visited.add(curr);

      if (model.entityTypes[curr]) {
        nearestSurvivingBase = curr;
        break;
      }
      const dropped: CsdlEntityTypeDef | undefined = droppedEntities[curr];
      if (dropped) {
        skippedChain.push(dropped);
        curr = dropped.baseType;
        continue;
      }
      danglingBase = curr;
      break;
    }

    if (skippedChain.length === 0 && !hitCycle) {
      closedEntities[fqn] = et;
      continue;
    }

    const resolvedBase = danglingBase ?? nearestSurvivingBase;
    if (skippedChain.length === 0) {
      const { baseType: _ignoredBase, ...etRest } = et;
      closedEntities[fqn] = {
        ...etRest,
        ...(resolvedBase !== undefined ? { baseType: resolvedBase } : {}),
      };
      continue;
    }

    const mergedProperties: Record<string, TypeRef> = {};
    const mergedNavigations: Record<string, RuntimeNavigationDef> = {};
    for (let i = skippedChain.length - 1; i >= 0; i--) {
      const anc = skippedChain[i]!;
      assignOwnProperties(mergedProperties, anc.properties);
      assignOwnProperties(mergedNavigations, anc.navigations);
    }
    assignOwnProperties(mergedProperties, et.properties);
    assignOwnProperties(mergedNavigations, et.navigations);

    // Keys: preserve own keys, or keep inherited via surviving ancestor, else inline from nearest skipped ancestor.
    let resolvedKeys: readonly RuntimeKeyRef[] = et.keys;
    if (resolvedKeys.length === 0 && !hasKeysInSurvivingChain(nearestSurvivingBase, model.entityTypes)) {
      for (let i = 0; i < skippedChain.length; i++) {
        const anc = skippedChain[i]!;
        if (anc.keys.length > 0) {
          resolvedKeys = anc.keys;
          break;
        }
      }
    }

    // Inline bound ops from skipped ancestors onto this first surviving descendant.
    if (droppedOpsByEntity) {
      const boundOnSelfOrCloser = new Set<string>(survivingOpSigsByEntity?.get(fqn));

      for (let i = 0; i < skippedChain.length; i++) {
        const anc = skippedChain[i]!;
        const ancOps = droppedOpsByEntity.get(anc.fqn);
        if (!ancOps) {
          continue;
        }
        const newlyClaimedThisLevel = new Set<string>();
        for (let j = 0; j < ancOps.length; j++) {
          const ancOp = ancOps[j]!;
          const opKey = `${ancOp.kind}:${ancOp.bindingCollection ? '1' : '0'}:${ancOp.name}`;
          if (boundOnSelfOrCloser.has(opKey)) {
            continue;
          }
          newlyClaimedThisLevel.add(opKey);
          inlinedBoundOps.push({
            ...ancOp,
            bindingEntityType: fqn,
          });
        }
        for (const opKey of newlyClaimedThisLevel) {
          boundOnSelfOrCloser.add(opKey);
        }
      }
    }

    const { baseType: _ignoredBase, ...etRest } = et;
    closedEntities[fqn] = {
      ...etRest,
      ...(resolvedBase !== undefined ? { baseType: resolvedBase } : {}),
      keys: resolvedKeys,
      properties: mergedProperties,
      navigations: mergedNavigations,
    };
  }

  // --------------------------------------------------------------------------
  // 3.2 Cascade pruning
  // --------------------------------------------------------------------------

  const survivingEntitySet = new Set(Object.keys(closedEntities));
  const survivingComplexSet = new Set(Object.keys(closedComplexes));
  const survivingEnumSet = new Set(Object.keys(model.enums));

  // Copy-on-write navigation pruning on entities & complex types
  for (const fqn in closedEntities) {
    const et = closedEntities[fqn]!;
    let needsPrune = false;
    for (const navName in et.navigations) {
      if (!survivingEntitySet.has(et.navigations[navName]!.target)) {
        needsPrune = true;
        break;
      }
    }
    if (needsPrune) {
      const prunedNavs: Record<string, RuntimeNavigationDef> = {};
      for (const navName in et.navigations) {
        const nav = et.navigations[navName]!;
        if (survivingEntitySet.has(nav.target)) {
          setOwnProperty(prunedNavs, navName, nav);
        }
      }
      closedEntities[fqn] = { ...et, navigations: prunedNavs };
    }
  }

  for (const fqn in closedComplexes) {
    const ct = closedComplexes[fqn]!;
    let needsPrune = false;
    for (const navName in ct.navigations) {
      if (!survivingEntitySet.has(ct.navigations[navName]!.target)) {
        needsPrune = true;
        break;
      }
    }
    if (needsPrune) {
      const prunedNavs: Record<string, RuntimeNavigationDef> = {};
      for (const navName in ct.navigations) {
        const nav = ct.navigations[navName]!;
        if (survivingEntitySet.has(nav.target)) {
          setOwnProperty(prunedNavs, navName, nav);
        }
      }
      closedComplexes[fqn] = { ...ct, navigations: prunedNavs };
    }
  }

  // Prune entitySets / singletons targeting missing entities, then prune dangling navigationBindings
  const prunedEntitySets: Record<string, (typeof model.entitySets)[string]> = {};
  for (const setName in model.entitySets) {
    const setDef = model.entitySets[setName]!;
    if (survivingEntitySet.has(setDef.entityType)) {
      prunedEntitySets[setName] = setDef;
    }
  }

  const prunedSingletons: Record<string, (typeof model.singletons)[string]> = {};
  for (const sName in model.singletons) {
    const sDef = model.singletons[sName]!;
    if (survivingEntitySet.has(sDef.entityType)) {
      prunedSingletons[sName] = sDef;
    }
  }

  const flattenedNavNamesCache = new Map<string, ReadonlySet<string>>();
  const getFlattenedNavNames = (entityFqn: string): ReadonlySet<string> => {
    let cached = flattenedNavNamesCache.get(entityFqn);
    if (cached !== undefined) {
      return cached;
    }
    const navNames = new Set<string>();
    const visited = new Set<string>();
    let curr: string | undefined = entityFqn;
    while (curr && !visited.has(curr)) {
      visited.add(curr);
      const def: CsdlEntityTypeDef | undefined = closedEntities[curr];
      if (!def) {
        break;
      }
      for (const navName in def.navigations) {
        navNames.add(navName);
      }
      curr = def.baseType;
    }
    flattenedNavNamesCache.set(entityFqn, navNames);
    return navNames;
  };

  const hasNavigationOnEntity = (entityTypeFqn: string, navName: string): boolean => {
    const et = closedEntities[entityTypeFqn];
    if (!et) {
      return false;
    }
    if (et.baseType === undefined) {
      return Object.hasOwn(et.navigations, navName);
    }
    return getFlattenedNavNames(entityTypeFqn).has(navName);
  };

  const pruneContainerBindings = (
    entityTypeFqn: string,
    bindings: Readonly<Record<string, string>>,
  ): Readonly<Record<string, string>> => {
    let needsPrune = false;
    for (const bindingPath in bindings) {
      const targetContainer = bindings[bindingPath]!;
      if (
        (!Object.hasOwn(prunedEntitySets, targetContainer) &&
          !Object.hasOwn(prunedSingletons, targetContainer)) ||
        (!bindingPath.includes('/') && !hasNavigationOnEntity(entityTypeFqn, bindingPath))
      ) {
        needsPrune = true;
        break;
      }
    }
    if (!needsPrune) {
      return bindings;
    }

    const out: Record<string, string> = {};
    for (const bindingPath in bindings) {
      const targetContainer = bindings[bindingPath]!;
      if (
        !Object.hasOwn(prunedEntitySets, targetContainer) &&
        !Object.hasOwn(prunedSingletons, targetContainer)
      ) {
        continue;
      }
      if (!bindingPath.includes('/') && !hasNavigationOnEntity(entityTypeFqn, bindingPath)) {
        continue;
      }
      out[bindingPath] = targetContainer;
    }
    return out;
  };

  for (const setName in prunedEntitySets) {
    const setDef = prunedEntitySets[setName]!;
    const prunedBindings = pruneContainerBindings(setDef.entityType, setDef.navigationBindings);
    if (prunedBindings !== setDef.navigationBindings) {
      prunedEntitySets[setName] = {
        ...setDef,
        navigationBindings: prunedBindings,
      };
    }
  }
  for (const sName in prunedSingletons) {
    const sDef = prunedSingletons[sName]!;
    const prunedBindings = pruneContainerBindings(sDef.entityType, sDef.navigationBindings);
    if (prunedBindings !== sDef.navigationBindings) {
      prunedSingletons[sName] = {
        ...sDef,
        navigationBindings: prunedBindings,
      };
    }
  }

  // Prune operations whose binding entity, parameter types, or return type reference missing types
  const allCandidateOps =
    inlinedBoundOps.length > 0 ? [...survivingOps, ...inlinedBoundOps] : survivingOps;
  const prunedOps: CsdlOperationDef[] = [];
  const prunedActions: CsdlOperationDef[] = [];
  const prunedFunctions: CsdlOperationDef[] = [];
  const unboundActionFqns = new Set<string>();
  const unboundFunctionFqns = new Set<string>();

  for (let i = 0; i < allCandidateOps.length; i++) {
    const op = allCandidateOps[i]!;
    if (op.isBound) {
      if (!op.bindingEntityType || !survivingEntitySet.has(op.bindingEntityType)) {
        continue;
      }
    }
    let valid = true;
    for (const paramName in op.parameters) {
      if (!isValidTypeRef(op.parameters[paramName]!, survivingEnumSet, survivingComplexSet, survivingEntitySet)) {
        valid = false;
        break;
      }
    }
    if (!valid) {
      continue;
    }
    if (
      op.returnType !== undefined &&
      !isValidTypeRef(op.returnType, survivingEnumSet, survivingComplexSet, survivingEntitySet)
    ) {
      continue;
    }
    prunedOps.push(op);
    if (op.kind === 'action') {
      prunedActions.push(op);
      if (!op.isBound) {
        unboundActionFqns.add(op.fqn);
      }
    } else {
      prunedFunctions.push(op);
      if (!op.isBound) {
        unboundFunctionFqns.add(op.fqn);
      }
    }
  }

  // Prune actionImports / functionImports whose target unbound op is absent or shadowed by a bound op
  const prunedActionImports: Record<string, string> = {};
  for (const impName in model.actionImports) {
    const targetFqn = model.actionImports[impName]!;
    if (unboundActionFqns.has(targetFqn)) {
      prunedActionImports[impName] = targetFqn;
    }
  }

  const prunedFunctionImports: Record<string, string> = {};
  for (const impName in model.functionImports) {
    const targetFqn = model.functionImports[impName]!;
    if (unboundFunctionFqns.has(targetFqn)) {
      prunedFunctionImports[impName] = targetFqn;
    }
  }

  // --------------------------------------------------------------------------
  // 3.3 Mark-and-sweep dead-type GC for ComplexTypes & EnumTypes
  // --------------------------------------------------------------------------

  const markedComplex = new Set<string>();
  const markedEnums = new Set<string>();
  const complexWorklist: string[] = [];

  const markRef = (ref: TypeRef): void => {
    if (ref.kind === 'enum') {
      if (survivingEnumSet.has(ref.target)) {
        markedEnums.add(ref.target);
      }
    } else if (ref.kind === 'complex') {
      if (survivingComplexSet.has(ref.target) && !markedComplex.has(ref.target)) {
        markedComplex.add(ref.target);
        complexWorklist.push(ref.target);
      }
    }
  };

  for (const fqn in closedEntities) {
    const et = closedEntities[fqn]!;
    for (let i = 0; i < et.keys.length; i++) {
      markRef(et.keys[i]!.type);
    }
    for (const propName in et.properties) {
      markRef(et.properties[propName]!);
    }
  }

  for (let i = 0; i < prunedOps.length; i++) {
    const op = prunedOps[i]!;
    for (const paramName in op.parameters) {
      markRef(op.parameters[paramName]!);
    }
    if (op.returnType !== undefined) {
      markRef(op.returnType);
    }
  }

  while (complexWorklist.length > 0) {
    const ctFqn = complexWorklist.pop()!;
    const ct = closedComplexes[ctFqn];
    if (!ct) {
      continue;
    }
    if (ct.baseType && survivingComplexSet.has(ct.baseType) && !markedComplex.has(ct.baseType)) {
      markedComplex.add(ct.baseType);
      complexWorklist.push(ct.baseType);
    }
    for (const propName in ct.properties) {
      markRef(ct.properties[propName]!);
    }
  }

  const gcComplexes: Record<string, CsdlComplexTypeDef> = {};
  for (const ctFqn of markedComplex) {
    gcComplexes[ctFqn] = closedComplexes[ctFqn]!;
  }

  const gcEnums: Record<string, CsdlEnumDef> = {};
  for (const enumFqn of markedEnums) {
    gcEnums[enumFqn] = model.enums[enumFqn]!;
  }

  // --------------------------------------------------------------------------
  // 3.4 Referential-integrity verification
  // --------------------------------------------------------------------------

  const finalEntitySet = survivingEntitySet;
  const finalComplexSet = markedComplex;
  const finalEnumSet = markedEnums;
  const errors: string[] = [];

  for (const setName in prunedEntitySets) {
    const setDef = prunedEntitySets[setName]!;
    if (!finalEntitySet.has(setDef.entityType)) {
      errors.push(
        `EntitySet "${setName}" references missing EntityType "${setDef.entityType}".`,
      );
    }
    for (const navPath in setDef.navigationBindings) {
      const target = setDef.navigationBindings[navPath]!;
      if (!Object.hasOwn(prunedEntitySets, target) && !Object.hasOwn(prunedSingletons, target)) {
        errors.push(
          `EntitySet "${setName}" NavigationPropertyBinding "${navPath}" references missing target "${target}".`,
        );
      }
    }
  }

  for (const sName in prunedSingletons) {
    const sDef = prunedSingletons[sName]!;
    if (!finalEntitySet.has(sDef.entityType)) {
      errors.push(
        `Singleton "${sName}" references missing EntityType "${sDef.entityType}".`,
      );
    }
    for (const navPath in sDef.navigationBindings) {
      const target = sDef.navigationBindings[navPath]!;
      if (!Object.hasOwn(prunedEntitySets, target) && !Object.hasOwn(prunedSingletons, target)) {
        errors.push(
          `Singleton "${sName}" NavigationPropertyBinding "${navPath}" references missing target "${target}".`,
        );
      }
    }
  }

  for (const fqn in closedEntities) {
    const et = closedEntities[fqn]!;
    if (et.baseType !== undefined && !finalEntitySet.has(et.baseType)) {
      errors.push(`EntityType "${fqn}" has dangling baseType "${et.baseType}".`);
    }
    for (let i = 0; i < et.keys.length; i++) {
      const keyRef = et.keys[i]!;
      if (!isValidTypeRef(keyRef.type, finalEnumSet, finalComplexSet, finalEntitySet)) {
        errors.push(
          `EntityType "${fqn}" key "${keyRef.name}" references missing type "${getTypeRefTargets(keyRef.type) ?? ''}".`,
        );
      }
    }
    for (const propName in et.properties) {
      const propRef = et.properties[propName]!;
      if (!isValidTypeRef(propRef, finalEnumSet, finalComplexSet, finalEntitySet)) {
        errors.push(
          `EntityType "${fqn}" property "${propName}" references missing ${propRef.kind} type "${getTypeRefTargets(propRef) ?? ''}".`,
        );
      }
    }
    for (const navName in et.navigations) {
      const nav = et.navigations[navName]!;
      if (!finalEntitySet.has(nav.target)) {
        errors.push(
          `EntityType "${fqn}" navigation "${navName}" references missing EntityType "${nav.target}".`,
        );
      }
    }
  }

  for (const fqn in gcComplexes) {
    const ct = gcComplexes[fqn]!;
    if (ct.baseType !== undefined && !finalComplexSet.has(ct.baseType)) {
      errors.push(`ComplexType "${fqn}" has dangling baseType "${ct.baseType}".`);
    }
    for (const propName in ct.properties) {
      const propRef = ct.properties[propName]!;
      if (!isValidTypeRef(propRef, finalEnumSet, finalComplexSet, finalEntitySet)) {
        errors.push(
          `ComplexType "${fqn}" property "${propName}" references missing ${propRef.kind} type "${getTypeRefTargets(propRef) ?? ''}".`,
        );
      }
    }
    for (const navName in ct.navigations) {
      const nav = ct.navigations[navName]!;
      if (!finalEntitySet.has(nav.target)) {
        errors.push(
          `ComplexType "${fqn}" navigation "${navName}" references missing EntityType "${nav.target}".`,
        );
      }
    }
  }

  for (let i = 0; i < prunedOps.length; i++) {
    const op = prunedOps[i]!;
    if (op.isBound && (!op.bindingEntityType || !finalEntitySet.has(op.bindingEntityType))) {
      errors.push(
        `Bound ${op.kind} "${op.fqn}" references missing binding EntityType "${op.bindingEntityType ?? ''}".`,
      );
    }
    for (const paramName in op.parameters) {
      const paramRef = op.parameters[paramName]!;
      if (!isValidTypeRef(paramRef, finalEnumSet, finalComplexSet, finalEntitySet)) {
        errors.push(
          `${op.kind} "${op.fqn}" parameter "${paramName}" references missing ${paramRef.kind} type "${getTypeRefTargets(paramRef) ?? ''}".`,
        );
      }
    }
    if (
      op.returnType !== undefined &&
      !isValidTypeRef(op.returnType, finalEnumSet, finalComplexSet, finalEntitySet)
    ) {
      errors.push(
        `${op.kind} "${op.fqn}" returnType references missing ${op.returnType.kind} type "${getTypeRefTargets(op.returnType) ?? ''}".`,
      );
    }
  }

  for (const impName in prunedActionImports) {
    const targetFqn = prunedActionImports[impName]!;
    if (!unboundActionFqns.has(targetFqn)) {
      errors.push(
        `ActionImport "${impName}" references missing or non-unbound Action "${targetFqn}".`,
      );
    }
  }

  for (const impName in prunedFunctionImports) {
    const targetFqn = prunedFunctionImports[impName]!;
    if (!unboundFunctionFqns.has(targetFqn)) {
      errors.push(
        `FunctionImport "${impName}" references missing or non-unbound Function "${targetFqn}".`,
      );
    }
  }

  if (errors.length > 0) {
    throw new Error(
      `CSDL compiler referential-integrity verification failed:\n- ${errors.join('\n- ')}`,
    );
  }

  // --------------------------------------------------------------------------
  // 3.5 Convert to deterministic RuntimeSchema with disambiguated short keys
  // --------------------------------------------------------------------------

  const entityKeyMap = buildRuntimeKeysMap(
    Object.keys(closedEntities),
    closedEntities,
    model.namespace,
  );
  const complexKeyMap = buildRuntimeKeysMap(
    Object.keys(gcComplexes),
    gcComplexes,
    model.namespace,
  );
  const enumKeyMap = buildRuntimeKeysMap(Object.keys(gcEnums), gcEnums, model.namespace);

  const enumMap = enumKeyMap.fqnToRuntimeKey;
  const complexMap = complexKeyMap.fqnToRuntimeKey;
  const entityMap = entityKeyMap.fqnToRuntimeKey;

  const enumsOut: Record<string, RuntimeEnumDef> = {};
  for (const fqn in gcEnums) {
    const enumDef = gcEnums[fqn]!;
    const key = enumMap.get(fqn)!;
    enumsOut[key] = {
      isFlags: enumDef.isFlags,
      members: sortRecord(enumDef.members),
      ...(enumDef.namespace !== model.namespace ? { namespace: enumDef.namespace } : {}),
    };
  }

  const complexOut: Record<string, RuntimeComplexTypeDef> = {};
  for (const fqn in gcComplexes) {
    const ct = gcComplexes[fqn]!;
    const key = complexMap.get(fqn)!;
    const propKeys = getSortedKeys(ct.properties);
    const propsOut: Record<string, TypeRef> = {};
    for (let i = 0; i < propKeys.length; i++) {
      const propName = propKeys[i]!;
      setOwnProperty(
        propsOut,
        propName,
        remapTypeRef(ct.properties[propName]!, enumMap, complexMap, entityMap),
      );
    }
    const navKeys = getSortedKeys(ct.navigations);
    const navsOut: Record<string, RuntimeNavigationDef> = {};
    for (let i = 0; i < navKeys.length; i++) {
      const navName = navKeys[i]!;
      const nav = ct.navigations[navName]!;
      setOwnProperty(navsOut, navName, {
        target: entityMap.get(nav.target) ?? nav.target,
        collection: nav.collection,
        ...(nav.nullable === true ? { nullable: true } : {}),
      });
    }
    const baseKey =
      ct.baseType !== undefined ? (complexMap.get(ct.baseType) ?? ct.baseType) : undefined;
    complexOut[key] = {
      ...(baseKey !== undefined ? { baseType: baseKey } : {}),
      properties: propsOut,
      ...(navKeys.length > 0 ? { navigations: navsOut } : {}),
    };
  }

  const entitiesOut: Record<string, RuntimeEntityTypeDef> = {};
  for (const fqn in closedEntities) {
    const et = closedEntities[fqn]!;
    const key = entityMap.get(fqn)!;
    const propKeys = getSortedKeys(et.properties);
    const propsOut: Record<string, TypeRef> = {};
    for (let i = 0; i < propKeys.length; i++) {
      const propName = propKeys[i]!;
      setOwnProperty(
        propsOut,
        propName,
        remapTypeRef(et.properties[propName]!, enumMap, complexMap, entityMap),
      );
    }
    const navKeys = getSortedKeys(et.navigations);
    const navsOut: Record<string, RuntimeNavigationDef> = {};
    for (let i = 0; i < navKeys.length; i++) {
      const navName = navKeys[i]!;
      const nav = et.navigations[navName]!;
      setOwnProperty(navsOut, navName, {
        target: entityMap.get(nav.target) ?? nav.target,
        collection: nav.collection,
        ...(nav.nullable === true ? { nullable: true } : {}),
      });
    }
    const keysOut: RuntimeKeyRef[] = new Array<RuntimeKeyRef>(et.keys.length);
    for (let i = 0; i < et.keys.length; i++) {
      const k = et.keys[i]!;
      keysOut[i] = {
        name: k.name,
        type: remapTypeRef({ ...k.type, nullable: false }, enumMap, complexMap, entityMap),
      };
    }
    const baseKey =
      et.baseType !== undefined ? (entityMap.get(et.baseType) ?? et.baseType) : undefined;

    entitiesOut[key] = {
      ...(baseKey !== undefined ? { baseType: baseKey } : {}),
      ...(et.abstract ? { abstract: true } : {}),
      keys: keysOut,
      properties: propsOut,
      navigations: navsOut,
    };
  }

  const entitySetsOut: Record<string, RuntimeEntitySetDef> = {};
  for (const setName in prunedEntitySets) {
    const setDef = prunedEntitySets[setName]!;
    const sortedBindings = sortRecord(setDef.navigationBindings);
    entitySetsOut[setName] = {
      entityType: entityMap.get(setDef.entityType) ?? setDef.entityType,
      ...(Object.keys(sortedBindings).length > 0 ? { navigationBindings: sortedBindings } : {}),
    };
  }

  const singletonsOut: Record<string, RuntimeSingletonDef> = {};
  for (const sName in prunedSingletons) {
    const sDef = prunedSingletons[sName]!;
    const sortedBindings = sortRecord(sDef.navigationBindings);
    singletonsOut[sName] = {
      entityType: entityMap.get(sDef.entityType) ?? sDef.entityType,
      ...(Object.keys(sortedBindings).length > 0 ? { navigationBindings: sortedBindings } : {}),
    };
  }

  const convertOperation = (op: CsdlOperationDef): RuntimeOperationDef => {
    const paramsOut: Record<string, TypeRef> = {};
    for (const paramName in op.parameters) {
      setOwnProperty(
        paramsOut,
        paramName,
        remapTypeRef(op.parameters[paramName]!, enumMap, complexMap, entityMap),
      );
    }
    const bindingEntityKey =
      op.isBound && op.bindingEntityType !== undefined
        ? (entityMap.get(op.bindingEntityType) ?? op.bindingEntityType)
        : undefined;

    return {
      kind: op.kind,
      name: op.name,
      ...(op.namespace !== model.namespace ? { namespace: op.namespace } : {}),
      isBound: op.isBound,
      ...(op.isBound && op.bindingParameterName !== undefined
        ? { bindingParameterName: op.bindingParameterName }
        : {}),
      ...(op.isBound && bindingEntityKey !== undefined
        ? { bindingEntityType: bindingEntityKey }
        : {}),
      ...(op.isBound ? { bindingCollection: op.bindingCollection } : {}),
      parameters: paramsOut,
      ...(op.returnType !== undefined
        ? {
            returnType: remapTypeRef(op.returnType, enumMap, complexMap, entityMap),
          }
        : {}),
    };
  };

  const actionsOut = prunedActions.map(convertOperation).sort(compareOperations);
  const functionsOut = prunedFunctions.map(convertOperation).sort(compareOperations);

  const runtime: RuntimeSchema = {
    namespace: model.namespace,
    ...(model.alias !== undefined ? { alias: model.alias } : {}),
    enums: sortRecord(enumsOut),
    complexTypes: sortRecord(complexOut),
    entityTypes: sortRecord(entitiesOut),
    entitySets: sortRecord(entitySetsOut),
    singletons: sortRecord(singletonsOut),
    actions: actionsOut,
    functions: functionsOut,
    actionImports: sortRecord(prunedActionImports),
    functionImports: sortRecord(prunedFunctionImports),
  };

  return {
    runtime,
    entityNamespaces: sortRecord(entityKeyMap.runtimeKeyToNamespace),
    complexNamespaces: sortRecord(complexKeyMap.runtimeKeyToNamespace),
    enumNamespaces: sortRecord(enumKeyMap.runtimeKeyToNamespace),
  };
}
