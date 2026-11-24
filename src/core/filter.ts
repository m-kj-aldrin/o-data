import type { SchemaIndex } from '../schema/index-cache.js';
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
// AST Helpers & Runtime FilterBuilder Implementation
// ============================================================================

const EMPTY_NODE: FilterNode = Object.freeze({ kind: 'empty' });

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

function freezeNode<T extends FilterNode>(node: T): T {
  if (node.kind === 'clause') {
    Object.freeze(node.path);
  } else if (node.kind === 'logical') {
    Object.freeze(node.nodes);
  } else if (node.kind === 'lambda') {
    Object.freeze(node.path);
  }
  return Object.freeze(node);
}

function makeFilterExpr(node: FilterNode): FilterExpr {
  return Object.freeze({
    [FILTER_EXPR_SYMBOL]: true as const,
    node,
  });
}

/** Type guard checking whether a runtime value is a `FilterExpr`. */
export function isFilterExpr(value: unknown): value is FilterExpr {
  return (
    typeof value === 'object' &&
    value !== null &&
    FILTER_EXPR_SYMBOL in value &&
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

function normalizeLogicalArgs(args: readonly unknown[]): readonly FilterExpr[] {
  if (args.length === 1 && Array.isArray(args[0])) {
    return args[0] as readonly FilterExpr[];
  }
  return args as readonly FilterExpr[];
}

function buildLogicalNode(op: 'and' | 'or', exprs: readonly FilterExpr[]): FilterNode {
  const nonEmpty: FilterNode[] = [];
  for (const expr of exprs) {
    const node = extractFilterNode(expr);
    if (node.kind !== 'empty') {
      nonEmpty.push(node);
    }
  }

  if (nonEmpty.length === 0) {
    return EMPTY_NODE;
  }
  if (nonEmpty.length === 1) {
    return nonEmpty[0]!;
  }
  return freezeNode({
    kind: 'logical',
    op,
    nodes: Object.freeze(nonEmpty),
  });
}

function cloneSafeValue(value: unknown): unknown {
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (Array.isArray(value)) {
    return Object.freeze(value.map(cloneSafeValue));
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

function createFilterBuilderInternal<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string
>(
  entityTypeName: string,
  index: SchemaIndex,
  basePath: readonly string[],
): FilterBuilder<TModel, TEntityName> {
  const entityDef = index.getEntityType(entityTypeName);
  if (!entityDef) {
    throw new Error(`Unknown entity type "${entityTypeName}"`);
  }

  const makeClause = (
    op: FilterComparisonOp,
    prop: string,
    value: unknown,
  ): FilterExpr => {
    const propType = entityDef.properties[prop];
    if (!propType) {
      throw new Error(`Unknown property "${prop}" on entity type "${entityTypeName}"`);
    }

    assertClauseTypeAllowed(op, prop, propType, value);

    return makeFilterExpr(
      freezeNode({
        kind: 'clause',
        path: Object.freeze([...basePath, prop]),
        propType,
        op,
        value: cloneSafeValue(value),
      }),
    );
  };

  const makeLambda = (
    op: 'any' | 'all',
    navProp: string,
    predicate: (builder: FilterBuilder<TModel, never>) => FilterExpr,
  ): FilterExpr => {
    const navDef = entityDef.navigations[navProp];
    if (!navDef) {
      throw new Error(`Unknown navigation "${navProp}" on entity type "${entityTypeName}"`);
    }
    if (!navDef.collection) {
      throw new Error(
        `Navigation "${navProp}" on entity type "${entityTypeName}" is single-valued; use nav() instead of ${op}()`,
      );
    }

    const innerBuilder = createFilterBuilderInternal<TModel, never>(
      navDef.target,
      index,
      [],
    );
    const predicateNode = extractFilterNode(predicate(innerBuilder));

    return makeFilterExpr(
      freezeNode({
        kind: 'lambda',
        op,
        path: Object.freeze([...basePath, navProp]),
        predicate: predicateNode,
      }),
    );
  };

  const builder: FilterBuilder<TModel, TEntityName> = {
    eq: (prop, value) => makeClause('eq', prop, value),
    ne: (prop, value) => makeClause('ne', prop, value),
    gt: (prop, value) => makeClause('gt', prop, value),
    ge: (prop, value) => makeClause('ge', prop, value),
    lt: (prop, value) => makeClause('lt', prop, value),
    le: (prop, value) => makeClause('le', prop, value),
    in: (prop, values) => makeClause('in', prop, values),
    contains: (prop, value) => makeClause('contains', prop, value),
    startswith: (prop, value) => makeClause('startswith', prop, value),
    endswith: (prop, value) => makeClause('endswith', prop, value),

    and: (...args: readonly unknown[]) =>
      makeFilterExpr(buildLogicalNode('and', normalizeLogicalArgs(args))),

    or: (...args: readonly unknown[]) =>
      makeFilterExpr(buildLogicalNode('or', normalizeLogicalArgs(args))),

    not: (expr: FilterExpr) => {
      const inner = extractFilterNode(expr);
      if (inner.kind === 'empty') {
        return makeFilterExpr(EMPTY_NODE);
      }
      return makeFilterExpr(freezeNode({ kind: 'not', node: inner }));
    },

    nav: (navProp, predicate) => {
      const navDef = entityDef.navigations[navProp];
      if (!navDef) {
        throw new Error(`Unknown navigation "${navProp}" on entity type "${entityTypeName}"`);
      }
      if (navDef.collection) {
        throw new Error(
          `Navigation "${navProp}" on entity type "${entityTypeName}" is a collection; use any() or all() instead of nav()`,
        );
      }
      const childBuilder = createFilterBuilderInternal<TModel, never>(
        navDef.target,
        index,
        [...basePath, navProp],
      );
      return predicate(childBuilder as never);
    },

    any: (navProp, predicate) => makeLambda('any', navProp, predicate as never),
    all: (navProp, predicate) => makeLambda('all', navProp, predicate as never),
  };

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
  return createFilterBuilderInternal<TModel, TEntityName>(entityTypeName, index, []);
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
  if (path.length === 0) {
    throw new Error('Filter clause/lambda path cannot be empty');
  }
  return enclosingLambdaVar ? `${enclosingLambdaVar}/${path.join('/')}` : path.join('/');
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
      const formattedItems = node.value.map((item) => formatUrlLiteral(item, itemRef, index));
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
      const parts: Array<{ readonly text: string; readonly isLogical: boolean; readonly op?: 'and' | 'or' }> = [];
      for (const child of node.nodes) {
        const text = serializeNode(child, index, ctx, enclosingLambdaVar);
        if (!text) {
          continue;
        }
        parts.push({
          text,
          isLogical: child.kind === 'logical',
          ...(child.kind === 'logical' ? { op: child.op } : {}),
        });
      }
      if (parts.length === 0) {
        return '';
      }
      if (parts.length === 1) {
        return parts[0]!.text;
      }
      return parts
        .map((part) => (part.isLogical && part.op !== node.op ? `(${part.text})` : part.text))
        .join(` ${node.op} `);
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
