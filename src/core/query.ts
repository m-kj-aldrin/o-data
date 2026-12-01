import type { SchemaIndex } from '../schema/index-cache.js';
import type { NavigationModel, ServiceModel } from '../schema/types.js';
import { mergeRequestHeaders } from './dialect.js';
import {
  createFilterBuilder,
  extractFilterNode,
  serializeFilter,
  type FilterBuilder,
  type FilterExpr,
} from './filter.js';

export { mergeRequestHeaders, type HeaderSource } from './dialect.js';

// ============================================================================
// Request, Prefer & Query Option Types
// ============================================================================

export type PreferOptions = {
  readonly maxpagesize?: number;
  readonly return_representation?: boolean;
  readonly include_annotations?: string;
  readonly continue_on_error?: boolean;
  readonly raw?: string | readonly string[];
};

export type RequestOptions = {
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
};

export type QueryOperationOptions = RequestOptions & {
  readonly prefer?: PreferOptions;
};

export type MutationOperationOptions = RequestOptions & {
  readonly prefer?: PreferOptions;
};

export type OrderDirection = 'asc' | 'desc';

export type OrderByClause<TProp extends string = string> = readonly [
  property: TProp,
  direction?: OrderDirection,
];

export type OrderByInput<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> =
  | OrderByClause<keyof TModel['entities'][TEntityName]['properties'] & string>
  | readonly OrderByClause<keyof TModel['entities'][TEntityName]['properties'] & string>[];

type EntityProps<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = TModel['entities'][TEntityName]['properties'];

type EntityNavs<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = TModel['entities'][TEntityName]['navigations'];

type ExpandTargetName<
  TModel extends ServiceModel,
  TTarget extends string,
> = TTarget extends keyof TModel['entities'] & string ? TTarget : never;

export type ExpandOptionsMap<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = {
  readonly [K in keyof EntityNavs<TModel, TEntityName> & string]?:
    EntityNavs<TModel, TEntityName>[K]['collection'] extends true
      ?
          | true
          | CollectionQueryObject<
              TModel,
              ExpandTargetName<TModel, EntityNavs<TModel, TEntityName>[K]['target']>
            >
      :
          | true
          | SingleQueryObject<
              TModel,
              ExpandTargetName<TModel, EntityNavs<TModel, TEntityName>[K]['target']>
            >;
};

export type SingleQueryObject<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = {
  readonly select?: readonly (keyof EntityProps<TModel, TEntityName> & string)[];
  readonly expand?: ExpandOptionsMap<TModel, TEntityName>;
};

export type CollectionQueryObject<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = SingleQueryObject<TModel, TEntityName> & {
  readonly filter?: (f: FilterBuilder<TModel, TEntityName>) => FilterExpr;
  readonly orderby?: OrderByInput<TModel, TEntityName>;
  readonly top?: number;
  readonly skip?: number;
  readonly count?: boolean;
  readonly search?: string;
};

export type MutationQueryOptions<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = MutationOperationOptions & SingleQueryObject<TModel, TEntityName>;

// ============================================================================
// Query & Mutation Result Type Narrowing (Zero Deep Recursion)
// ============================================================================

type BaseSelectedProps<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TQuery,
> = TQuery extends {
  readonly select: readonly (infer K extends keyof EntityProps<TModel, TEntityName>)[];
}
  ? Pick<EntityProps<TModel, TEntityName>, K>
  : EntityProps<TModel, TEntityName>;

type WrapExpandedNav<TNav extends NavigationModel, TItem> = TNav['collection'] extends true
  ? TItem[]
  : TNav['nullable'] extends true
    ? TItem | null
    : TItem;

type ExpandEntryResult<
  TModel extends ServiceModel,
  TNav extends NavigationModel,
  TSubQuery,
  TDepth extends readonly unknown[],
> = ExpandTargetName<TModel, TNav['target']> extends infer TTarget extends keyof TModel['entities'] &
  string
  ? TSubQuery extends true
    ? WrapExpandedNav<TNav, EntityProps<TModel, TTarget>>
    : TDepth['length'] extends 5
      ? WrapExpandedNav<TNav, EntityProps<TModel, TTarget>>
      : WrapExpandedNav<
          TNav,
          QueryResultItem<TModel, TTarget, TSubQuery, readonly [unknown, ...TDepth]>
        >
  : unknown;

type ExpandedNavProps<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TExpand extends object,
  TDepth extends readonly unknown[],
> = {
  readonly [K in keyof TExpand as K extends keyof EntityNavs<TModel, TEntityName>
    ? undefined extends TExpand[K]
      ? TExpand[K] extends undefined
        ? never
        : K
      : K
    : never]: K extends keyof EntityNavs<TModel, TEntityName>
    ? EntityNavs<TModel, TEntityName>[K] extends infer TNav extends NavigationModel
      ? ExpandEntryResult<TModel, TNav, Exclude<TExpand[K], undefined>, TDepth>
      : never
    : never;
};

/**
 * Narrows an entity output type based on `select` and `expand` keys in `TQuery`.
 * Preserves pre-resolved generated `interface` property types directly via `Pick`.
 */
export type QueryResultItem<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TQuery = {},
  TDepth extends readonly unknown[] = [],
> = TQuery extends { readonly expand: infer TExpand extends object }
  ? [keyof ExpandedNavProps<TModel, TEntityName, TExpand, TDepth>] extends [never]
    ? BaseSelectedProps<TModel, TEntityName, TQuery>
    : BaseSelectedProps<TModel, TEntityName, TQuery> &
        ExpandedNavProps<TModel, TEntityName, TExpand, TDepth>
  : BaseSelectedProps<TModel, TEntityName, TQuery>;

/**
 * Result data type for `create()`. Narrows to `select` keys whenever `select` is provided,
 * even when `prefer.return_representation: true` is also specified.
 */
export type CreateResult<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TOptions = undefined,
> = TOptions extends { readonly prefer: { readonly return_representation: false } }
  ? undefined
  : TOptions extends { readonly select: readonly (infer _K)[] }
    ? QueryResultItem<TModel, TEntityName, TOptions>
    : TOptions extends { readonly prefer: { readonly return_representation: true } }
      ? QueryResultItem<TModel, TEntityName, TOptions>
      : undefined;

/**
 * Result data type for `update()`. Narrows to `select` keys whenever `select` is provided,
 * even when `prefer.return_representation: true` is also specified.
 */
export type UpdateResult<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TOptions = undefined,
> = CreateResult<TModel, TEntityName, TOptions>;

// ============================================================================
// URL Normalization, Prefer Header & Query Serialization
// ============================================================================

/**
 * Joins `baseUrl` and path/query segments cleanly without double slashes or trailing-slash
 * corruption inside query strings.
 */
export function normalizePath(baseUrl: string, ...segments: readonly string[]): string {
  const baseLen = baseUrl.length;
  const hasLeadingSlash = baseLen > 0 && baseUrl.charCodeAt(0) === 47;
  let baseEnd = baseLen;
  while (baseEnd > 0 && baseUrl.charCodeAt(baseEnd - 1) === 47) {
    baseEnd--;
  }
  let result = baseEnd === 0 ? (hasLeadingSlash ? '/' : '') : baseEnd === baseLen ? baseUrl : baseUrl.slice(0, baseEnd);

  for (let i = 0; i < segments.length; i++) {
    const rawSeg = segments[i];
    if (!rawSeg) {
      continue;
    }
    const segLen = rawSeg.length;
    if (rawSeg.charCodeAt(0) === 63 /* '?' */) {
      result += rawSeg;
      continue;
    }

    const qIdx = rawSeg.indexOf('?');
    const pathEndLimit = qIdx >= 0 ? qIdx : segLen;
    let pStart = 0;
    while (pStart < pathEndLimit && rawSeg.charCodeAt(pStart) === 47) {
      pStart++;
    }
    let pEnd = pathEndLimit;
    while (pEnd > pStart && rawSeg.charCodeAt(pEnd - 1) === 47) {
      pEnd--;
    }

    if (pEnd > pStart) {
      const cleanPath =
        pStart === 0 && pEnd === segLen ? rawSeg : rawSeg.slice(pStart, pEnd);
      if (result === '/') {
        result = `/${cleanPath}`;
      } else if (result.length > 0) {
        result = `${result}/${cleanPath}`;
      } else {
        result = cleanPath;
      }
    }

    if (qIdx >= 0) {
      result += rawSeg.slice(qIdx);
    }
  }

  return result;
}

/**
 * Builds an OData `Prefer` header string from structured `PreferOptions`.
 */
export function buildPreferHeader(prefer?: PreferOptions): string | undefined {
  if (!prefer) {
    return undefined;
  }

  const tokens: string[] = [];

  if (prefer.maxpagesize !== undefined) {
    if (!Number.isInteger(prefer.maxpagesize) || prefer.maxpagesize < 1) {
      throw new Error(`Invalid prefer.maxpagesize: expected positive integer, got ${prefer.maxpagesize}`);
    }
    tokens.push(`odata.maxpagesize=${prefer.maxpagesize}`);
  }

  if (prefer.return_representation === true) {
    tokens.push('return=representation');
  } else if (prefer.return_representation === false) {
    tokens.push('return=minimal');
  }

  if (prefer.include_annotations !== undefined) {
    const rawVal = prefer.include_annotations;
    const quoted =
      rawVal.startsWith('"') && rawVal.endsWith('"') ? rawVal : `"${rawVal}"`;
    tokens.push(`odata.include-annotations=${quoted}`);
  }

  if (prefer.continue_on_error === true) {
    tokens.push('odata.continue-on-error');
  }

  if (prefer.raw !== undefined) {
    const rawList = Array.isArray(prefer.raw) ? prefer.raw : [prefer.raw];
    for (const item of rawList) {
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        tokens.push(trimmed);
      }
    }
  }

  return tokens.length > 0 ? tokens.join(', ') : undefined;
}

/**
 * Builds merged request headers from `QueryOperationOptions` / `MutationOperationOptions`.
 */
export function buildOperationHeaders(
  options?: QueryOperationOptions | MutationOperationOptions,
): Record<string, string> | undefined {
  if (!options) {
    return undefined;
  }
  const prefer = buildPreferHeader(options.prefer);
  if (!prefer && !options.headers) {
    return undefined;
  }
  return mergeRequestHeaders(
    prefer ? { Prefer: prefer } : undefined,
    options.headers,
  );
}

type RuntimeQueryLike = {
  readonly select?: readonly string[];
  readonly expand?: Readonly<Record<string, unknown>>;
  readonly filter?: (f: FilterBuilder<ServiceModel, string>) => FilterExpr;
  readonly orderby?:
    | readonly [string, OrderDirection?]
    | readonly (readonly [string, OrderDirection?])[];
  readonly top?: number;
  readonly skip?: number;
  readonly count?: boolean;
  readonly search?: string;
};

function serializeOrderBy(
  orderby: NonNullable<RuntimeQueryLike['orderby']>,
): string | undefined {
  if (orderby.length === 0) {
    return undefined;
  }

  if (!Array.isArray(orderby[0])) {
    const single = orderby as readonly [string, OrderDirection?];
    const prop = single[0];
    const dir = single[1] ?? 'asc';
    if (!prop) {
      throw new Error('Invalid $orderby clause: property name cannot be empty');
    }
    if (dir !== 'asc' && dir !== 'desc') {
      throw new Error(`Invalid $orderby direction "${String(dir)}" for "${prop}"`);
    }
    return `${prop} ${dir}`;
  }

  const clauses = orderby as readonly (readonly [string, OrderDirection?])[];
  if (clauses.length === 1) {
    const clause = clauses[0]!;
    const prop = clause[0];
    const dir = clause[1] ?? 'asc';
    if (!prop) {
      throw new Error('Invalid $orderby clause: property name cannot be empty');
    }
    if (dir !== 'asc' && dir !== 'desc') {
      throw new Error(`Invalid $orderby direction "${String(dir)}" for "${prop}"`);
    }
    return `${prop} ${dir}`;
  }

  const parts: string[] = new Array<string>(clauses.length);
  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i]!;
    const prop = clause[0];
    const dir = clause[1] ?? 'asc';
    if (!prop) {
      throw new Error('Invalid $orderby clause: property name cannot be empty');
    }
    if (dir !== 'asc' && dir !== 'desc') {
      throw new Error(`Invalid $orderby direction "${String(dir)}" for "${prop}"`);
    }
    parts[i] = `${prop} ${dir}`;
  }

  return parts.join(',');
}

function serializeQueryParts(
  entityTypeName: string,
  query: RuntimeQueryLike,
  index: SchemaIndex,
): string[] {
  const entityDef = index.getEntityType(entityTypeName);
  if (!entityDef) {
    throw new Error(`Unknown entity type "${entityTypeName}"`);
  }

  const parts: string[] = [];

  if (query.select && query.select.length > 0) {
    parts.push(`$select=${query.select.join(',')}`);
  }

  if (query.expand) {
    const expandClauses: string[] = [];
    for (const navName in query.expand) {
      const subQuery = query.expand[navName];
      if (subQuery === undefined || subQuery === false) {
        continue;
      }
      const navDef = entityDef.navigations[navName];
      if (!navDef) {
        throw new Error(`Unknown navigation property "${navName}" on "${entityTypeName}"`);
      }
      if (subQuery === true) {
        expandClauses.push(navName);
        continue;
      }
      if (typeof subQuery !== 'object' || subQuery === null || Array.isArray(subQuery)) {
        throw new Error(`Invalid expand option for "${navName}" on "${entityTypeName}"`);
      }

      const nestedParts = serializeQueryParts(navDef.target, subQuery as RuntimeQueryLike, index);
      if (nestedParts.length > 0) {
        expandClauses.push(`${navName}(${nestedParts.join(';')})`);
      } else {
        expandClauses.push(navName);
      }
    }

    if (expandClauses.length > 0) {
      parts.push(`$expand=${expandClauses.join(',')}`);
    }
  }

  if (query.filter) {
    const builder = createFilterBuilder<ServiceModel, string>(entityTypeName, index);
    const expr = query.filter(builder);
    const node = extractFilterNode(expr);
    const filterSql = serializeFilter(node, index);
    if (filterSql.length > 0) {
      parts.push(`$filter=${encodeURIComponent(filterSql)}`);
    }
  }

  if (query.orderby) {
    const orderSql = serializeOrderBy(query.orderby);
    if (orderSql) {
      parts.push(`$orderby=${orderSql}`);
    }
  }

  if (query.top !== undefined) {
    if (!Number.isInteger(query.top) || query.top < 0) {
      throw new Error(`Invalid $top value: expected non-negative integer, got ${query.top}`);
    }
    parts.push(`$top=${query.top}`);
  }

  if (query.skip !== undefined) {
    if (!Number.isInteger(query.skip) || query.skip < 0) {
      throw new Error(`Invalid $skip value: expected non-negative integer, got ${query.skip}`);
    }
    parts.push(`$skip=${query.skip}`);
  }

  if (query.count !== undefined) {
    parts.push(`$count=${query.count ? 'true' : 'false'}`);
  }

  if (query.search !== undefined && query.search.length > 0) {
    parts.push(`$search=${encodeURIComponent(query.search)}`);
  }

  return parts;
}

/**
 * Serializes a collection or single query object (including nested `$expand` options
 * such as `$select`, `$expand`, `$filter`, `$orderby`, `$top`, `$skip`, `$count`, `$search`)
 * into an OData query string without a leading `?`.
 */
export function serializeQueryString(
  entityTypeName: string,
  query: RuntimeQueryLike | undefined,
  index: SchemaIndex,
): string {
  if (!query) {
    return '';
  }
  return serializeQueryParts(entityTypeName, query, index).join('&');
}
