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

function sortRecord<T>(record: Readonly<Record<string, T>>): Record<string, T> {
  const sorted: Record<string, T> = {};
  for (const key of Object.keys(record).sort(compareAscii)) {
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

function computeFlattenedNavigationNames(
  entityFqn: string,
  entityTypes: Readonly<Record<string, CsdlEntityTypeDef>>,
): ReadonlySet<string> {
  const navNames = new Set<string>();
  const visited = new Set<string>();
  let curr: string | undefined = entityFqn;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const def: CsdlEntityTypeDef | undefined = entityTypes[curr];
    if (!def) {
      break;
    }
    for (const navName of Object.keys(def.navigations)) {
      navNames.add(navName);
    }
    curr = def.baseType;
  }
  return navNames;
}

function hasKeysInSurvivingChain(
  startFqn: string | undefined,
  entityTypes: Readonly<Record<string, CsdlEntityTypeDef>>,
): boolean {
  const visited = new Set<string>();
  let curr = startFqn;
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
  for (const fqn of fqns) {
    const shortName = defs[fqn]!.name;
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

  for (const fqn of ordered) {
    const def = defs[fqn]!;
    const count = shortCounts.get(def.name) ?? 1;
    let runtimeKey = count === 1 || (def.namespace === primaryNamespace && !usedKeys.has(def.name))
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
  const nullableSuffix = ref.nullable === true ? ({ nullable: true } as const) : {};
  const collectionSuffix = ref.collection === true ? ({ collection: true } as const) : {};

  switch (ref.kind) {
    case 'primitive':
      return {
        kind: 'primitive',
        type: ref.type,
        ...nullableSuffix,
        ...collectionSuffix,
      };
    case 'enum':
      return {
        kind: 'enum',
        target: enumMap.get(ref.target) ?? ref.target,
        ...nullableSuffix,
        ...collectionSuffix,
      };
    case 'complex':
      return {
        kind: 'complex',
        target: complexMap.get(ref.target) ?? ref.target,
        ...nullableSuffix,
        ...collectionSuffix,
      };
    case 'entity':
      return {
        kind: 'entity',
        target: entityMap.get(ref.target) ?? ref.target,
        ...nullableSuffix,
        ...collectionSuffix,
      };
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
  for (const [fqn, ct] of Object.entries(model.complexTypes)) {
    const visited = new Set<string>([fqn]);
    const skippedChain: CsdlComplexTypeDef[] = [];
    let nearestSurvivingBase: string | undefined;
    let danglingBase: string | undefined;
    let curr = ct.baseType;

    while (curr) {
      if (visited.has(curr)) {
        // Cycle hit: break back-edge cleanly rather than looping or emitting cyclic baseType.
        break;
      }
      visited.add(curr);

      if (model.complexTypes[curr]) {
        nearestSurvivingBase = curr;
        break;
      }
      const dropped = droppedComplexes[curr];
      if (dropped) {
        skippedChain.push(dropped);
        curr = dropped.baseType;
        continue;
      }
      // Neither surviving nor excluded/dropped ancestor -> genuinely dangling baseType.
      danglingBase = curr;
      break;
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

    const resolvedBase = danglingBase ?? nearestSurvivingBase;
    const { baseType: _ignoredBase, ...ctRest } = ct;
    closedComplexes[fqn] = {
      ...ctRest,
      ...(resolvedBase !== undefined ? { baseType: resolvedBase } : {}),
      properties: mergedProperties,
      navigations: mergedNavigations,
    };
  }

  // Index surviving and dropped bound operations by entity FQN for inheritance closure
  const survivingOps: CsdlOperationDef[] = [...model.actions, ...model.functions];
  const survivingOpSigsByEntity = new Map<string, Set<string>>();
  for (const op of survivingOps) {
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

  const droppedOpsByEntity = new Map<string, CsdlOperationDef[]>();
  for (const op of droppedOps) {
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

  // EntityTypes closure
  const closedEntities: Record<string, CsdlEntityTypeDef> = {};
  const inlinedBoundOps: CsdlOperationDef[] = [];

  for (const [fqn, et] of Object.entries(model.entityTypes)) {
    const visited = new Set<string>([fqn]);
    const skippedChain: CsdlEntityTypeDef[] = [];
    let nearestSurvivingBase: string | undefined;
    let danglingBase: string | undefined;
    let curr = et.baseType;

    while (curr) {
      if (visited.has(curr)) {
        break;
      }
      visited.add(curr);

      if (model.entityTypes[curr]) {
        nearestSurvivingBase = curr;
        break;
      }
      const dropped = droppedEntities[curr];
      if (dropped) {
        skippedChain.push(dropped);
        curr = dropped.baseType;
        continue;
      }
      danglingBase = curr;
      break;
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
      for (const anc of skippedChain) {
        if (anc.keys.length > 0) {
          resolvedKeys = anc.keys;
          break;
        }
      }
    }

    // Inline bound ops from skipped ancestors onto this first surviving descendant.
    // Walk newest -> oldest skipped ancestor; child/closer ancestor shadows older ancestor per (kind, name, collection).
    const boundOnSelfOrCloser = new Set<string>(survivingOpSigsByEntity.get(fqn));

    for (const anc of skippedChain) {
      const ancOps = droppedOpsByEntity.get(anc.fqn);
      if (!ancOps) {
        continue;
      }
      const newlyClaimedThisLevel = new Set<string>();
      for (const ancOp of ancOps) {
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

    const resolvedBase = danglingBase ?? nearestSurvivingBase;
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

  // Prune navigations pointing to excluded/missing entity types
  for (const [fqn, et] of Object.entries(closedEntities)) {
    const prunedNavs: Record<string, RuntimeNavigationDef> = {};
    for (const [navName, nav] of Object.entries(et.navigations)) {
      if (survivingEntitySet.has(nav.target)) {
        setOwnProperty(prunedNavs, navName, nav);
      }
    }
    closedEntities[fqn] = { ...et, navigations: prunedNavs };
  }

  for (const [fqn, ct] of Object.entries(closedComplexes)) {
    const prunedNavs: Record<string, RuntimeNavigationDef> = {};
    for (const [navName, nav] of Object.entries(ct.navigations)) {
      if (survivingEntitySet.has(nav.target)) {
        setOwnProperty(prunedNavs, navName, nav);
      }
    }
    closedComplexes[fqn] = { ...ct, navigations: prunedNavs };
  }

  // Prune entitySets / singletons targeting missing entities, then prune dangling navigationBindings
  const prunedEntitySets: Record<string, (typeof model.entitySets)[string]> = {};
  for (const [setName, setDef] of Object.entries(model.entitySets)) {
    if (survivingEntitySet.has(setDef.entityType)) {
      prunedEntitySets[setName] = setDef;
    }
  }

  const prunedSingletons: Record<string, (typeof model.singletons)[string]> = {};
  for (const [sName, sDef] of Object.entries(model.singletons)) {
    if (survivingEntitySet.has(sDef.entityType)) {
      prunedSingletons[sName] = sDef;
    }
  }

  const pruneContainerBindings = (
    entityTypeFqn: string,
    bindings: Readonly<Record<string, string>>,
  ): Record<string, string> => {
    const navNames = computeFlattenedNavigationNames(entityTypeFqn, closedEntities);
    const out: Record<string, string> = {};
    for (const [bindingPath, targetContainer] of Object.entries(bindings)) {
      if (!(targetContainer in prunedEntitySets) && !(targetContainer in prunedSingletons)) {
        continue;
      }
      if (!bindingPath.includes('/') && !navNames.has(bindingPath)) {
        continue;
      }
      out[bindingPath] = targetContainer;
    }
    return out;
  };

  for (const [setName, setDef] of Object.entries(prunedEntitySets)) {
    prunedEntitySets[setName] = {
      ...setDef,
      navigationBindings: pruneContainerBindings(setDef.entityType, setDef.navigationBindings),
    };
  }
  for (const [sName, sDef] of Object.entries(prunedSingletons)) {
    prunedSingletons[sName] = {
      ...sDef,
      navigationBindings: pruneContainerBindings(sDef.entityType, sDef.navigationBindings),
    };
  }

  // Prune operations whose binding entity, parameter types, or return type reference missing types
  const allCandidateOps = [...survivingOps, ...inlinedBoundOps];
  const prunedOps = allCandidateOps.filter((op) => {
    if (op.isBound) {
      if (!op.bindingEntityType || !survivingEntitySet.has(op.bindingEntityType)) {
        return false;
      }
    }
    for (const paramRef of Object.values(op.parameters)) {
      if (!isValidTypeRef(paramRef, survivingEnumSet, survivingComplexSet, survivingEntitySet)) {
        return false;
      }
    }
    if (
      op.returnType !== undefined &&
      !isValidTypeRef(op.returnType, survivingEnumSet, survivingComplexSet, survivingEntitySet)
    ) {
      return false;
    }
    return true;
  });

  const prunedActions = prunedOps.filter((op) => op.kind === 'action');
  const prunedFunctions = prunedOps.filter((op) => op.kind === 'function');

  // Prune actionImports / functionImports whose target unbound op is absent or shadowed by a bound op
  const unboundActionFqns = new Set(prunedActions.filter((op) => !op.isBound).map((op) => op.fqn));
  const prunedActionImports: Record<string, string> = {};
  for (const [impName, targetFqn] of Object.entries(model.actionImports)) {
    if (unboundActionFqns.has(targetFqn)) {
      prunedActionImports[impName] = targetFqn;
    }
  }

  const unboundFunctionFqns = new Set(
    prunedFunctions.filter((op) => !op.isBound).map((op) => op.fqn),
  );
  const prunedFunctionImports: Record<string, string> = {};
  for (const [impName, targetFqn] of Object.entries(model.functionImports)) {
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
    if (ref.kind === 'enum' && survivingEnumSet.has(ref.target)) {
      markedEnums.add(ref.target);
    } else if (
      ref.kind === 'complex' &&
      survivingComplexSet.has(ref.target) &&
      !markedComplex.has(ref.target)
    ) {
      markedComplex.add(ref.target);
      complexWorklist.push(ref.target);
    }
  };

  for (const et of Object.values(closedEntities)) {
    for (const keyRef of et.keys) {
      markRef(keyRef.type);
    }
    for (const propRef of Object.values(et.properties)) {
      markRef(propRef);
    }
  }

  for (const op of prunedOps) {
    for (const paramRef of Object.values(op.parameters)) {
      markRef(paramRef);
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
    for (const propRef of Object.values(ct.properties)) {
      markRef(propRef);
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

  const finalEntitySet = new Set(Object.keys(closedEntities));
  const finalComplexSet = new Set(Object.keys(gcComplexes));
  const finalEnumSet = new Set(Object.keys(gcEnums));
  const errors: string[] = [];

  for (const [setName, setDef] of Object.entries(prunedEntitySets)) {
    if (!finalEntitySet.has(setDef.entityType)) {
      errors.push(
        `EntitySet "${setName}" references missing EntityType "${setDef.entityType}".`,
      );
    }
    for (const [navPath, target] of Object.entries(setDef.navigationBindings)) {
      if (!(target in prunedEntitySets) && !(target in prunedSingletons)) {
        errors.push(
          `EntitySet "${setName}" NavigationPropertyBinding "${navPath}" references missing target "${target}".`,
        );
      }
    }
  }

  for (const [sName, sDef] of Object.entries(prunedSingletons)) {
    if (!finalEntitySet.has(sDef.entityType)) {
      errors.push(
        `Singleton "${sName}" references missing EntityType "${sDef.entityType}".`,
      );
    }
    for (const [navPath, target] of Object.entries(sDef.navigationBindings)) {
      if (!(target in prunedEntitySets) && !(target in prunedSingletons)) {
        errors.push(
          `Singleton "${sName}" NavigationPropertyBinding "${navPath}" references missing target "${target}".`,
        );
      }
    }
  }

  for (const [fqn, et] of Object.entries(closedEntities)) {
    if (et.baseType !== undefined && !finalEntitySet.has(et.baseType)) {
      errors.push(`EntityType "${fqn}" has dangling baseType "${et.baseType}".`);
    }
    for (const keyRef of et.keys) {
      if (!isValidTypeRef(keyRef.type, finalEnumSet, finalComplexSet, finalEntitySet)) {
        errors.push(
          `EntityType "${fqn}" key "${keyRef.name}" references missing type "${getTypeRefTargets(keyRef.type) ?? ''}".`,
        );
      }
    }
    for (const [propName, propRef] of Object.entries(et.properties)) {
      if (!isValidTypeRef(propRef, finalEnumSet, finalComplexSet, finalEntitySet)) {
        errors.push(
          `EntityType "${fqn}" property "${propName}" references missing ${propRef.kind} type "${getTypeRefTargets(propRef) ?? ''}".`,
        );
      }
    }
    for (const [navName, nav] of Object.entries(et.navigations)) {
      if (!finalEntitySet.has(nav.target)) {
        errors.push(
          `EntityType "${fqn}" navigation "${navName}" references missing EntityType "${nav.target}".`,
        );
      }
    }
  }

  for (const [fqn, ct] of Object.entries(gcComplexes)) {
    if (ct.baseType !== undefined && !finalComplexSet.has(ct.baseType)) {
      errors.push(`ComplexType "${fqn}" has dangling baseType "${ct.baseType}".`);
    }
    for (const [propName, propRef] of Object.entries(ct.properties)) {
      if (!isValidTypeRef(propRef, finalEnumSet, finalComplexSet, finalEntitySet)) {
        errors.push(
          `ComplexType "${fqn}" property "${propName}" references missing ${propRef.kind} type "${getTypeRefTargets(propRef) ?? ''}".`,
        );
      }
    }
    for (const [navName, nav] of Object.entries(ct.navigations)) {
      if (!finalEntitySet.has(nav.target)) {
        errors.push(
          `ComplexType "${fqn}" navigation "${navName}" references missing EntityType "${nav.target}".`,
        );
      }
    }
  }

  for (const op of prunedOps) {
    if (op.isBound && (!op.bindingEntityType || !finalEntitySet.has(op.bindingEntityType))) {
      errors.push(
        `Bound ${op.kind} "${op.fqn}" references missing binding EntityType "${op.bindingEntityType ?? ''}".`,
      );
    }
    for (const [paramName, paramRef] of Object.entries(op.parameters)) {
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

  for (const [impName, targetFqn] of Object.entries(prunedActionImports)) {
    if (!unboundActionFqns.has(targetFqn)) {
      errors.push(
        `ActionImport "${impName}" references missing or non-unbound Action "${targetFqn}".`,
      );
    }
  }

  for (const [impName, targetFqn] of Object.entries(prunedFunctionImports)) {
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

  const enumsOut: Record<string, RuntimeEnumDef> = {};
  for (const [fqn, enumDef] of Object.entries(gcEnums)) {
    const key = enumKeyMap.fqnToRuntimeKey.get(fqn)!;
    enumsOut[key] = {
      isFlags: enumDef.isFlags,
      members: sortRecord(enumDef.members),
      ...(enumDef.namespace !== model.namespace ? { namespace: enumDef.namespace } : {}),
    };
  }

  const complexOut: Record<string, RuntimeComplexTypeDef> = {};
  for (const [fqn, ct] of Object.entries(gcComplexes)) {
    const key = complexKeyMap.fqnToRuntimeKey.get(fqn)!;
    const propsOut: Record<string, TypeRef> = {};
    for (const [propName, propRef] of Object.entries(ct.properties)) {
      setOwnProperty(
        propsOut,
        propName,
        remapTypeRef(
          propRef,
          enumKeyMap.fqnToRuntimeKey,
          complexKeyMap.fqnToRuntimeKey,
          entityKeyMap.fqnToRuntimeKey,
        ),
      );
    }
    const navsOut: Record<string, RuntimeNavigationDef> = {};
    for (const [navName, nav] of Object.entries(ct.navigations)) {
      setOwnProperty(navsOut, navName, {
        target: entityKeyMap.fqnToRuntimeKey.get(nav.target) ?? nav.target,
        collection: nav.collection,
        ...(nav.nullable === true ? { nullable: true } : {}),
      });
    }
    const baseKey =
      ct.baseType !== undefined
        ? (complexKeyMap.fqnToRuntimeKey.get(ct.baseType) ?? ct.baseType)
        : undefined;
    complexOut[key] = {
      ...(baseKey !== undefined ? { baseType: baseKey } : {}),
      properties: sortRecord(propsOut),
      ...(Object.keys(navsOut).length > 0 ? { navigations: sortRecord(navsOut) } : {}),
    };
  }

  const entitiesOut: Record<string, RuntimeEntityTypeDef> = {};
  for (const [fqn, et] of Object.entries(closedEntities)) {
    const key = entityKeyMap.fqnToRuntimeKey.get(fqn)!;
    const propsOut: Record<string, TypeRef> = {};
    for (const [propName, propRef] of Object.entries(et.properties)) {
      setOwnProperty(
        propsOut,
        propName,
        remapTypeRef(
          propRef,
          enumKeyMap.fqnToRuntimeKey,
          complexKeyMap.fqnToRuntimeKey,
          entityKeyMap.fqnToRuntimeKey,
        ),
      );
    }
    const navsOut: Record<string, RuntimeNavigationDef> = {};
    for (const [navName, nav] of Object.entries(et.navigations)) {
      setOwnProperty(navsOut, navName, {
        target: entityKeyMap.fqnToRuntimeKey.get(nav.target) ?? nav.target,
        collection: nav.collection,
        ...(nav.nullable === true ? { nullable: true } : {}),
      });
    }
    const keysOut: RuntimeKeyRef[] = et.keys.map((k) => ({
      name: k.name,
      type: remapTypeRef(
        { ...k.type, nullable: false },
        enumKeyMap.fqnToRuntimeKey,
        complexKeyMap.fqnToRuntimeKey,
        entityKeyMap.fqnToRuntimeKey,
      ),
    }));
    const baseKey =
      et.baseType !== undefined
        ? (entityKeyMap.fqnToRuntimeKey.get(et.baseType) ?? et.baseType)
        : undefined;

    entitiesOut[key] = {
      ...(baseKey !== undefined ? { baseType: baseKey } : {}),
      ...(et.abstract ? { abstract: true } : {}),
      keys: keysOut,
      properties: sortRecord(propsOut),
      navigations: sortRecord(navsOut),
    };
  }

  const entitySetsOut: Record<string, RuntimeEntitySetDef> = {};
  for (const [setName, setDef] of Object.entries(prunedEntitySets)) {
    const sortedBindings = sortRecord(setDef.navigationBindings);
    entitySetsOut[setName] = {
      entityType: entityKeyMap.fqnToRuntimeKey.get(setDef.entityType) ?? setDef.entityType,
      ...(Object.keys(sortedBindings).length > 0 ? { navigationBindings: sortedBindings } : {}),
    };
  }

  const singletonsOut: Record<string, RuntimeSingletonDef> = {};
  for (const [sName, sDef] of Object.entries(prunedSingletons)) {
    const sortedBindings = sortRecord(sDef.navigationBindings);
    singletonsOut[sName] = {
      entityType: entityKeyMap.fqnToRuntimeKey.get(sDef.entityType) ?? sDef.entityType,
      ...(Object.keys(sortedBindings).length > 0 ? { navigationBindings: sortedBindings } : {}),
    };
  }

  const convertOperation = (op: CsdlOperationDef): RuntimeOperationDef => {
    const paramsOut: Record<string, TypeRef> = {};
    for (const [paramName, paramRef] of Object.entries(op.parameters)) {
      setOwnProperty(
        paramsOut,
        paramName,
        remapTypeRef(
          paramRef,
          enumKeyMap.fqnToRuntimeKey,
          complexKeyMap.fqnToRuntimeKey,
          entityKeyMap.fqnToRuntimeKey,
        ),
      );
    }
    const bindingEntityKey =
      op.isBound && op.bindingEntityType !== undefined
        ? (entityKeyMap.fqnToRuntimeKey.get(op.bindingEntityType) ?? op.bindingEntityType)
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
      parameters: sortRecord(paramsOut),
      ...(op.returnType !== undefined
        ? {
            returnType: remapTypeRef(
              op.returnType,
              enumKeyMap.fqnToRuntimeKey,
              complexKeyMap.fqnToRuntimeKey,
              entityKeyMap.fqnToRuntimeKey,
            ),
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
