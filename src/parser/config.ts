/**
 * High-level negative filters applied by name or regular expression pattern.
 * String patterns are compiled via `new RegExp(pattern)`.
 */
export interface ExcludeFilters {
  /** Entity set or entity type names to exclude. */
  readonly entities?: readonly (string | RegExp)[];

  /** Complex type names to exclude (short name or FQN). */
  readonly complexTypes?: readonly (string | RegExp)[];

  /** Enum type names to exclude (short name or FQN). */
  readonly enums?: readonly (string | RegExp)[];

  /** Action names to exclude (bound and unbound). */
  readonly actions?: readonly (string | RegExp)[];

  /** Function names to exclude (bound and unbound). */
  readonly functions?: readonly (string | RegExp)[];

  /** Structural property names to exclude across entity and complex types. */
  readonly properties?: readonly (string | RegExp)[];

  /** Navigation property names to exclude across entity and complex types. */
  readonly navigations?: readonly (string | RegExp)[];
}

/**
 * Hard masks evaluated with higher precedence than `wanted*` and `only*` rules.
 */
export interface MaskRules {
  /**
   * Entity set or entity type names to hide completely.
   * Matches against entity set name, singleton name, short entity type name, or FQN.
   */
  readonly entities?: readonly (string | RegExp)[];

  /**
   * Per-entity masks for bound actions.
   * Keys match entity set name, singleton name, short type name, or FQN.
   */
  readonly boundActionsByEntity?: Readonly<Record<string, readonly (string | RegExp)[] | 'ALL'>>;

  /**
   * Per-entity masks for bound functions.
   * Keys match entity set name, singleton name, short type name, or FQN.
   */
  readonly boundFunctionsByEntity?: Readonly<Record<string, readonly (string | RegExp)[] | 'ALL'>>;

  /** Global masks for unbound actions (matches operation name, FQN, or import name). */
  readonly unboundActions?: readonly (string | RegExp)[];

  /** Global masks for unbound functions (matches operation name, FQN, or import name). */
  readonly unboundFunctions?: readonly (string | RegExp)[];

  /**
   * Per-entity allowlist for bound actions.
   * Keys match entity set name, singleton name, short type name, or FQN.
   */
  readonly onlyBoundActionsByEntity?: Readonly<Record<string, readonly (string | RegExp)[]>>;

  /**
   * Per-entity allowlist for bound functions.
   * Keys match entity set name, singleton name, short type name, or FQN.
   */
  readonly onlyBoundFunctionsByEntity?: Readonly<Record<string, readonly (string | RegExp)[]>>;
}

/**
 * Controls how `only*` lists are interpreted.
 * - `'additive'` (default): start from `wanted*` + dependencies, then apply exclusions and masks.
 * - `'only'`: treat provided `only*` lists as hard allowlists (honoring empty arrays `[]`).
 */
export type SelectionMode = 'additive' | 'only';

/**
 * Configuration passed to `defineConfig` or `compileCsdl`.
 */
export interface ParserConfig {
  /** Path to the CSDL XML file, relative to the config file. */
  readonly inputPath: string;

  /** Directory where `generated-o-data-schema.ts` will be written, relative to the config file. */
  readonly outputPath: string;

  /**
   * Wanted entity set / singleton names, or `'ALL'`.
   * Navigations never introduce entity sets outside an explicit array.
   */
  readonly wantedEntities?: readonly string[] | 'ALL';

  /** Unbound action names (or import names) to include, or `'ALL'`. */
  readonly wantedUnboundActions?: readonly string[] | 'ALL';

  /** Unbound function names (or import names) to include, or `'ALL'`. */
  readonly wantedUnboundFunctions?: readonly string[] | 'ALL';

  /** Name/pattern exclusions. */
  readonly excludeFilters?: ExcludeFilters;

  /** Selection mode (`'additive'` default or `'only'`). */
  readonly selectionMode?: SelectionMode;

  /** Hard entity allowlist when `selectionMode === 'only'` (set, singleton, short type, or FQN). */
  readonly onlyEntities?: readonly string[];

  /** Hard bound-action allowlist when `selectionMode === 'only'`. */
  readonly onlyBoundActions?: readonly string[];

  /** Hard bound-function allowlist when `selectionMode === 'only'`. */
  readonly onlyBoundFunctions?: readonly string[];

  /** Hard unbound-action allowlist when `selectionMode === 'only'`. */
  readonly onlyUnboundActions?: readonly string[];

  /** Hard unbound-function allowlist when `selectionMode === 'only'`. */
  readonly onlyUnboundFunctions?: readonly string[];

  /** Hard masks and per-entity allowlists evaluated with highest precedence. */
  readonly mask?: MaskRules;
}

/**
 * Identity helper providing TypeScript validation and autocomplete in `odata-parser.config.ts`.
 */
export function defineConfig(config: ParserConfig): ParserConfig {
  return config;
}

/** @internal Compiled regular-expression exclusion lists. */
export interface NormalizedExcludeFilters {
  readonly entities: readonly RegExp[];
  readonly complexTypes: readonly RegExp[];
  readonly enums: readonly RegExp[];
  readonly actions: readonly RegExp[];
  readonly functions: readonly RegExp[];
  readonly properties: readonly RegExp[];
  readonly navigations: readonly RegExp[];
}

/** @internal Compiled mask rule matcher structures. */
export interface NormalizedMaskRules {
  readonly entities: readonly RegExp[];
  readonly boundActionsByEntity: ReadonlyMap<string, { readonly all: boolean; readonly patterns: readonly RegExp[] }>;
  readonly boundFunctionsByEntity: ReadonlyMap<string, { readonly all: boolean; readonly patterns: readonly RegExp[] }>;
  readonly unboundActions: readonly RegExp[];
  readonly unboundFunctions: readonly RegExp[];
  readonly onlyBoundActionsByEntity: ReadonlyMap<string, readonly RegExp[]>;
  readonly onlyBoundFunctionsByEntity: ReadonlyMap<string, readonly RegExp[]>;
}

function compilePattern(pattern: string | RegExp): RegExp {
  if (typeof pattern === 'string') {
    return new RegExp(pattern);
  }
  // Strip stateful global/sticky flags so repeated `.test()` calls stay deterministic.
  if (pattern.global || pattern.sticky) {
    return new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''));
  }
  return pattern;
}

function canMergePatternSource(source: string): boolean {
  // Conservatively avoid merging patterns with backreferences or named capture groups.
  return !/\\[1-9]|\(\?</.test(source);
}

/** @internal Compiles an array of string or RegExp patterns into stateless RegExps, merging same-flag patterns when safe. */
export function compilePatterns(patterns?: readonly (string | RegExp)[]): readonly RegExp[] {
  if (!patterns || patterns.length === 0) {
    return [];
  }
  if (patterns.length === 1) {
    return [compilePattern(patterns[0]!)];
  }

  const compiled = patterns.map(compilePattern);
  const byFlags = new Map<string, RegExp[]>();
  const unmergeable: RegExp[] = [];

  for (let i = 0; i < compiled.length; i++) {
    const re = compiled[i]!;
    if (!canMergePatternSource(re.source)) {
      unmergeable.push(re);
      continue;
    }
    let list = byFlags.get(re.flags);
    if (!list) {
      list = [];
      byFlags.set(re.flags, list);
    }
    list.push(re);
  }

  const result: RegExp[] = [];
  for (const [flags, group] of byFlags.entries()) {
    if (group.length === 1) {
      result.push(group[0]!);
    } else {
      const mergedSource = group.map((r) => `(?:${r.source})`).join('|');
      result.push(new RegExp(mergedSource, flags));
    }
  }
  for (let i = 0; i < unmergeable.length; i++) {
    result.push(unmergeable[i]!);
  }
  return result;
}

/** @internal Fast zero-rest-array check for a single candidate string. */
export function matchesPattern(patterns: readonly RegExp[], candidate: string): boolean {
  for (let i = 0; i < patterns.length; i++) {
    if (patterns[i]!.test(candidate)) {
      return true;
    }
  }
  return false;
}

/** @internal Fast zero-rest-array check for two candidate strings. */
export function matchesEitherPattern(
  patterns: readonly RegExp[],
  candidateA: string,
  candidateB: string,
): boolean {
  for (let i = 0; i < patterns.length; i++) {
    const re = patterns[i]!;
    if (re.test(candidateA) || re.test(candidateB)) {
      return true;
    }
  }
  return false;
}

/** @internal Checks whether any candidate string matches any compiled pattern. */
export function matchesAnyPattern(
  patterns: readonly RegExp[],
  ...candidates: readonly (string | undefined)[]
): boolean {
  if (patterns.length === 0) {
    return false;
  }
  for (let c = 0; c < candidates.length; c++) {
    const candidate = candidates[c];
    if (candidate === undefined) {
      continue;
    }
    for (let p = 0; p < patterns.length; p++) {
      if (patterns[p]!.test(candidate)) {
        return true;
      }
    }
  }
  return false;
}

/** @internal Normalizes `ExcludeFilters` into compiled RegExp arrays. */
export function normalizeExcludeFilters(filters?: ExcludeFilters): NormalizedExcludeFilters {
  return {
    entities: compilePatterns(filters?.entities),
    complexTypes: compilePatterns(filters?.complexTypes),
    enums: compilePatterns(filters?.enums),
    actions: compilePatterns(filters?.actions),
    functions: compilePatterns(filters?.functions),
    properties: compilePatterns(filters?.properties),
    navigations: compilePatterns(filters?.navigations),
  };
}

function normalizeByEntityMaskMap(
  input?: Readonly<Record<string, readonly (string | RegExp)[] | 'ALL'>>,
): ReadonlyMap<string, { readonly all: boolean; readonly patterns: readonly RegExp[] }> {
  const map = new Map<string, { readonly all: boolean; readonly patterns: readonly RegExp[] }>();
  if (!input) {
    return map;
  }
  for (const [entityKey, rule] of Object.entries(input)) {
    if (rule === 'ALL') {
      map.set(entityKey, { all: true, patterns: [] });
    } else {
      map.set(entityKey, { all: false, patterns: compilePatterns(rule) });
    }
  }
  return map;
}

function normalizeByEntityOnlyMap(
  input?: Readonly<Record<string, readonly (string | RegExp)[]>>,
): ReadonlyMap<string, readonly RegExp[]> {
  const map = new Map<string, readonly RegExp[]>();
  if (!input) {
    return map;
  }
  for (const [entityKey, patterns] of Object.entries(input)) {
    map.set(entityKey, compilePatterns(patterns));
  }
  return map;
}

/** @internal Assigns a key safely as an own enumerable data property (immune to `__proto__` setter). */
export function setOwnProperty<T>(record: Record<string, T>, key: string, value: T): void {
  if (key === '__proto__') {
    Object.defineProperty(record, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    record[key] = value;
  }
}

/** @internal Copies all own enumerable entries safely from `source` into `target`. */
export function assignOwnProperties<T>(
  target: Record<string, T>,
  source: Readonly<Record<string, T>>,
): void {
  for (const [key, value] of Object.entries(source)) {
    setOwnProperty(target, key, value);
  }
}

/** @internal Normalizes `MaskRules` into compiled Maps and RegExp arrays. */
export function normalizeMaskRules(mask?: MaskRules): NormalizedMaskRules {
  return {
    entities: compilePatterns(mask?.entities),
    boundActionsByEntity: normalizeByEntityMaskMap(mask?.boundActionsByEntity),
    boundFunctionsByEntity: normalizeByEntityMaskMap(mask?.boundFunctionsByEntity),
    unboundActions: compilePatterns(mask?.unboundActions),
    unboundFunctions: compilePatterns(mask?.unboundFunctions),
    onlyBoundActionsByEntity: normalizeByEntityOnlyMap(mask?.onlyBoundActionsByEntity),
    onlyBoundFunctionsByEntity: normalizeByEntityOnlyMap(mask?.onlyBoundFunctionsByEntity),
  };
}
