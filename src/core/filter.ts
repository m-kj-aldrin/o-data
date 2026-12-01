import type { ResolvedEntityType, SchemaIndex } from '../schema/index-cache.js';
import type {
  EntityModel,
  FilterPropDescriptor,
  FilterPropKind,
  NavigationModel,
  ServiceModel,
  TypeRef,
} from '../schema/types.js';
import { formatUrlLiteral } from './codec.js';

// ============================================================================
// Filter AST & Wrapper Types (Decision 6)
// ============================================================================

/** Supported comparison and string-predicate operators in `FilterNode` clauses. */
export type FilterComparisonOp =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'ge'
  | 'lt'
  | 'le'
  | 'in'
  | 'contains'
  | 'startswith'
  | 'endswith';

/** Immutable OData `$filter` abstract syntax tree. */
export type FilterNode =
  | { readonly kind: 'empty' }
  | {
      readonly kind: 'clause';
      readonly path: readonly string[];
      readonly propType: TypeRef;
      readonly op: FilterComparisonOp;
      readonly value: unknown;
    }
  | {
      readonly kind: 'logical';
      readonly op: 'and' | 'or';
      readonly nodes: readonly FilterNode[];
    }
  | { readonly kind: 'not'; readonly node: FilterNode }
  | {
      readonly kind: 'lambda';
      readonly op: 'any' | 'all';
      readonly path: readonly string[];
      readonly predicate: FilterNode;
    };

export const FILTER_EXPR_SYMBOL = Symbol.for('@mkja/o-data/FilterExpr');

/** Opaque typed wrapper carrying an immutable `FilterNode` AST. */
export type FilterExpr = {
  readonly [FILTER_EXPR_SYMBOL]: true;
  readonly node: FilterNode;
};

// ============================================================================
// Typed FilterBuilder Contract (Decision 6)
// ============================================================================

type EntityFilterProps<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string
> = TModel['entities'][TEntityName]['filterProps'];

type EntityNavigations<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string
> = TModel['entities'][TEntityName]['navigations'];

type EqPropKind = Exclude<FilterPropKind, 'complex' | 'untyped'>;

type OrderablePropKind =
  | 'number'
  | 'date'
  | 'datetimeoffset'
  | 'timeofday'
  | 'duration'
  | 'string';

type EqPropKeys<TProps extends Record<string, FilterPropDescriptor>> = {
  [K in keyof TProps & string]: TProps[K]['kind'] extends EqPropKind ? K : never;
}[keyof TProps & string];

type OrderablePropKeys<TProps extends Record<string, FilterPropDescriptor>> = {
  [K in keyof TProps & string]: TProps[K]['kind'] extends OrderablePropKind ? K : never;
}[keyof TProps & string];

type StringPropKeys<TProps extends Record<string, FilterPropDescriptor>> = {
  [K in keyof TProps & string]: TProps[K]['kind'] extends 'string' ? K : never;
}[keyof TProps & string];

type FilterPropValue<TDesc extends FilterPropDescriptor> =
  [TDesc['nullable']] extends [true] ? TDesc['input'] | null : TDesc['input'];

type SingleNavKeys<TNavs extends Record<string, NavigationModel>> = {
  [K in keyof TNavs & string]: TNavs[K]['collection'] extends false ? K : never;
}[keyof TNavs & string];

type CollectionNavKeys<TNavs extends Record<string, NavigationModel>> = {
  [K in keyof TNavs & string]: TNavs[K]['collection'] extends true ? K : never;
}[keyof TNavs & string];

type TargetEntityName<
  TModel extends ServiceModel,
  TTarget extends string
> = TTarget extends keyof TModel['entities'] & string ? TTarget : never;

/**
 * Strongly typed method-per-operator OData `$filter` builder for a specific entity type.
 * Operator availability and value nullability are enforced per `FilterPropDescriptor`.
 */
export interface FilterBuilder<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string
> {
  eq<K extends EqPropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: FilterPropValue<EntityFilterProps<TModel, TEntityName>[K]>,
  ): FilterExpr;

  ne<K extends EqPropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: FilterPropValue<EntityFilterProps<TModel, TEntityName>[K]>,
  ): FilterExpr;

  gt<K extends OrderablePropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: EntityFilterProps<TModel, TEntityName>[K]['input'],
  ): FilterExpr;

  ge<K extends OrderablePropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: EntityFilterProps<TModel, TEntityName>[K]['input'],
  ): FilterExpr;

  lt<K extends OrderablePropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: EntityFilterProps<TModel, TEntityName>[K]['input'],
  ): FilterExpr;

  le<K extends OrderablePropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: EntityFilterProps<TModel, TEntityName>[K]['input'],
  ): FilterExpr;

  in<K extends EqPropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    values: readonly FilterPropValue<EntityFilterProps<TModel, TEntityName>[K]>[],
  ): FilterExpr;

  contains<K extends StringPropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: string,
  ): FilterExpr;

  startswith<K extends StringPropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: string,
  ): FilterExpr;

  endswith<K extends StringPropKeys<EntityFilterProps<TModel, TEntityName>>>(
    prop: K,
    value: string,
  ): FilterExpr;

  and(...exprs: readonly FilterExpr[]): FilterExpr;
  and(exprs: readonly FilterExpr[]): FilterExpr;

  or(...exprs: readonly FilterExpr[]): FilterExpr;
  or(exprs: readonly FilterExpr[]): FilterExpr;

  not(expr: FilterExpr): FilterExpr;

  nav<K extends SingleNavKeys<EntityNavigations<TModel, TEntityName>>>(
    navProp: K,
    predicate: (
      builder: FilterBuilder<
        TModel,
        TargetEntityName<TModel, EntityNavigations<TModel, TEntityName>[K]['target']>
      >,
    ) => FilterExpr,
  ): FilterExpr;

  any<K extends CollectionNavKeys<EntityNavigations<TModel, TEntityName>>>(
    navProp: K,
    predicate: (
      builder: FilterBuilder<
        TModel,
        TargetEntityName<TModel, EntityNavigations<TModel, TEntityName>[K]['target']>
      >,
    ) => FilterExpr,
  ): FilterExpr;

  all<K extends CollectionNavKeys<EntityNavigations<TModel, TEntityName>>>(
    navProp: K,
    predicate: (
      builder: FilterBuilder<
        TModel,
        TargetEntityName<TModel, EntityNavigations<TModel, TEntityName>[K]['target']>
      >,
    ) => FilterExpr,
  ): FilterExpr;
}

// ============================================================================
// AST Helpers & Prototype-Based FilterBuilder Implementation
// ============================================================================

const EMPTY_NODE: FilterNode = Object.freeze({ kind: 'empty' });
const EMPTY_EXPR: FilterExpr = Object.freeze({
  [FILTER_EXPR_SYMBOL]: true as const,
  node: EMPTY_NODE,
});
const EMPTY_PATH: readonly string[] = Object.freeze([]);

const ORDERABLE_EDM_TYPES: ReadonlySet<string> = new Set([
  'Edm.String',
  'Edm.Byte',
  'Edm.SByte',
  'Edm.Int16',
  'Edm.Int32',
  'Edm.Int64',
  'Edm.Single',
  'Edm.Double',
  'Edm.Decimal',
  'Edm.Date',
  'Edm.DateTimeOffset',
  'Edm.TimeOfDay',
  'Edm.Duration',
]);

const singlePathCache = new WeakMap<ResolvedEntityType, Map<string, readonly [string]>>();
const rootBuilderCache = new WeakMap<SchemaIndex, Map<string, FilterBuilderImpl>>();

function getCachedSinglePath(entityDef: ResolvedEntityType, prop: string): readonly [string] {
  let map = singlePathCache.get(entityDef);
  if (!map) {
    map = new Map<string, readonly [string]>();
    singlePathCache.set(entityDef, map);
  }
  let cached = map.get(prop);
  if (!cached) {
    cached = Object.freeze([prop] as const);
    map.set(prop, cached);
  }
  return cached;
}

function makeFilterExpr(node: FilterNode): FilterExpr {
  return {
    [FILTER_EXPR_SYMBOL]: true as const,
    node,
  };
}

/** Type guard checking whether a runtime value is a `FilterExpr`. */
export function isFilterExpr(value: unknown): value is FilterExpr {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as FilterExpr)[FILTER_EXPR_SYMBOL] === true
  );
}

/** Extracts the underlying immutable `FilterNode` AST from a `FilterExpr`. */
export function extractFilterNode(expr: FilterExpr): FilterNode {
  if (!isFilterExpr(expr)) {
    throw new Error('Expected a FilterExpr created by FilterBuilder');
  }
  return expr.node;
}

function buildLogicalNode(op: 'and' | 'or', args: readonly unknown[]): FilterNode {
  const exprs: readonly FilterExpr[] =
    args.length === 1 && Array.isArray(args[0])
      ? (args[0] as readonly FilterExpr[])
      : (args as readonly FilterExpr[]);

  const len = exprs.length;
  if (len === 0) {
    return EMPTY_NODE;
  }

  let firstNonEmpty: FilterNode | undefined;
  let nonEmpty: FilterNode[] | undefined;

  for (let i = 0; i < len; i++) {
    const node = extractFilterNode(exprs[i]!);
    if (node.kind === 'empty') {
      continue;
    }
    if (firstNonEmpty === undefined) {
      firstNonEmpty = node;
    } else {
      if (!nonEmpty) {
        nonEmpty = [firstNonEmpty, node];
      } else {
        nonEmpty.push(node);
      }
    }
  }

  if (firstNonEmpty === undefined) {
    return EMPTY_NODE;
  }
  if (!nonEmpty) {
    return firstNonEmpty;
  }
  return Object.freeze({
    kind: 'logical',
    op,
    nodes: Object.freeze(nonEmpty),
  });
}

function cloneSafeValue(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    const len = value.length;
    const cloned = new Array<unknown>(len);
    for (let i = 0; i < len; i++) {
      cloned[i] = cloneSafeValue(value[i]);
    }
    return Object.freeze(cloned);
  }
  return value;
}

function assertClauseTypeAllowed(
  op: FilterComparisonOp,
  propName: string,
  propType: TypeRef,
  value: unknown,
): void {
  if (propType.kind === 'complex' || propType.kind === 'entity') {
    throw new Error(`Property "${propName}" (${propType.kind}) cannot be filtered with "${op}"`);
  }
  if (propType.kind === 'primitive' && propType.type === 'Edm.Untyped') {
    throw new Error(`Untyped property "${propName}" cannot be filtered with "${op}"`);
  }

  if (op === 'contains' || op === 'startswith' || op === 'endswith') {
    if (propType.collection || propType.kind !== 'primitive' || propType.type !== 'Edm.String') {
      throw new Error(`Operator "${op}" is only valid on Edm.String properties (got "${propName}")`);
    }
    if (typeof value !== 'string') {
      throw new Error(`Operator "${op}" requires a string value for property "${propName}"`);
    }
    return;
  }

  if (op === 'gt' || op === 'ge' || op === 'lt' || op === 'le') {
    if (propType.collection || propType.kind !== 'primitive' || !ORDERABLE_EDM_TYPES.has(propType.type)) {
      throw new Error(`Operator "${op}" is not supported on property "${propName}"`);
    }
    if (value === null || value === undefined) {
      throw new Error(`Operator "${op}" requires a non-null value for property "${propName}"`);
    }
    return;
  }

  if (op === 'in') {
    if (!Array.isArray(value)) {
      throw new Error(`Operator "in" requires an array of values for property "${propName}"`);
    }
    return;
  }

  if (value === undefined) {
    throw new Error(`Operator "${op}" requires a defined value for property "${propName}"`);
  }
}

class FilterBuilderImpl {
  private readonly entityTypeName: string;
  private readonly entityDef: ResolvedEntityType;
  private readonly index: SchemaIndex;
  private readonly basePath: readonly string[];

  public constructor(
    entityTypeName: string,
    entityDef: ResolvedEntityType,
    index: SchemaIndex,
    basePath: readonly string[],
  ) {
    this.entityTypeName = entityTypeName;
    this.entityDef = entityDef;
    this.index = index;
    this.basePath = basePath;
  }

  private makeClause(op: FilterComparisonOp, prop: string, value: unknown): FilterExpr {
    const propType = this.entityDef.properties[prop];
    if (!propType) {
      throw new Error(`Unknown property "${prop}" on entity type "${this.entityTypeName}"`);
    }

    assertClauseTypeAllowed(op, prop, propType, value);

    const path =
      this.basePath.length === 0
        ? getCachedSinglePath(this.entityDef, prop)
        : Object.freeze([...this.basePath, prop]);

    return makeFilterExpr(
      Object.freeze({
        kind: 'clause',
        path,
        propType,
        op,
        value: cloneSafeValue(value),
      }),
    );
  }

  private makeLambda(
    op: 'any' | 'all',
    navProp: string,
    predicate: (builder: FilterBuilder<ServiceModel, string>) => FilterExpr,
  ): FilterExpr {
    const navDef = this.entityDef.navigations[navProp];
    if (!navDef) {
      throw new Error(`Unknown navigation "${navProp}" on entity type "${this.entityTypeName}"`);
    }
    if (!navDef.collection) {
      throw new Error(
        `Navigation "${navProp}" on entity type "${this.entityTypeName}" is single-valued; use nav() instead of ${op}()`,
      );
    }

    const innerBuilder = getOrCreateRootBuilder(navDef.target, this.index);
    const predicateNode = extractFilterNode(predicate(innerBuilder as unknown as FilterBuilder<ServiceModel, string>));
    const path =
      this.basePath.length === 0
        ? getCachedSinglePath(this.entityDef, navProp)
        : Object.freeze([...this.basePath, navProp]);

    return makeFilterExpr(
      Object.freeze({
        kind: 'lambda',
        op,
        path,
        predicate: predicateNode,
      }),
    );
  }

  public eq(prop: string, value: unknown): FilterExpr {
    return this.makeClause('eq', prop, value);
  }

  public ne(prop: string, value: unknown): FilterExpr {
    return this.makeClause('ne', prop, value);
  }

  public gt(prop: string, value: unknown): FilterExpr {
    return this.makeClause('gt', prop, value);
  }

  public ge(prop: string, value: unknown): FilterExpr {
    return this.makeClause('ge', prop, value);
  }

  public lt(prop: string, value: unknown): FilterExpr {
    return this.makeClause('lt', prop, value);
  }

  public le(prop: string, value: unknown): FilterExpr {
    return this.makeClause('le', prop, value);
  }

  public in(prop: string, values: readonly unknown[]): FilterExpr {
    return this.makeClause('in', prop, values);
  }

  public contains(prop: string, value: string): FilterExpr {
    return this.makeClause('contains', prop, value);
  }

  public startswith(prop: string, value: string): FilterExpr {
    return this.makeClause('startswith', prop, value);
  }

  public endswith(prop: string, value: string): FilterExpr {
    return this.makeClause('endswith', prop, value);
  }

  public and(...args: readonly unknown[]): FilterExpr {
    return makeFilterExpr(buildLogicalNode('and', args));
  }

  public or(...args: readonly unknown[]): FilterExpr {
    return makeFilterExpr(buildLogicalNode('or', args));
  }

  public not(expr: FilterExpr): FilterExpr {
    const inner = extractFilterNode(expr);
    if (inner.kind === 'empty') {
      return EMPTY_EXPR;
    }
    return makeFilterExpr(Object.freeze({ kind: 'not', node: inner }));
  }

  public nav(
    navProp: string,
    predicate: (builder: FilterBuilder<ServiceModel, string>) => FilterExpr,
  ): FilterExpr {
    const navDef = this.entityDef.navigations[navProp];
    if (!navDef) {
      throw new Error(`Unknown navigation "${navProp}" on entity type "${this.entityTypeName}"`);
    }
    if (navDef.collection) {
      throw new Error(
        `Navigation "${navProp}" on entity type "${this.entityTypeName}" is a collection; use any() or all() instead of nav()`,
      );
    }
    const targetDef = this.index.getEntityType(navDef.target);
    if (!targetDef) {
      throw new Error(`Unknown entity type "${navDef.target}"`);
    }
    const childPath =
      this.basePath.length === 0
        ? getCachedSinglePath(this.entityDef, navProp)
        : [...this.basePath, navProp];
    const childBuilder = new FilterBuilderImpl(navDef.target, targetDef, this.index, childPath);
    return predicate(childBuilder as unknown as FilterBuilder<ServiceModel, string>);
  }

  public any(
    navProp: string,
    predicate: (builder: FilterBuilder<ServiceModel, string>) => FilterExpr,
  ): FilterExpr {
    return this.makeLambda('any', navProp, predicate);
  }

  public all(
    navProp: string,
    predicate: (builder: FilterBuilder<ServiceModel, string>) => FilterExpr,
  ): FilterExpr {
    return this.makeLambda('all', navProp, predicate);
  }
}

function getOrCreateRootBuilder(entityTypeName: string, index: SchemaIndex): FilterBuilderImpl {
  let byEntity = rootBuilderCache.get(index);
  if (byEntity) {
    const cached = byEntity.get(entityTypeName);
    if (cached) {
      return cached;
    }
  }
  const entityDef = index.getEntityType(entityTypeName);
  if (!entityDef) {
    throw new Error(`Unknown entity type "${entityTypeName}"`);
  }
  const builder = new FilterBuilderImpl(entityTypeName, entityDef, index, EMPTY_PATH);
  Object.freeze(builder);
  if (!byEntity) {
    byEntity = new Map<string, FilterBuilderImpl>();
    rootBuilderCache.set(index, byEntity);
  }
  byEntity.set(entityTypeName, builder);
  return builder;
}

/**
 * Creates a typed `FilterBuilder` rooted at `entityTypeName`, resolving property `TypeRef`s and
 * navigation targets from `index`.
 */
export function createFilterBuilder<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string
>(
  entityTypeName: string,
  index: SchemaIndex,
): FilterBuilder<TModel, TEntityName> {
  return getOrCreateRootBuilder(entityTypeName, index) as unknown as FilterBuilder<TModel, TEntityName>;
}

// ============================================================================
// Filter AST Serializer
// ============================================================================

type SerializeContext = {
  nextLambdaVar: number;
};

function formatQualifiedPath(
  path: readonly string[],
  enclosingLambdaVar: string | undefined,
): string {
  const len = path.length;
  if (len === 0) {
    throw new Error('Filter clause/lambda path cannot be empty');
  }
  const joined = len === 1 ? path[0]! : path.join('/');
  return enclosingLambdaVar ? `${enclosingLambdaVar}/${joined}` : joined;
}

function serializeClause(
  node: Extract<FilterNode, { kind: 'clause' }>,
  index: SchemaIndex,
  enclosingLambdaVar: string | undefined,
): string {
  const fieldPath = formatQualifiedPath(node.path, enclosingLambdaVar);

  switch (node.op) {
    case 'eq':
    case 'ne':
    case 'gt':
    case 'ge':
    case 'lt':
    case 'le': {
      const literal = formatUrlLiteral(node.value, node.propType, index);
      return `${fieldPath} ${node.op} ${literal}`;
    }
    case 'in': {
      if (!Array.isArray(node.value)) {
        throw new Error(`Expected array value for "in" clause on "${fieldPath}"`);
      }
      const itemRef: TypeRef = node.propType.collection
        ? { ...node.propType, collection: false }
        : node.propType;
      const arr = node.value;
      const len = arr.length;
      if (len === 0) {
        return `${fieldPath} in ()`;
      }
      if (len === 1) {
        return `${fieldPath} in (${formatUrlLiteral(arr[0], itemRef, index)})`;
      }
      const formattedItems = new Array<string>(len);
      for (let i = 0; i < len; i++) {
        formattedItems[i] = formatUrlLiteral(arr[i], itemRef, index);
      }
      return `${fieldPath} in (${formattedItems.join(',')})`;
    }
    case 'contains':
    case 'startswith':
    case 'endswith': {
      const literal = formatUrlLiteral(node.value, node.propType, index);
      return `${node.op}(${fieldPath},${literal})`;
    }
  }
}

function serializeNode(
  node: FilterNode,
  index: SchemaIndex,
  ctx: SerializeContext,
  enclosingLambdaVar: string | undefined,
): string {
  switch (node.kind) {
    case 'empty':
      return '';

    case 'clause':
      return serializeClause(node, index, enclosingLambdaVar);

    case 'not': {
      const inner = serializeNode(node.node, index, ctx, enclosingLambdaVar);
      return inner ? `not (${inner})` : '';
    }

    case 'logical': {
      const children = node.nodes;
      const len = children.length;
      let count = 0;
      let firstText = '';
      let firstChild: FilterNode | undefined;
      let out = '';

      for (let i = 0; i < len; i++) {
        const child = children[i]!;
        const text = serializeNode(child, index, ctx, enclosingLambdaVar);
        if (!text) {
          continue;
        }
        if (count === 0) {
          firstText = text;
          firstChild = child;
          count = 1;
        } else if (count === 1) {
          const left =
            firstChild!.kind === 'logical' && firstChild!.op !== node.op
              ? `(${firstText})`
              : firstText;
          const right =
            child.kind === 'logical' && child.op !== node.op ? `(${text})` : text;
          out = `${left} ${node.op} ${right}`;
          count = 2;
        } else {
          const next =
            child.kind === 'logical' && child.op !== node.op ? `(${text})` : text;
          out = `${out} ${node.op} ${next}`;
          count++;
        }
      }

      if (count === 0) {
        return '';
      }
      return count === 1 ? firstText : out;
    }

    case 'lambda': {
      const lambdaPath = formatQualifiedPath(node.path, enclosingLambdaVar);
      const lambdaVar = `p${ctx.nextLambdaVar++}`;
      const predicateSql = serializeNode(node.predicate, index, ctx, lambdaVar);
      if (!predicateSql) {
        if (node.op === 'all') {
          throw new Error(`Lambda "all" on "${lambdaPath}" requires a non-empty predicate`);
        }
        return `${lambdaPath}/any()`;
      }
      return `${lambdaPath}/${node.op}(${lambdaVar}:${predicateSql})`;
    }
  }
}

/**
 * Serializes a `FilterNode` AST into an OData 4.01 `$filter` expression string using schema-driven
 * `formatUrlLiteral` encoding and fresh lambda range variables (`p0`, `p1`, ...).
 */
export function serializeFilter(node: FilterNode, index: SchemaIndex): string {
  return serializeNode(node, index, { nextLambdaVar: 0 }, undefined);
}
