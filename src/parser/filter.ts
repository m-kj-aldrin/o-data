import type { RuntimeNavigationDef, TypeRef } from '../schema/types.js';
import {
  matchesAnyPattern,
  matchesEitherPattern,
  matchesPattern,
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
): Readonly<Record<string, TypeRef>> {
  const hasPropPatterns = excludes.properties.length > 0;
  const hasExcludedEnums = excludedEnums.size > 0;
  const hasExcludedComplex = excludedComplexTypes.size > 0;
  if (!hasPropPatterns && !hasExcludedEnums && !hasExcludedComplex) {
    return properties;
  }

  const propPatterns = excludes.properties;
  const result: Record<string, TypeRef> = {};
  for (const propName in properties) {
    const ref = properties[propName]!;
    if (hasPropPatterns && matchesPattern(propPatterns, propName)) {
      continue;
    }
    if (hasExcludedEnums && ref.kind === 'enum' && excludedEnums.has(ref.target)) {
      continue;
    }
    if (hasExcludedComplex && ref.kind === 'complex' && excludedComplexTypes.has(ref.target)) {
      continue;
    }
    setOwnProperty(result, propName, ref);
  }
  return result;
}

function filterNavigationsMap(
  navigations: Readonly<Record<string, RuntimeNavigationDef>>,
  excludes: NormalizedExcludeFilters,
): Readonly<Record<string, RuntimeNavigationDef>> {
  const navPatterns = excludes.navigations;
  if (navPatterns.length === 0) {
    return navigations;
  }
  const result: Record<string, RuntimeNavigationDef> = {};
  for (const navName in navigations) {
    if (matchesPattern(navPatterns, navName)) {
      continue;
    }
    setOwnProperty(result, navName, navigations[navName]!);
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
  const hasEnumExcludes = excludes.enums.length > 0;
  for (const fqn in model.enums) {
    const enumDef = model.enums[fqn]!;
    if (hasEnumExcludes && matchesEitherPattern(excludes.enums, enumDef.name, enumDef.fqn)) {
      excludedEnums.add(fqn);
    } else {
      filteredEnums[fqn] = enumDef;
    }
  }

  // Pass A: identify excluded complex types before filtering complex type properties once
  const excludedComplexTypes = new Set<string>();
  const hasComplexExcludes = excludes.complexTypes.length > 0;
  if (hasComplexExcludes) {
    for (const fqn in model.complexTypes) {
      const ct = model.complexTypes[fqn]!;
      if (matchesEitherPattern(excludes.complexTypes, ct.name, ct.fqn)) {
        excludedComplexTypes.add(fqn);
      }
    }
  }

  const needPropOrNavFilter =
    excludes.properties.length > 0 ||
    excludes.navigations.length > 0 ||
    excludedEnums.size > 0 ||
    excludedComplexTypes.size > 0;

  // Pass B: filter surviving complex types once, and only filter dropped complex ancestors of surviving complex types
  const filteredComplexTypes: Record<string, CsdlComplexTypeDef> = {};
  const droppedComplexTypes: Record<string, CsdlComplexTypeDef> = {};
  for (const fqn in model.complexTypes) {
    const ct = model.complexTypes[fqn]!;
    if (excludedComplexTypes.has(fqn)) {
      droppedComplexTypes[fqn] = ct;
    } else if (needPropOrNavFilter) {
      filteredComplexTypes[fqn] = {
        ...ct,
        properties: filterPropertiesMap(ct.properties, excludes, excludedEnums, excludedComplexTypes),
        navigations: filterNavigationsMap(ct.navigations, excludes),
      };
    } else {
      filteredComplexTypes[fqn] = ct;
    }
  }

  if (needPropOrNavFilter && excludedComplexTypes.size > 0) {
    const filteredDroppedComplex = new Set<string>();
    for (const fqn in filteredComplexTypes) {
      let curr = filteredComplexTypes[fqn]!.baseType;
      const visited = new Set<string>([fqn]);
      while (curr && !visited.has(curr)) {
        visited.add(curr);
        if (filteredComplexTypes[curr]) {
          curr = filteredComplexTypes[curr]!.baseType;
          continue;
        }
        const droppedCt = droppedComplexTypes[curr];
        if (!droppedCt) {
          break;
        }
        if (!filteredDroppedComplex.has(curr)) {
          filteredDroppedComplex.add(curr);
          droppedComplexTypes[curr] = {
            ...droppedCt,
            properties: filterPropertiesMap(
              droppedCt.properties,
              excludes,
              excludedEnums,
              excludedComplexTypes,
            ),
            navigations: filterNavigationsMap(droppedCt.navigations, excludes),
          };
        }
        curr = droppedCt.baseType;
      }
    }
  }

  // Index sets & singletons per EntityType FQN (preserving multiple sets per entity type).
  const entityTypeToSets = new Map<string, string[]>();
  for (const setName in model.entitySets) {
    const setDef = model.entitySets[setName]!;
    const list = entityTypeToSets.get(setDef.entityType);
    if (list) {
      list.push(setName);
    } else {
      entityTypeToSets.set(setDef.entityType, [setName]);
    }
  }

  const entityTypeToSingletons = new Map<string, string[]>();
  for (const singletonName in model.singletons) {
    const singletonDef = model.singletons[singletonName]!;
    const list = entityTypeToSingletons.get(singletonDef.entityType);
    if (list) {
      list.push(singletonName);
    } else {
      entityTypeToSingletons.set(singletonDef.entityType, [singletonName]);
    }
  }

  const hasEntityExcludes = excludes.entities.length > 0;
  const hasEntityMasks = mask.entities.length > 0;
  const allowedEntityCache = new Map<string, boolean>();

  const isEntityTypeAllowed = (fqn: string): boolean => {
    const cached = allowedEntityCache.get(fqn);
    if (cached !== undefined) {
      return cached;
    }
    const et = model.entityTypes[fqn];
    if (!et) {
      allowedEntityCache.set(fqn, false);
      return false;
    }
    if (hasEntityExcludes && matchesEitherPattern(excludes.entities, et.name, et.fqn)) {
      allowedEntityCache.set(fqn, false);
      return false;
    }
    if (hasEntityMasks) {
      if (matchesEitherPattern(mask.entities, et.name, et.fqn)) {
        allowedEntityCache.set(fqn, false);
        return false;
      }
      const sets = entityTypeToSets.get(fqn);
      if (sets && sets.length > 0 && sets.every((s) => matchesPattern(mask.entities, s))) {
        allowedEntityCache.set(fqn, false);
        return false;
      }
    }
    allowedEntityCache.set(fqn, true);
    return true;
  };

  const isEntitySetAllowed = (setName: string): boolean => {
    const setDef = model.entitySets[setName];
    if (!setDef) {
      return false;
    }
    if (hasEntityExcludes && matchesPattern(excludes.entities, setName)) {
      return false;
    }
    if (hasEntityMasks && matchesPattern(mask.entities, setName)) {
      return false;
    }
    return isEntityTypeAllowed(setDef.entityType);
  };

  const isSingletonAllowed = (singletonName: string): boolean => {
    const singletonDef = model.singletons[singletonName];
    if (!singletonDef) {
      return false;
    }
    if (hasEntityExcludes && matchesPattern(excludes.entities, singletonName)) {
      return false;
    }
    if (hasEntityMasks && matchesPattern(mask.entities, singletonName)) {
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
    for (const setName in model.entitySets) {
      if (isEntitySetAllowed(setName)) {
        includedEntitySets.add(setName);
        includedEntityTypes.add(model.entitySets[setName]!.entityType);
      }
    }
    for (const singletonName in model.singletons) {
      if (isSingletonAllowed(singletonName)) {
        includedSingletons.add(singletonName);
        includedEntityTypes.add(model.singletons[singletonName]!.entityType);
      }
    }
    for (const fqn in model.entityTypes) {
      if (isEntityTypeAllowed(fqn)) {
        includedEntityTypes.add(fqn);
      }
    }
  } else {
    const wantedSet = new Set(effectiveWantedEntities);
    for (const setName of wantedSet) {
      if (Object.hasOwn(model.entitySets, setName) && isEntitySetAllowed(setName)) {
        includedEntitySets.add(setName);
        includedEntityTypes.add(model.entitySets[setName]!.entityType);
      }
    }
    for (const singletonName in model.singletons) {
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
    addBaseChain(fqn, model.entityTypes, isEntityTypeAllowed, includedEntityTypes);
  }

  // 4. Unbound operation import reverse maps for name matching
  const actionImportNamesByTarget = new Map<string, string[]>();
  for (const impName in model.actionImports) {
    const targetFqn = model.actionImports[impName]!;
    const list = actionImportNamesByTarget.get(targetFqn);
    if (list) {
      list.push(impName);
    } else {
      actionImportNamesByTarget.set(targetFqn, [impName]);
    }
  }

  const functionImportNamesByTarget = new Map<string, string[]>();
  for (const impName in model.functionImports) {
    const targetFqn = model.functionImports[impName]!;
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
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (op.isBound) {
        continue;
      }
      const importNames = importNamesByTarget.get(op.fqn);
      let matchedWanted = wantedSet.has(op.name) || wantedSet.has(op.fqn);
      if (!matchedWanted && importNames) {
        for (let k = 0; k < importNames.length; k++) {
          if (wantedSet.has(importNames[k]!)) {
            matchedWanted = true;
            break;
          }
        }
      }
      if (!matchedWanted) {
        continue;
      }
      if (excludePatterns.length > 0) {
        if (matchesEitherPattern(excludePatterns, op.name, op.fqn)) {
          continue;
        }
        if (importNames && matchesAnyPattern(excludePatterns, ...importNames)) {
          continue;
        }
      }
      if (maskPatterns.length > 0) {
        if (matchesEitherPattern(maskPatterns, op.name, op.fqn)) {
          continue;
        }
        if (importNames && matchesAnyPattern(maskPatterns, ...importNames)) {
          continue;
        }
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
      for (let r = 0; r < refs.length; r++) {
        const ref = refs[r]!;
        if (ref.kind === 'entity') {
          addBaseChain(
            ref.target,
            model.entityTypes,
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
      const et = model.entityTypes[setDef.entityType];
      if (!allowed.has(setName) && !allowed.has(setDef.entityType) && (!et || !allowed.has(et.name))) {
        includedEntitySets.delete(setName);
      }
    }

    for (const singletonName of Array.from(includedSingletons)) {
      const singletonDef = model.singletons[singletonName]!;
      const et = model.entityTypes[singletonDef.entityType];
      if (
        !allowed.has(singletonName) &&
        !allowed.has(singletonDef.entityType) &&
        (!et || !allowed.has(et.name))
      ) {
        includedSingletons.delete(singletonName);
      }
    }

    const survivingSetTypes = new Set<string>();
    for (const setName of includedEntitySets) {
      const setDef = model.entitySets[setName];
      if (setDef) {
        survivingSetTypes.add(setDef.entityType);
      }
    }
    const survivingSingletonTypes = new Set<string>();
    for (const sName of includedSingletons) {
      const sDef = model.singletons[sName];
      if (sDef) {
        survivingSingletonTypes.add(sDef.entityType);
      }
    }

    for (const fqn of Array.from(includedEntityTypes)) {
      const et = model.entityTypes[fqn];
      if (
        !survivingSetTypes.has(fqn) &&
        !survivingSingletonTypes.has(fqn) &&
        !allowed.has(fqn) &&
        (!et || !allowed.has(et.name))
      ) {
        includedEntityTypes.delete(fqn);
      }
    }
  }

  // Precompute all strict ancestors of includedEntityTypes in O(included * depth)
  const includedAncestors = new Set<string>();
  for (const incFqn of includedEntityTypes) {
    const visited = new Set<string>([incFqn]);
    let curr = model.entityTypes[incFqn]?.baseType;
    while (curr && !visited.has(curr)) {
      visited.add(curr);
      if (!includedEntityTypes.has(curr)) {
        includedAncestors.add(curr);
      }
      curr = model.entityTypes[curr]?.baseType;
    }
  }

  // Memoized candidate identifier lookup (short name, FQN, set names, singleton names) for masks.
  const candidateKeysCache = new Map<string, readonly string[]>();
  const getEntityCandidateKeys = (entityFqn: string): readonly string[] => {
    const cached = candidateKeysCache.get(entityFqn);
    if (cached !== undefined) {
      return cached;
    }
    const keys = new Set<string>();
    const et = model.entityTypes[entityFqn];
    if (et) {
      keys.add(et.name);
    }
    keys.add(entityFqn);
    const allSets = entityTypeToSets.get(entityFqn);
    if (allSets) {
      const survivingSets = allSets.filter((s) => includedEntitySets.has(s));
      const chosen = survivingSets.length > 0 ? survivingSets : allSets;
      for (let i = 0; i < chosen.length; i++) {
        keys.add(chosen[i]!);
      }
    }
    const allSingletons = entityTypeToSingletons.get(entityFqn);
    if (allSingletons) {
      const survivingSingletons = allSingletons.filter((s) => includedSingletons.has(s));
      const chosen = survivingSingletons.length > 0 ? survivingSingletons : allSingletons;
      for (let i = 0; i < chosen.length; i++) {
        keys.add(chosen[i]!);
      }
    }
    const arr = Array.from(keys);
    candidateKeysCache.set(entityFqn, arr);
    return arr;
  };

  // 6. Filter operations (bound & unbound) with excludes, selectionMode: 'only', and masks
  const filterOperations = (
    ops: readonly CsdlOperationDef[],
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
    const hasExcludes = excludePatterns.length > 0;
    const hasUnboundMasks = unboundMaskPatterns.length > 0;
    const hasPerEntityMasks = boundMaskByEntity.size > 0 || onlyBoundByEntity.size > 0;
    const allowAllWantedUnbound = wantedUnbound === 'ALL' && !onlyUnboundSet && !hasExcludes && !hasUnboundMasks;

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (!op.isBound) {
        if (allowAllWantedUnbound) {
          surviving.push(op);
          continue;
        }
        const importNames = importNamesByTarget.get(op.fqn);
        if (wantedUnboundSet) {
          let matched = wantedUnboundSet.has(op.name) || wantedUnboundSet.has(op.fqn);
          if (!matched && importNames) {
            for (let k = 0; k < importNames.length; k++) {
              if (wantedUnboundSet.has(importNames[k]!)) {
                matched = true;
                break;
              }
            }
          }
          if (!matched) {
            continue;
          }
        }
        if (onlyUnboundSet) {
          let matched = onlyUnboundSet.has(op.name) || onlyUnboundSet.has(op.fqn);
          if (!matched && importNames) {
            for (let k = 0; k < importNames.length; k++) {
              if (onlyUnboundSet.has(importNames[k]!)) {
                matched = true;
                break;
              }
            }
          }
          if (!matched) {
            continue;
          }
        }
        if (hasExcludes) {
          if (matchesEitherPattern(excludePatterns, op.name, op.fqn)) {
            continue;
          }
          if (importNames && matchesAnyPattern(excludePatterns, ...importNames)) {
            continue;
          }
        }
        if (hasUnboundMasks) {
          if (matchesEitherPattern(unboundMaskPatterns, op.name, op.fqn)) {
            continue;
          }
          if (importNames && matchesAnyPattern(unboundMaskPatterns, ...importNames)) {
            continue;
          }
        }
        surviving.push(op);
        continue;
      }

      // Bound operation
      const bindingEntity = op.bindingEntityType;
      if (!bindingEntity) {
        continue;
      }
      const isIncluded = includedEntityTypes.has(bindingEntity);
      const isAnc = !isIncluded && includedAncestors.has(bindingEntity);
      if (!isIncluded && !isAnc) {
        continue;
      }

      if (hasExcludes && matchesEitherPattern(excludePatterns, op.name, op.fqn)) {
        continue;
      }
      if (onlyBoundSet && !onlyBoundSet.has(op.name) && !onlyBoundSet.has(op.fqn)) {
        continue;
      }

      if (hasPerEntityMasks) {
        const candidateKeys = getEntityCandidateKeys(bindingEntity);

        // Per-entity allowlist (`onlyBoundActionsByEntity` / `onlyBoundFunctionsByEntity`)
        if (onlyBoundByEntity.size > 0) {
          let hasOnlyRule = false;
          let matchedOnlyRule = false;
          for (let k = 0; k < candidateKeys.length; k++) {
            const allowedPatterns = onlyBoundByEntity.get(candidateKeys[k]!);
            if (!allowedPatterns) {
              continue;
            }
            hasOnlyRule = true;
            if (matchesEitherPattern(allowedPatterns, op.name, op.fqn)) {
              matchedOnlyRule = true;
              break;
            }
          }
          if (hasOnlyRule && !matchedOnlyRule) {
            continue;
          }
        }

        // Negative per-entity mask (`boundActionsByEntity` / `boundFunctionsByEntity`) wins over all allowlists
        if (boundMaskByEntity.size > 0) {
          let isMasked = false;
          for (let k = 0; k < candidateKeys.length; k++) {
            const rule = boundMaskByEntity.get(candidateKeys[k]!);
            if (!rule) {
              continue;
            }
            if (rule.all || matchesEitherPattern(rule.patterns, op.name, op.fqn)) {
              isMasked = true;
              break;
            }
          }
          if (isMasked) {
            continue;
          }
        }
      }

      if (isIncluded) {
        surviving.push(op);
      } else {
        ancestorOps.push(op);
      }
    }

    return { surviving, ancestorOps };
  };

  const actionResult = filterOperations(
    model.actions,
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
    effectiveWantedUnboundFunctions,
    config.onlyBoundFunctions,
    config.onlyUnboundFunctions,
    excludes.functions,
    mask.unboundFunctions,
    mask.boundFunctionsByEntity,
    mask.onlyBoundFunctionsByEntity,
    functionImportNamesByTarget,
  );

  // 7. Filter properties/navigations ONLY for surviving entity types and actual dropped ancestors
  const entityTypes: Record<string, CsdlEntityTypeDef> = {};
  const droppedEntityTypes: Record<string, CsdlEntityTypeDef> = {};

  for (const fqn in model.entityTypes) {
    const et = model.entityTypes[fqn]!;
    if (includedEntityTypes.has(fqn)) {
      entityTypes[fqn] = needPropOrNavFilter
        ? {
            ...et,
            properties: filterPropertiesMap(et.properties, excludes, excludedEnums, excludedComplexTypes),
            navigations: filterNavigationsMap(et.navigations, excludes),
          }
        : et;
    } else if (needPropOrNavFilter && includedAncestors.has(fqn)) {
      droppedEntityTypes[fqn] = {
        ...et,
        properties: filterPropertiesMap(et.properties, excludes, excludedEnums, excludedComplexTypes),
        navigations: filterNavigationsMap(et.navigations, excludes),
      };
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
    for (let i = 0; i < survivingOps.length; i++) {
      const op = survivingOps[i]!;
      if (!op.isBound) {
        survivingByFqn.set(op.fqn, op);
      }
    }
    const wantedSet = Array.isArray(wantedList) ? new Set(wantedList) : undefined;
    const onlySet = selectionMode === 'only' && onlyList !== undefined ? new Set(onlyList) : undefined;

    const out: Record<string, string> = {};
    for (const impName in imports) {
      const targetFqn = imports[impName]!;
      const op = survivingByFqn.get(targetFqn);
      if (!op) {
        continue;
      }
      if (excludePatterns.length > 0 && matchesAnyPattern(excludePatterns, impName, op.name, op.fqn)) {
        continue;
      }
      if (wantedSet && !wantedSet.has(impName) && !wantedSet.has(op.name) && !wantedSet.has(op.fqn)) {
        continue;
      }
      if (onlySet && !onlySet.has(impName) && !onlySet.has(op.name) && !onlySet.has(op.fqn)) {
        continue;
      }
      if (maskPatterns.length > 0 && matchesAnyPattern(maskPatterns, impName, op.name, op.fqn)) {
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
