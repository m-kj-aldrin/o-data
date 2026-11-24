import type { RuntimeNavigationDef, TypeRef } from '../schema/types.js';
import {
  matchesAnyPattern,
  normalizeExcludeFilters,
  normalizeMaskRules,
  setOwnProperty,
  type NormalizedExcludeFilters,
  type ParserConfig,
} from './config.js';
import type {
  CsdlComplexTypeDef,
  CsdlEntitySetDef,
  CsdlEntityTypeDef,
  CsdlEnumDef,
  CsdlModel,
  CsdlOperationDef,
  CsdlSingletonDef,
} from './parse.js';

function filterPropertiesMap(
  properties: Readonly<Record<string, TypeRef>>,
  excludes: NormalizedExcludeFilters,
  excludedEnums: ReadonlySet<string>,
  excludedComplexTypes: ReadonlySet<string>,
): Record<string, TypeRef> {
  const result: Record<string, TypeRef> = {};
  for (const [propName, ref] of Object.entries(properties)) {
    if (matchesAnyPattern(excludes.properties, propName)) {
      continue;
    }
    if (ref.kind === 'enum' && excludedEnums.has(ref.target)) {
      continue;
    }
    if (ref.kind === 'complex' && excludedComplexTypes.has(ref.target)) {
      continue;
    }
    setOwnProperty(result, propName, ref);
  }
  return result;
}

function filterNavigationsMap(
  navigations: Readonly<Record<string, RuntimeNavigationDef>>,
  excludes: NormalizedExcludeFilters,
): Record<string, RuntimeNavigationDef> {
  const result: Record<string, RuntimeNavigationDef> = {};
  for (const [navName, nav] of Object.entries(navigations)) {
    if (matchesAnyPattern(excludes.navigations, navName)) {
      continue;
    }
    setOwnProperty(result, navName, nav);
  }
  return result;
}

function addBaseChain(
  startFqn: string,
  allEntities: Readonly<Record<string, CsdlEntityTypeDef>>,
  isAllowed: (fqn: string) => boolean,
  includedEntityTypes: Set<string>,
): void {
  const visited = new Set<string>();
  let curr: string | undefined = startFqn;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const def: CsdlEntityTypeDef | undefined = allEntities[curr];
    if (!def) {
      break;
    }
    if (isAllowed(curr)) {
      includedEntityTypes.add(curr);
    }
    curr = def.baseType;
  }
}

function isAncestorOfIncluded(
  candidateFqn: string,
  includedEntityTypes: ReadonlySet<string>,
  allEntities: Readonly<Record<string, CsdlEntityTypeDef>>,
): boolean {
  for (const incFqn of includedEntityTypes) {
    const visited = new Set<string>([incFqn]);
    let curr = allEntities[incFqn]?.baseType;
    while (curr && !visited.has(curr)) {
      if (curr === candidateFqn) {
        return true;
      }
      visited.add(curr);
      curr = allEntities[curr]?.baseType;
    }
  }
  return false;
}

function collectOperationRefs(op: CsdlOperationDef): readonly TypeRef[] {
  const refs: TypeRef[] = Object.values(op.parameters);
  if (op.returnType) {
    refs.push(op.returnType);
  }
  return refs;
}

// ============================================================================
// Pass 2: Selection, Exclude Filters, SelectionMode & Mask Rules
// ============================================================================

/**
 * Pass 2 of the CSDL compiler.
 * Applies `wantedEntities`, `wantedUnboundActions`, `wantedUnboundFunctions`,
 * `excludeFilters` (with separate `enums` and no hardcoded `_`-prefix skip),
 * `selectionMode: 'only'` (honoring empty `[]` allowlists), and highest-precedence
 * `mask` rules (including symmetric `onlyBoundActionsByEntity` and
 * `onlyBoundFunctionsByEntity`).
 */
export function filterCsdlModel(model: CsdlModel, config: ParserConfig): CsdlModel {
  const excludes = normalizeExcludeFilters(config.excludeFilters);
  const mask = normalizeMaskRules(config.mask);
  const selectionMode = config.selectionMode ?? 'additive';

  // 1. Exclude enums & complex types independently
  const excludedEnums = new Set<string>();
  const filteredEnums: Record<string, CsdlEnumDef> = {};
  for (const [fqn, enumDef] of Object.entries(model.enums)) {
    if (matchesAnyPattern(excludes.enums, enumDef.name, enumDef.fqn)) {
      excludedEnums.add(fqn);
    } else {
      filteredEnums[fqn] = enumDef;
    }
  }

  const excludedComplexTypes = new Set<string>();
  const rawFilteredComplexTypes: Record<string, CsdlComplexTypeDef> = {};
  const droppedComplexTypes: Record<string, CsdlComplexTypeDef> = {};
  for (const [fqn, ct] of Object.entries(model.complexTypes)) {
    const filteredCt: CsdlComplexTypeDef = {
      ...ct,
      properties: filterPropertiesMap(ct.properties, excludes, excludedEnums, excludedComplexTypes),
      navigations: filterNavigationsMap(ct.navigations, excludes),
    };
    if (matchesAnyPattern(excludes.complexTypes, ct.name, ct.fqn)) {
      excludedComplexTypes.add(fqn);
      droppedComplexTypes[fqn] = filteredCt;
    } else {
      rawFilteredComplexTypes[fqn] = filteredCt;
    }
  }

  // Second pass over surviving complex types in case a property references an excluded complex type defined later.
  const filteredComplexTypes: Record<string, CsdlComplexTypeDef> = {};
  for (const [fqn, ct] of Object.entries(rawFilteredComplexTypes)) {
    filteredComplexTypes[fqn] = {
      ...ct,
      properties: filterPropertiesMap(ct.properties, excludes, excludedEnums, excludedComplexTypes),
    };
  }
  for (const [fqn, ct] of Object.entries(droppedComplexTypes)) {
    droppedComplexTypes[fqn] = {
      ...ct,
      properties: filterPropertiesMap(ct.properties, excludes, excludedEnums, excludedComplexTypes),
    };
  }

  // Filter entity type properties & navigations (never hardcoding `_`-prefix skipping).
  const propertyFilteredEntities: Record<string, CsdlEntityTypeDef> = {};
  for (const [fqn, et] of Object.entries(model.entityTypes)) {
    propertyFilteredEntities[fqn] = {
      ...et,
      properties: filterPropertiesMap(et.properties, excludes, excludedEnums, excludedComplexTypes),
      navigations: filterNavigationsMap(et.navigations, excludes),
    };
  }

  // Index sets & singletons per EntityType FQN (preserving multiple sets per entity type).
  const entityTypeToSets = new Map<string, string[]>();
  for (const [setName, setDef] of Object.entries(model.entitySets)) {
    const list = entityTypeToSets.get(setDef.entityType);
    if (list) {
      list.push(setName);
    } else {
      entityTypeToSets.set(setDef.entityType, [setName]);
    }
  }

  const entityTypeToSingletons = new Map<string, string[]>();
  for (const [singletonName, singletonDef] of Object.entries(model.singletons)) {
    const list = entityTypeToSingletons.get(singletonDef.entityType);
    if (list) {
      list.push(singletonName);
    } else {
      entityTypeToSingletons.set(singletonDef.entityType, [singletonName]);
    }
  }

  const isEntityTypeAllowed = (fqn: string): boolean => {
    const et = propertyFilteredEntities[fqn];
    if (!et) {
      return false;
    }
    if (matchesAnyPattern(excludes.entities, et.name, et.fqn)) {
      return false;
    }
    if (matchesAnyPattern(mask.entities, et.name, et.fqn)) {
      return false;
    }
    const sets = entityTypeToSets.get(fqn);
    if (sets && sets.length > 0 && sets.every((s) => matchesAnyPattern(mask.entities, s))) {
      return false;
    }
    return true;
  };

  const isEntitySetAllowed = (setName: string): boolean => {
    const setDef = model.entitySets[setName];
    if (!setDef) {
      return false;
    }
    if (matchesAnyPattern(excludes.entities, setName)) {
      return false;
    }
    if (matchesAnyPattern(mask.entities, setName)) {
      return false;
    }
    return isEntityTypeAllowed(setDef.entityType);
  };

  const isSingletonAllowed = (singletonName: string): boolean => {
    const singletonDef = model.singletons[singletonName];
    if (!singletonDef) {
      return false;
    }
    if (matchesAnyPattern(excludes.entities, singletonName)) {
      return false;
    }
    if (matchesAnyPattern(mask.entities, singletonName)) {
      return false;
    }
    return isEntityTypeAllowed(singletonDef.entityType);
  };

  // 2. Resolve effective wanted scopes
  const effectiveWantedEntities = config.wantedEntities ?? 'ALL';

  const hasExplicitOnlyScope =
    selectionMode === 'only' &&
    (config.onlyEntities !== undefined ||
      config.onlyBoundActions !== undefined ||
      config.onlyBoundFunctions !== undefined ||
      config.onlyUnboundActions !== undefined ||
      config.onlyUnboundFunctions !== undefined);

  const effectiveWantedUnboundActions: readonly string[] | 'ALL' =
    config.wantedUnboundActions !== undefined
      ? config.wantedUnboundActions
      : selectionMode === 'only' && config.onlyUnboundActions !== undefined
        ? 'ALL'
        : config.wantedEntities !== undefined ||
            config.wantedUnboundFunctions !== undefined ||
            hasExplicitOnlyScope
          ? []
          : 'ALL';

  const effectiveWantedUnboundFunctions: readonly string[] | 'ALL' =
    config.wantedUnboundFunctions !== undefined
      ? config.wantedUnboundFunctions
      : selectionMode === 'only' && config.onlyUnboundFunctions !== undefined
        ? 'ALL'
        : config.wantedEntities !== undefined ||
            config.wantedUnboundActions !== undefined ||
            hasExplicitOnlyScope
          ? []
          : 'ALL';

  // 3. EntitySet / Singleton / EntityType discovery (navs never introduce unwanted sets)
  const includedEntitySets = new Set<string>();
  const includedSingletons = new Set<string>();
  const includedEntityTypes = new Set<string>();

  if (effectiveWantedEntities === 'ALL') {
    for (const setName of Object.keys(model.entitySets)) {
      if (isEntitySetAllowed(setName)) {
        includedEntitySets.add(setName);
        includedEntityTypes.add(model.entitySets[setName]!.entityType);
      }
    }
    for (const singletonName of Object.keys(model.singletons)) {
      if (isSingletonAllowed(singletonName)) {
        includedSingletons.add(singletonName);
        includedEntityTypes.add(model.singletons[singletonName]!.entityType);
      }
    }
    for (const fqn of Object.keys(propertyFilteredEntities)) {
      if (isEntityTypeAllowed(fqn)) {
        includedEntityTypes.add(fqn);
      }
    }
  } else {
    const wantedSet = new Set(effectiveWantedEntities);
    for (const setName of Object.keys(model.entitySets)) {
      if (wantedSet.has(setName) && isEntitySetAllowed(setName)) {
        includedEntitySets.add(setName);
        includedEntityTypes.add(model.entitySets[setName]!.entityType);
      }
    }
    for (const singletonName of Object.keys(model.singletons)) {
      const singletonDef = model.singletons[singletonName]!;
      if (
        (wantedSet.has(singletonName) || includedEntityTypes.has(singletonDef.entityType)) &&
        isSingletonAllowed(singletonName)
      ) {
        includedSingletons.add(singletonName);
        includedEntityTypes.add(singletonDef.entityType);
      }
    }
  }

  // Walk baseType ancestor chains for all discovered entities (without introducing extra entity sets).
  for (const fqn of Array.from(includedEntityTypes)) {
    addBaseChain(fqn, propertyFilteredEntities, isEntityTypeAllowed, includedEntityTypes);
  }

  // 4. Unbound operation import reverse maps for name matching
  const actionImportNamesByTarget = new Map<string, string[]>();
  for (const [impName, targetFqn] of Object.entries(model.actionImports)) {
    const list = actionImportNamesByTarget.get(targetFqn);
    if (list) {
      list.push(impName);
    } else {
      actionImportNamesByTarget.set(targetFqn, [impName]);
    }
  }

  const functionImportNamesByTarget = new Map<string, string[]>();
  for (const [impName, targetFqn] of Object.entries(model.functionImports)) {
    const list = functionImportNamesByTarget.get(targetFqn);
    if (list) {
      list.push(impName);
    } else {
      functionImportNamesByTarget.set(targetFqn, [impName]);
    }
  }

  // Allow explicitly named unbound ops in additive mode to retain their allowed entity dependencies
  const expandUnboundOpEntities = (
    ops: readonly CsdlOperationDef[],
    wantedList: readonly string[] | 'ALL',
    excludePatterns: readonly RegExp[],
    maskPatterns: readonly RegExp[],
    importNamesByTarget: ReadonlyMap<string, readonly string[]>,
  ): void => {
    if (selectionMode === 'only' || !Array.isArray(wantedList) || wantedList.length === 0) {
      return;
    }
    const wantedSet = new Set(wantedList);
    for (const op of ops) {
      if (op.isBound) {
        continue;
      }
      const importNames = importNamesByTarget.get(op.fqn) ?? [];
      const candidates = [op.name, op.fqn, ...importNames];
      if (!candidates.some((c) => wantedSet.has(c))) {
        continue;
      }
      if (matchesAnyPattern(excludePatterns, ...candidates)) {
        continue;
      }
      if (matchesAnyPattern(maskPatterns, ...candidates)) {
        continue;
      }
      const refs = collectOperationRefs(op);
      const allRefsAllowed = refs.every((ref) => {
        if (ref.kind === 'primitive') {
          return true;
        }
        if (ref.kind === 'enum') {
          return !excludedEnums.has(ref.target);
        }
        if (ref.kind === 'complex') {
          return !excludedComplexTypes.has(ref.target);
        }
        return isEntityTypeAllowed(ref.target);
      });
      if (!allRefsAllowed) {
        continue;
      }
      for (const ref of refs) {
        if (ref.kind === 'entity') {
          addBaseChain(
            ref.target,
            propertyFilteredEntities,
            isEntityTypeAllowed,
            includedEntityTypes,
          );
        }
      }
    }
  };

  expandUnboundOpEntities(
    model.actions,
    effectiveWantedUnboundActions,
    excludes.actions,
    mask.unboundActions,
    actionImportNamesByTarget,
  );
  expandUnboundOpEntities(
    model.functions,
    effectiveWantedUnboundFunctions,
    excludes.functions,
    mask.unboundFunctions,
    functionImportNamesByTarget,
  );

  // 5. Apply selectionMode === 'only' for entities (honoring empty []!)
  if (selectionMode === 'only' && config.onlyEntities !== undefined) {
    const allowed = new Set(config.onlyEntities);

    for (const setName of Array.from(includedEntitySets)) {
      const setDef = model.entitySets[setName]!;
      const et = propertyFilteredEntities[setDef.entityType];
      if (!allowed.has(setName) && !allowed.has(setDef.entityType) && (!et || !allowed.has(et.name))) {
        includedEntitySets.delete(setName);
      }
    }

    for (const singletonName of Array.from(includedSingletons)) {
      const singletonDef = model.singletons[singletonName]!;
      const et = propertyFilteredEntities[singletonDef.entityType];
      if (
        !allowed.has(singletonName) &&
        !allowed.has(singletonDef.entityType) &&
        (!et || !allowed.has(et.name))
      ) {
        includedSingletons.delete(singletonName);
      }
    }

    for (const fqn of Array.from(includedEntityTypes)) {
      const et = propertyFilteredEntities[fqn];
      const hasSurvivingSet = Array.from(includedEntitySets).some(
        (setName) => model.entitySets[setName]?.entityType === fqn,
      );
      const hasSurvivingSingleton = Array.from(includedSingletons).some(
        (sName) => model.singletons[sName]?.entityType === fqn,
      );
      if (
        !hasSurvivingSet &&
        !hasSurvivingSingleton &&
        !allowed.has(fqn) &&
        (!et || !allowed.has(et.name))
      ) {
        includedEntityTypes.delete(fqn);
      }
    }
  }

  // Helper returning candidate identifiers (short name, FQN, set names, singleton names) for masks.
  const getEntityCandidateKeys = (entityFqn: string): readonly string[] => {
    const keys = new Set<string>();
    const et = propertyFilteredEntities[entityFqn];
    if (et) {
      keys.add(et.name);
    }
    keys.add(entityFqn);
    const allSets = entityTypeToSets.get(entityFqn) ?? [];
    const survivingSets = allSets.filter((s) => includedEntitySets.has(s));
    for (const s of survivingSets.length > 0 ? survivingSets : allSets) {
      keys.add(s);
    }
    const allSingletons = entityTypeToSingletons.get(entityFqn) ?? [];
    const survivingSingletons = allSingletons.filter((s) => includedSingletons.has(s));
    for (const s of survivingSingletons.length > 0 ? survivingSingletons : allSingletons) {
      keys.add(s);
    }
    return Array.from(keys);
  };

  // 6. Filter operations (bound & unbound) with excludes, selectionMode: 'only', and masks
  const filterOperations = (
    ops: readonly CsdlOperationDef[],
    kind: 'action' | 'function',
    wantedUnbound: readonly string[] | 'ALL',
    onlyBound: readonly string[] | undefined,
    onlyUnbound: readonly string[] | undefined,
    excludePatterns: readonly RegExp[],
    unboundMaskPatterns: readonly RegExp[],
    boundMaskByEntity: ReadonlyMap<string, { readonly all: boolean; readonly patterns: readonly RegExp[] }>,
    onlyBoundByEntity: ReadonlyMap<string, readonly RegExp[]>,
    importNamesByTarget: ReadonlyMap<string, readonly string[]>,
  ): {
    readonly surviving: CsdlOperationDef[];
    readonly ancestorOps: CsdlOperationDef[];
  } => {
    const surviving: CsdlOperationDef[] = [];
    const ancestorOps: CsdlOperationDef[] = [];

    const wantedUnboundSet = Array.isArray(wantedUnbound) ? new Set(wantedUnbound) : undefined;
    const onlyBoundSet = selectionMode === 'only' && onlyBound !== undefined ? new Set(onlyBound) : undefined;
    const onlyUnboundSet = selectionMode === 'only' && onlyUnbound !== undefined ? new Set(onlyUnbound) : undefined;

    for (const op of ops) {
      if (!op.isBound) {
        const importNames = importNamesByTarget.get(op.fqn) ?? [];
        const candidates = [op.name, op.fqn, ...importNames];

        if (matchesAnyPattern(excludePatterns, ...candidates)) {
          continue;
        }
        if (wantedUnboundSet && !candidates.some((c) => wantedUnboundSet.has(c))) {
          continue;
        }
        if (onlyUnboundSet && !candidates.some((c) => onlyUnboundSet.has(c))) {
          continue;
        }
        if (matchesAnyPattern(unboundMaskPatterns, ...candidates)) {
          continue;
        }
        surviving.push(op);
        continue;
      }

      // Bound operation
      if (matchesAnyPattern(excludePatterns, op.name, op.fqn)) {
        continue;
      }
      if (onlyBoundSet && !onlyBoundSet.has(op.name) && !onlyBoundSet.has(op.fqn)) {
        continue;
      }
      if (!op.bindingEntityType) {
        continue;
      }

      const candidateKeys = getEntityCandidateKeys(op.bindingEntityType);

      // Per-entity allowlist (`onlyBoundActionsByEntity` / `onlyBoundFunctionsByEntity`)
      let hasOnlyRule = false;
      let matchedOnlyRule = false;
      for (const key of candidateKeys) {
        const allowedPatterns = onlyBoundByEntity.get(key);
        if (!allowedPatterns) {
          continue;
        }
        hasOnlyRule = true;
        if (matchesAnyPattern(allowedPatterns, op.name, op.fqn)) {
          matchedOnlyRule = true;
          break;
        }
      }
      if (hasOnlyRule && !matchedOnlyRule) {
        continue;
      }

      // Negative per-entity mask (`boundActionsByEntity` / `boundFunctionsByEntity`) wins over all allowlists
      let isMasked = false;
      for (const key of candidateKeys) {
        const rule = boundMaskByEntity.get(key);
        if (!rule) {
          continue;
        }
        if (rule.all || matchesAnyPattern(rule.patterns, op.name, op.fqn)) {
          isMasked = true;
          break;
        }
      }
      if (isMasked) {
        continue;
      }

      if (includedEntityTypes.has(op.bindingEntityType)) {
        surviving.push(op);
      } else if (isAncestorOfIncluded(op.bindingEntityType, includedEntityTypes, propertyFilteredEntities)) {
        ancestorOps.push(op);
      }
      void kind;
    }

    return { surviving, ancestorOps };
  };

  const actionResult = filterOperations(
    model.actions,
    'action',
    effectiveWantedUnboundActions,
    config.onlyBoundActions,
    config.onlyUnboundActions,
    excludes.actions,
    mask.unboundActions,
    mask.boundActionsByEntity,
    mask.onlyBoundActionsByEntity,
    actionImportNamesByTarget,
  );

  const functionResult = filterOperations(
    model.functions,
    'function',
    effectiveWantedUnboundFunctions,
    config.onlyBoundFunctions,
    config.onlyUnboundFunctions,
    excludes.functions,
    mask.unboundFunctions,
    mask.boundFunctionsByEntity,
    mask.onlyBoundFunctionsByEntity,
    functionImportNamesByTarget,
  );

  // 7. Build surviving collections + droppedAncestors for Pass 3 inheritance closure
  const entityTypes: Record<string, CsdlEntityTypeDef> = {};
  const droppedEntityTypes: Record<string, CsdlEntityTypeDef> = {};
  for (const [fqn, et] of Object.entries(propertyFilteredEntities)) {
    if (includedEntityTypes.has(fqn)) {
      entityTypes[fqn] = et;
    } else {
      droppedEntityTypes[fqn] = et;
    }
  }

  const entitySets: Record<string, CsdlEntitySetDef> = {};
  for (const setName of includedEntitySets) {
    const def = model.entitySets[setName];
    if (def) {
      entitySets[setName] = def;
    }
  }

  const singletons: Record<string, CsdlSingletonDef> = {};
  for (const singletonName of includedSingletons) {
    const def = model.singletons[singletonName];
    if (def) {
      singletons[singletonName] = def;
    }
  }

  // Keep only imports targeting surviving unbound ops (Pass 3 validates bound-shadowing too).
  const filterImports = (
    imports: Readonly<Record<string, string>>,
    survivingOps: readonly CsdlOperationDef[],
    wantedList: readonly string[] | 'ALL',
    onlyList: readonly string[] | undefined,
    excludePatterns: readonly RegExp[],
    maskPatterns: readonly RegExp[],
  ): Record<string, string> => {
    const survivingByFqn = new Map<string, CsdlOperationDef>();
    for (const op of survivingOps) {
      if (!op.isBound) {
        survivingByFqn.set(op.fqn, op);
      }
    }
    const wantedSet = Array.isArray(wantedList) ? new Set(wantedList) : undefined;
    const onlySet = selectionMode === 'only' && onlyList !== undefined ? new Set(onlyList) : undefined;

    const out: Record<string, string> = {};
    for (const [impName, targetFqn] of Object.entries(imports)) {
      const op = survivingByFqn.get(targetFqn);
      if (!op) {
        continue;
      }
      const candidates = [impName, op.name, op.fqn];
      if (matchesAnyPattern(excludePatterns, ...candidates)) {
        continue;
      }
      if (wantedSet && !candidates.some((c) => wantedSet.has(c))) {
        continue;
      }
      if (onlySet && !candidates.some((c) => onlySet.has(c))) {
        continue;
      }
      if (matchesAnyPattern(maskPatterns, ...candidates)) {
        continue;
      }
      out[impName] = targetFqn;
    }
    return out;
  };

  const actionImports = filterImports(
    model.actionImports,
    actionResult.surviving,
    effectiveWantedUnboundActions,
    config.onlyUnboundActions,
    excludes.actions,
    mask.unboundActions,
  );

  const functionImports = filterImports(
    model.functionImports,
    functionResult.surviving,
    effectiveWantedUnboundFunctions,
    config.onlyUnboundFunctions,
    excludes.functions,
    mask.unboundFunctions,
  );

  return {
    namespace: model.namespace,
    ...(model.alias !== undefined ? { alias: model.alias } : {}),
    schemas: model.schemas,
    enums: filteredEnums,
    complexTypes: filteredComplexTypes,
    entityTypes,
    entitySets,
    singletons,
    actions: actionResult.surviving,
    functions: functionResult.surviving,
    actionImports,
    functionImports,
    droppedAncestors: {
      entityTypes: droppedEntityTypes,
      complexTypes: droppedComplexTypes,
      operations: [...actionResult.ancestorOps, ...functionResult.ancestorOps],
      excludedComplexTypes,
      excludedEnums,
    },
  };
}
