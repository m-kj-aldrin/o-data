import { getSchemaIndex, type SchemaIndex } from '../schema/index-cache.js';
import type {
  EntityTypeFromEntitySet,
  OperationModel,
  RuntimeOperationDef,
  ServiceModel,
  TypedSchema,
} from '../schema/types.js';
import { formatKeySegment } from './codec.js';
import type { ExecReturn, Executor, Operation } from './operation.js';
import {
  createNextPageBuilder,
  getDefaultNextPageBuilder,
} from './operation.js';
import {
  isBatchRef,
  resolveEntityRefToODataId,
  serializeActionBody,
  serializeEntityPayload,
  serializeFunctionCallSegment,
  type CreateInput,
  type EntityKeyInput,
  type EntityRefParam,
  type UpdateInput,
} from './payload.js';
import {
  buildOperationHeaders,
  normalizePath,
  serializeQueryString,
  type CollectionQueryObject,
  type MutationOperationOptions,
  type MutationQueryOptions,
  type QueryOperationOptions,
  type QueryResultItem,
  type SingleQueryObject,
  type CreateResult,
  type UpdateResult,
} from './query.js';
import {
  paginate,
  type CollectionResult,
  type ODataResult,
  type ResponseParseSpec,
} from './response.js';

// ============================================================================
// Resource Helper Types
// ============================================================================

export type KeyForEntity<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = EntityKeyInput<TModel, TEntityName>;

export type OperationCallOptions = MutationOperationOptions;

type IsAnyOrNever<T> = [T] extends [never]
  ? true
  : 0 extends 1 & T
    ? true
    : false;

type IsUnion<T, U = T> = T extends U ? ([U] extends [T] ? false : true) : never;

type MatchingEntityName<
  TModel extends ServiceModel,
  TReturn,
> = NonNullable<TReturn> extends infer R
  ? IsAnyOrNever<R> extends true
    ? never
    : R extends readonly unknown[]
      ? never
      : [R] extends [object]
        ? [keyof R] extends [never]
          ? never
          : {
              [K in keyof TModel['entities'] & string]: [R] extends [
                TModel['entities'][K]['properties'],
              ]
                ? [TModel['entities'][K]['properties']] extends [R]
                  ? K
                  : never
                : never;
            }[keyof TModel['entities'] & string]
        : never
  : never;

export type OperationResult<TModel extends ServiceModel, TReturn> = [TReturn] extends [void]
  ? ODataResult<void>
  : TReturn extends readonly (infer TItem)[]
    ? [MatchingEntityName<TModel, TItem>] extends [never]
      ? ODataResult<TReturn>
      : CollectionResult<TItem>
    : ODataResult<TReturn>;

type ZeroRequiredParamOpKeys<
  TOps extends Record<string, OperationModel<object, unknown>>,
> = {
  [K in keyof TOps & string]: {} extends TOps[K]['params'] ? K : never;
}[keyof TOps & string];

type ZeroArgOpReturn<TOp> = TOp extends OperationModel<infer P, infer R>
  ? {} extends P
    ? R
    : never
  : never;

type MatchOverloadReturn<TOp, TParams> = TOp extends OperationModel<infer P, infer R>
  ? [keyof P] extends [never]
    ? [keyof TParams] extends [never]
      ? R
      : never
    : TParams extends P
      ? R
      : never
  : never;

type ResolveOpReturn<
  TOp extends OperationModel<object, unknown>,
  TParams = undefined,
> = IsUnion<TOp> extends true
  ? [TParams] extends [undefined]
    ? ZeroArgOpReturn<TOp>
    : MatchOverloadReturn<TOp, TParams>
  : TOp['returnType'];

type EntityActionsOf<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = TModel['entities'][TEntityName]['entityActions'];

type CollectionActionsOf<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = TModel['entities'][TEntityName]['collectionActions'];

type EntityFunctionsOf<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = TModel['entities'][TEntityName]['entityFunctions'];

type CollectionFunctionsOf<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = TModel['entities'][TEntityName]['collectionFunctions'];

type NavModelOf<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TNav extends keyof TModel['entities'][TEntityName]['navigations'] & string,
> = TModel['entities'][TEntityName]['navigations'][TNav];

type NavTargetEntity<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TNav extends keyof TModel['entities'][TEntityName]['navigations'] & string,
> = NavModelOf<TModel, TEntityName, TNav>['target'] & keyof TModel['entities'] & string;

type CombinedMutationOptions<TQuery, TOptions> = [TOptions] extends [object]
  ? TQuery & TOptions
  : TQuery;

// ============================================================================
// Internal Runtime Helpers
// ============================================================================

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

const OPTION_KEYS = new Set(['headers', 'signal', 'prefer']);

function hasAnyOwnKey(record: Readonly<Record<string, unknown>>): boolean {
  for (const _ in record) {
    return true;
  }
  return false;
}

function disambiguateOperationArgs(
  opDef: RuntimeOperationDef,
  arg1?: unknown,
  arg2?: OperationCallOptions,
): {
  readonly params: Readonly<Record<string, unknown>> | undefined;
  readonly options: OperationCallOptions | undefined;
} {
  if (arg2 !== undefined) {
    return {
      params: isPlainObject(arg1) ? arg1 : undefined,
      options: arg2,
    };
  }
  if (arg1 === undefined || !isPlainObject(arg1)) {
    return { params: undefined, options: undefined };
  }

  const defKeys = opDef.parameters;
  if (!hasAnyOwnKey(defKeys)) {
    return { params: undefined, options: arg1 as OperationCallOptions };
  }

  let allOptionKeys = true;
  for (const k in arg1) {
    if (Object.prototype.hasOwnProperty.call(defKeys, k)) {
      return { params: arg1, options: undefined };
    }
    if (!OPTION_KEYS.has(k)) {
      allOptionKeys = false;
    }
  }

  if (allOptionKeys) {
    return { params: undefined, options: arg1 as OperationCallOptions };
  }

  return { params: arg1, options: undefined };
}

function disambiguateOperationOverloadArgs(
  overloads: readonly RuntimeOperationDef[],
  arg1?: unknown,
  arg2?: OperationCallOptions,
): {
  readonly params: Readonly<Record<string, unknown>> | undefined;
  readonly options: OperationCallOptions | undefined;
} {
  if (arg2 !== undefined) {
    return {
      params: isPlainObject(arg1) ? arg1 : undefined,
      options: arg2,
    };
  }
  if (arg1 === undefined || !isPlainObject(arg1)) {
    return { params: undefined, options: undefined };
  }

  const argKeys = Object.keys(arg1);
  const matchesAnyParam = overloads.some((op) =>
    argKeys.some((k) => Object.prototype.hasOwnProperty.call(op.parameters, k)),
  );
  if (matchesAnyParam) {
    return { params: arg1, options: undefined };
  }

  if (argKeys.every((k) => OPTION_KEYS.has(k))) {
    return { params: undefined, options: arg1 as OperationCallOptions };
  }

  return { params: arg1, options: undefined };
}

function buildOperationResponseMeta(
  opDef: RuntimeOperationDef,
  index: SchemaIndex,
): {
  readonly responseSpec: ResponseParseSpec;
  readonly entityTypeName?: string;
} {
  const ret = opDef.returnType;
  if (!ret) {
    return { responseSpec: 'void' };
  }

  if (ret.collection) {
    if (ret.kind === 'entity') {
      return { responseSpec: 'collection' };
    }
    return { responseSpec: 'operation-value' };
  }

  if (ret.kind === 'entity') {
    const entityTypeName = index.getEntityType(ret.target)?.name ?? ret.target;
    return { responseSpec: 'operation-entity', entityTypeName };
  }

  if (ret.kind === 'complex') {
    return { responseSpec: 'operation-entity' };
  }

  return { responseSpec: 'operation-value' };
}

function executeActionOp<
  TMode extends 'direct' | 'batch',
  TResult,
  TEntityName extends string,
>(
  executor: Executor<TMode>,
  index: SchemaIndex,
  opDef: RuntimeOperationDef,
  path: string,
  params: Readonly<Record<string, unknown>> | undefined,
  options: OperationCallOptions | undefined,
): ExecReturn<TMode, TResult, TEntityName> {
  const { body, hasBatchRefs } = serializeActionBody(
    params,
    opDef,
    executor.context.baseUrl,
    index,
  );
  const headers = buildOperationHeaders(options);
  const { responseSpec, entityTypeName } = buildOperationResponseMeta(opDef, index);
  const nextBuilder =
    responseSpec === 'collection'
      ? headers
        ? createNextPageBuilder(executor.context, headers)
        : getDefaultNextPageBuilder(executor.context)
      : undefined;

  const operation: Operation<unknown, TEntityName, TResult> = {
    method: 'POST',
    path,
    ...(headers ? { headers } : {}),
    body,
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    responseSpec,
    requiresChangeset: true,
    ...(entityTypeName !== undefined ? { entityTypeName: entityTypeName as TEntityName } : {}),
    ...(nextBuilder ? { nextBuilder } : {}),
    ...(hasBatchRefs ? { hasBatchRefs: true } : {}),
  };

  return executor.execute(operation);
}

function executeFunctionOp<
  TMode extends 'direct' | 'batch',
  TResult,
  TEntityName extends string,
>(
  executor: Executor<TMode>,
  index: SchemaIndex,
  opDef: RuntimeOperationDef,
  basePath: string,
  urlOpName: string,
  params: Readonly<Record<string, unknown>> | undefined,
  options: OperationCallOptions | undefined,
): ExecReturn<TMode, TResult, TEntityName> {
  const callSegment = serializeFunctionCallSegment(urlOpName, params, opDef, index);
  const path = basePath ? normalizePath(basePath, callSegment) : callSegment;
  const headers = buildOperationHeaders(options);
  const { responseSpec, entityTypeName } = buildOperationResponseMeta(opDef, index);
  const nextBuilder =
    responseSpec === 'collection'
      ? headers
        ? createNextPageBuilder(executor.context, headers)
        : getDefaultNextPageBuilder(executor.context)
      : undefined;

  const operation: Operation<unknown, TEntityName, TResult> = {
    method: 'GET',
    path,
    ...(headers ? { headers } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    responseSpec,
    requiresChangeset: false,
    ...(entityTypeName !== undefined ? { entityTypeName: entityTypeName as TEntityName } : {}),
    ...(nextBuilder ? { nextBuilder } : {}),
  };

  return executor.execute(operation);
}

type RuntimeMutationQuery = {
  readonly select?: readonly string[];
  readonly expand?: Readonly<Record<string, unknown>>;
};

function normalizeMutationArgs(
  queryOrOptions?: Record<string, unknown>,
  options?: MutationOperationOptions,
): {
  readonly query: RuntimeMutationQuery | undefined;
  readonly opOptions: MutationOperationOptions | undefined;
} {
  if (options !== undefined) {
    return {
      query: queryOrOptions as RuntimeMutationQuery | undefined,
      opOptions: options,
    };
  }
  if (!queryOrOptions) {
    return { query: undefined, opOptions: undefined };
  }

  const hasQuery =
    queryOrOptions['select'] !== undefined || queryOrOptions['expand'] !== undefined;

  return {
    query: hasQuery
      ? {
          ...(queryOrOptions['select'] !== undefined
            ? { select: queryOrOptions['select'] as readonly string[] }
            : {}),
          ...(queryOrOptions['expand'] !== undefined
            ? {
                expand: queryOrOptions['expand'] as Readonly<Record<string, unknown>>,
              }
            : {}),
        }
      : undefined,
    opOptions: queryOrOptions as MutationOperationOptions,
  };
}

function resolveMutationResponseSpec(
  query: RuntimeMutationQuery | undefined,
  opOptions: MutationOperationOptions | undefined,
  headers: Record<string, string> | undefined,
): ResponseParseSpec {
  let preferHeader: string | undefined;
  if (headers) {
    preferHeader = headers['Prefer'] ?? headers['prefer'];
    if (preferHeader === undefined) {
      for (const k in headers) {
        if (k.toLowerCase() === 'prefer') {
          preferHeader = headers[k];
          break;
        }
      }
    }
  }
  const hasReturnMinimal =
    opOptions?.prefer?.return_representation === false ||
    (preferHeader !== undefined && /\breturn=minimal\b/i.test(preferHeader));
  if (hasReturnMinimal) {
    return { kind: 'void', expectEmpty: true };
  }

  const hasQueryProjection =
    (query?.select !== undefined && query.select.length > 0) ||
    (query?.expand !== undefined && hasAnyOwnKey(query.expand));
  const hasReturnRep =
    opOptions?.prefer?.return_representation === true ||
    (preferHeader !== undefined && /\breturn=representation\b/i.test(preferHeader));

  return hasReturnRep || hasQueryProjection
    ? 'single'
    : { kind: 'void', expectEmpty: true };
}

// ============================================================================
// Ref Resources (Decision 5)
// ============================================================================

export class CollectionRefResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch' = 'direct',
> {
  private readonly navPath: string;
  private readonly entityTypeName: TEntityName;
  private readonly containerName: string | undefined;
  private readonly index: SchemaIndex;
  private readonly executor: Executor<TMode>;

  public constructor(
    navPath: string,
    entityTypeName: TEntityName,
    containerName: string | undefined,
    index: SchemaIndex,
    executor: Executor<TMode>,
  ) {
    this.navPath = navPath;
    this.entityTypeName = entityTypeName;
    this.containerName = containerName;
    this.index = index;
    this.executor = executor;
  }

  public add(
    refOrId: EntityRefParam<TModel, TEntityName>,
    options?: MutationOperationOptions,
  ): ExecReturn<TMode, ODataResult<void>, never> {
    const odataId = resolveEntityRefToODataId(
      refOrId,
      this.entityTypeName,
      this.containerName,
      this.executor.context.baseUrl,
      this.index,
    );
    const headers = buildOperationHeaders(options);

    const operation: Operation<void, never, ODataResult<void>> = {
      method: 'POST',
      path: normalizePath(this.navPath, '$ref'),
      ...(headers ? { headers } : {}),
      body: { '@odata.id': odataId },
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      responseSpec: { kind: 'void', expectEmpty: true },
      requiresChangeset: true,
      ...(isBatchRef(odataId) ? { hasBatchRefs: true } : {}),
    };

    return this.executor.execute(operation);
  }

  public remove(
    key: KeyForEntity<TModel, TEntityName>,
    options?: MutationOperationOptions,
  ): ExecReturn<TMode, ODataResult<void>, never> {
    const keySegment = formatKeySegment(this.entityTypeName, key, this.index);
    const headers = buildOperationHeaders(options);

    const operation: Operation<void, never, ODataResult<void>> = {
      method: 'DELETE',
      path: normalizePath(`${this.navPath}${keySegment}`, '$ref'),
      ...(headers ? { headers } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      responseSpec: { kind: 'void', expectEmpty: true },
      requiresChangeset: true,
    };

    return this.executor.execute(operation);
  }
}

export class SingleRefResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch' = 'direct',
> {
  private readonly navPath: string;
  private readonly entityTypeName: TEntityName;
  private readonly containerName: string | undefined;
  private readonly index: SchemaIndex;
  private readonly executor: Executor<TMode>;

  public constructor(
    navPath: string,
    entityTypeName: TEntityName,
    containerName: string | undefined,
    index: SchemaIndex,
    executor: Executor<TMode>,
  ) {
    this.navPath = navPath;
    this.entityTypeName = entityTypeName;
    this.containerName = containerName;
    this.index = index;
    this.executor = executor;
  }

  public set(
    refOrId: EntityRefParam<TModel, TEntityName>,
    options?: MutationOperationOptions,
  ): ExecReturn<TMode, ODataResult<void>, never> {
    const odataId = resolveEntityRefToODataId(
      refOrId,
      this.entityTypeName,
      this.containerName,
      this.executor.context.baseUrl,
      this.index,
    );
    const headers = buildOperationHeaders(options);

    const operation: Operation<void, never, ODataResult<void>> = {
      method: 'PUT',
      path: normalizePath(this.navPath, '$ref'),
      ...(headers ? { headers } : {}),
      body: { '@odata.id': odataId },
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      responseSpec: { kind: 'void', expectEmpty: true },
      requiresChangeset: true,
      ...(isBatchRef(odataId) ? { hasBatchRefs: true } : {}),
    };

    return this.executor.execute(operation);
  }

  public delete(
    options?: MutationOperationOptions,
  ): ExecReturn<TMode, ODataResult<void>, never> {
    const headers = buildOperationHeaders(options);

    const operation: Operation<void, never, ODataResult<void>> = {
      method: 'DELETE',
      path: normalizePath(this.navPath, '$ref'),
      ...(headers ? { headers } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      responseSpec: { kind: 'void', expectEmpty: true },
      requiresChangeset: true,
    };

    return this.executor.execute(operation);
  }
}

export type RefResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch' = 'direct',
  TIsCollection extends boolean = boolean,
> = TIsCollection extends true
  ? CollectionRefResource<TModel, TEntityName, TMode>
  : SingleRefResource<TModel, TEntityName, TMode>;

// ============================================================================
// Shared Collection & Single Resource Implementations
// ============================================================================

abstract class BaseCollectionResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch',
> {
  protected readonly entityTypeName: TEntityName;
  protected readonly path: string;
  protected readonly containerName: string | undefined;
  protected readonly index: SchemaIndex;
  protected readonly executor: Executor<TMode>;

  public constructor(
    entityTypeName: TEntityName,
    path: string,
    containerName: string | undefined,
    index: SchemaIndex,
    executor: Executor<TMode>,
  ) {
    this.entityTypeName = entityTypeName;
    this.path = path;
    this.containerName = containerName;
    this.index = index;
    this.executor = executor;
  }

  public query(
    query?: undefined,
    options?: QueryOperationOptions,
  ): ExecReturn<
    TMode,
    CollectionResult<QueryResultItem<TModel, TEntityName, {}>>,
    never
  >;
  public query<const TQuery extends CollectionQueryObject<TModel, TEntityName>>(
    query: TQuery,
    options?: QueryOperationOptions,
  ): ExecReturn<
    TMode,
    CollectionResult<QueryResultItem<TModel, TEntityName, TQuery>>,
    never
  >;
  public query(
    query?: CollectionQueryObject<TModel, TEntityName>,
    options?: QueryOperationOptions,
  ): ExecReturn<
    TMode,
    CollectionResult<QueryResultItem<TModel, TEntityName, {}>>,
    never
  >;
  public query<TQuery extends CollectionQueryObject<TModel, TEntityName> = {}>(
    query?: TQuery,
    options?: QueryOperationOptions,
  ): ExecReturn<
    TMode,
    CollectionResult<QueryResultItem<TModel, TEntityName, TQuery>>,
    never
  > {
    const qs = serializeQueryString(this.entityTypeName, query as never, this.index);
    const fullPath = qs ? normalizePath(this.path, `?${qs}`) : this.path;
    const headers = buildOperationHeaders(options);
    const nextBuilder = headers
      ? createNextPageBuilder(this.executor.context, headers)
      : getDefaultNextPageBuilder(this.executor.context);

    const operation: Operation<
      QueryResultItem<TModel, TEntityName, TQuery>[],
      never,
      CollectionResult<QueryResultItem<TModel, TEntityName, TQuery>>
    > = {
      method: 'GET',
      path: fullPath,
      ...(headers ? { headers } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      responseSpec: 'collection',
      requiresChangeset: false,
      nextBuilder,
    };

    return this.executor.execute(operation);
  }

  public paginate(
    this: TMode extends 'direct' ? this : never,
    query?: undefined,
    options?: QueryOperationOptions,
  ): AsyncIterable<CollectionResult<QueryResultItem<TModel, TEntityName, {}>>>;
  public paginate<const TQuery extends CollectionQueryObject<TModel, TEntityName>>(
    this: TMode extends 'direct' ? this : never,
    query: TQuery,
    options?: QueryOperationOptions,
  ): AsyncIterable<CollectionResult<QueryResultItem<TModel, TEntityName, TQuery>>>;
  public paginate(
    this: TMode extends 'direct' ? this : never,
    query?: CollectionQueryObject<TModel, TEntityName>,
    options?: QueryOperationOptions,
  ): AsyncIterable<CollectionResult<QueryResultItem<TModel, TEntityName, {}>>>;
  public paginate<TQuery extends CollectionQueryObject<TModel, TEntityName> = {}>(
    this: TMode extends 'direct' ? this : never,
    query?: TQuery,
    options?: QueryOperationOptions,
  ): AsyncIterable<CollectionResult<QueryResultItem<TModel, TEntityName, TQuery>>> {
    if (this.executor.mode !== 'direct') {
      throw new Error('paginate() is only supported on direct queries, not inside $batch');
    }
    return paginate(() =>
      (query !== undefined ? this.query(query, options) : this.query(undefined, options)) as Promise<
        CollectionResult<QueryResultItem<TModel, TEntityName, TQuery>>
      >,
    );
  }

  public create(
    data: CreateInput<TModel, TEntityName>,
  ): ExecReturn<TMode, ODataResult<undefined>, TEntityName>;
  public create<const TOptions extends MutationQueryOptions<TModel, TEntityName>>(
    data: CreateInput<TModel, TEntityName>,
    options: TOptions,
  ): ExecReturn<
    TMode,
    ODataResult<CreateResult<TModel, TEntityName, TOptions>>,
    TEntityName
  >;
  public create<
    const TQuery extends SingleQueryObject<TModel, TEntityName>,
    const TOptions extends MutationOperationOptions | undefined = undefined,
  >(
    data: CreateInput<TModel, TEntityName>,
    query: TQuery,
    options?: TOptions,
  ): ExecReturn<
    TMode,
    ODataResult<CreateResult<TModel, TEntityName, CombinedMutationOptions<TQuery, TOptions>>>,
    TEntityName
  >;
  public create(
    data: CreateInput<TModel, TEntityName>,
    queryOrOptions?: Record<string, unknown>,
    options?: MutationOperationOptions,
  ): ExecReturn<TMode, ODataResult<any>, TEntityName> {
    const { query, opOptions } = normalizeMutationArgs(queryOrOptions, options);
    const qs = serializeQueryString(this.entityTypeName, query as never, this.index);
    const fullPath = qs ? normalizePath(this.path, `?${qs}`) : this.path;
    const headers = buildOperationHeaders(opOptions);
    const responseSpec = resolveMutationResponseSpec(query, opOptions, headers);

    const serialized = serializeEntityPayload({
      mode: 'create',
      entityTypeName: this.entityTypeName,
      ...(this.containerName !== undefined ? { containerName: this.containerName } : {}),
      data: data as Readonly<Record<string, unknown>>,
      index: this.index,
      dialect: this.executor.context.dialect,
    });

    const operation: Operation<any, TEntityName, ODataResult<any>> = {
      method: 'POST',
      path: fullPath,
      ...(headers ? { headers } : {}),
      body: serialized.body,
      ...(opOptions?.signal !== undefined ? { signal: opOptions.signal } : {}),
      responseSpec,
      requiresChangeset: true,
      entityTypeName: this.entityTypeName,
      ...(serialized.hasBatchRefs ? { hasBatchRefs: true } : {}),
    };

    return this.executor.execute(operation);
  }

  public key(
    key: KeyForEntity<TModel, TEntityName>,
  ): EntityResource<TModel, TEntityName, TMode> {
    const keySegment = formatKeySegment(this.entityTypeName, key, this.index);
    return new EntityResource<TModel, TEntityName, TMode>(
      this.entityTypeName,
      `${this.path}${keySegment}`,
      this.containerName,
      this.index,
      this.executor,
    );
  }

  public action<
    TName extends ZeroRequiredParamOpKeys<CollectionActionsOf<TModel, TEntityName>>,
  >(
    name: TName,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<
      TModel,
      ResolveOpReturn<CollectionActionsOf<TModel, TEntityName>[TName]>
    >,
    MatchingEntityName<
      TModel,
      ResolveOpReturn<CollectionActionsOf<TModel, TEntityName>[TName]>
    >
  >;
  public action<
    TName extends keyof CollectionActionsOf<TModel, TEntityName> & string,
    const TParams extends CollectionActionsOf<TModel, TEntityName>[TName]['params'],
  >(
    name: TName,
    params: TParams,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<
      TModel,
      ResolveOpReturn<CollectionActionsOf<TModel, TEntityName>[TName], TParams>
    >,
    MatchingEntityName<
      TModel,
      ResolveOpReturn<CollectionActionsOf<TModel, TEntityName>[TName], TParams>
    >
  >;
  public action(
    name: string,
    paramsOrOptions?: unknown,
    options?: OperationCallOptions,
  ): ExecReturn<TMode, any, any> {
    const opDef = this.index.resolveBoundAction(this.entityTypeName, name, true);
    if (!opDef) {
      throw new Error(
        `Unknown collection-bound action "${name}" on entity type "${this.entityTypeName}"`,
      );
    }
    const { params, options: callOptions } = disambiguateOperationArgs(
      opDef,
      paramsOrOptions,
      options,
    );
    const qualifiedName = this.index.getOperationQualifiedName(opDef);
    const fullPath = normalizePath(this.path, qualifiedName);

    return executeActionOp(this.executor, this.index, opDef, fullPath, params, callOptions);
  }

  public function<
    TName extends ZeroRequiredParamOpKeys<CollectionFunctionsOf<TModel, TEntityName>>,
  >(
    name: TName,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<
      TModel,
      ResolveOpReturn<CollectionFunctionsOf<TModel, TEntityName>[TName]>
    >,
    MatchingEntityName<
      TModel,
      ResolveOpReturn<CollectionFunctionsOf<TModel, TEntityName>[TName]>
    >
  >;
  public function<
    TName extends keyof CollectionFunctionsOf<TModel, TEntityName> & string,
    const TParams extends CollectionFunctionsOf<TModel, TEntityName>[TName]['params'],
  >(
    name: TName,
    params: TParams,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<
      TModel,
      ResolveOpReturn<CollectionFunctionsOf<TModel, TEntityName>[TName], TParams>
    >,
    MatchingEntityName<
      TModel,
      ResolveOpReturn<CollectionFunctionsOf<TModel, TEntityName>[TName], TParams>
    >
  >;
  public function(
    name: string,
    paramsOrOptions?: unknown,
    options?: OperationCallOptions,
  ): ExecReturn<TMode, any, any> {
    const overloads = this.index.resolveBoundFunctionOverloads(
      this.entityTypeName,
      name,
      true,
    );
    if (overloads.length === 0) {
      throw new Error(
        `Unknown collection-bound function "${name}" on entity type "${this.entityTypeName}"`,
      );
    }
    const { params, options: callOptions } = disambiguateOperationOverloadArgs(
      overloads,
      paramsOrOptions,
      options,
    );
    const paramNames = params ? Object.keys(params) : [];
    const opDef = this.index.pickOverload(overloads, paramNames);
    if (!opDef) {
      throw new Error(
        `Unknown collection-bound function "${name}" on entity type "${this.entityTypeName}"`,
      );
    }
    const qualifiedName = this.index.getOperationQualifiedName(opDef);

    return executeFunctionOp(
      this.executor,
      this.index,
      opDef,
      this.path,
      qualifiedName,
      params,
      callOptions,
    );
  }
}

abstract class BaseSingleResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch',
> {
  protected readonly entityTypeName: TEntityName;
  protected readonly path: string;
  protected readonly containerName: string | undefined;
  protected readonly index: SchemaIndex;
  protected readonly executor: Executor<TMode>;

  public constructor(
    entityTypeName: TEntityName,
    path: string,
    containerName: string | undefined,
    index: SchemaIndex,
    executor: Executor<TMode>,
  ) {
    this.entityTypeName = entityTypeName;
    this.path = path;
    this.containerName = containerName;
    this.index = index;
    this.executor = executor;
  }

  public query(
    query?: undefined,
    options?: QueryOperationOptions,
  ): ExecReturn<
    TMode,
    ODataResult<QueryResultItem<TModel, TEntityName, {}>>,
    never
  >;
  public query<const TQuery extends SingleQueryObject<TModel, TEntityName>>(
    query: TQuery,
    options?: QueryOperationOptions,
  ): ExecReturn<
    TMode,
    ODataResult<QueryResultItem<TModel, TEntityName, TQuery>>,
    never
  >;
  public query(
    query?: SingleQueryObject<TModel, TEntityName>,
    options?: QueryOperationOptions,
  ): ExecReturn<
    TMode,
    ODataResult<QueryResultItem<TModel, TEntityName, {}>>,
    never
  >;
  public query<TQuery extends SingleQueryObject<TModel, TEntityName> = {}>(
    query?: TQuery,
    options?: QueryOperationOptions,
  ): ExecReturn<
    TMode,
    ODataResult<QueryResultItem<TModel, TEntityName, TQuery>>,
    never
  > {
    const qs = serializeQueryString(this.entityTypeName, query as never, this.index);
    const fullPath = qs ? normalizePath(this.path, `?${qs}`) : this.path;
    const headers = buildOperationHeaders(options);

    const operation: Operation<
      QueryResultItem<TModel, TEntityName, TQuery>,
      never,
      ODataResult<QueryResultItem<TModel, TEntityName, TQuery>>
    > = {
      method: 'GET',
      path: fullPath,
      ...(headers ? { headers } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      responseSpec: 'single',
      requiresChangeset: false,
    };

    return this.executor.execute(operation);
  }

  public update(
    data: UpdateInput<TModel, TEntityName>,
  ): ExecReturn<TMode, ODataResult<undefined>, never>;
  public update<const TOptions extends MutationQueryOptions<TModel, TEntityName>>(
    data: UpdateInput<TModel, TEntityName>,
    options: TOptions,
  ): ExecReturn<TMode, ODataResult<UpdateResult<TModel, TEntityName, TOptions>>, never>;
  public update<
    const TQuery extends SingleQueryObject<TModel, TEntityName>,
    const TOptions extends MutationOperationOptions | undefined = undefined,
  >(
    data: UpdateInput<TModel, TEntityName>,
    query: TQuery,
    options?: TOptions,
  ): ExecReturn<
    TMode,
    ODataResult<UpdateResult<TModel, TEntityName, CombinedMutationOptions<TQuery, TOptions>>>,
    never
  >;
  public update(
    data: UpdateInput<TModel, TEntityName>,
    queryOrOptions?: Record<string, unknown>,
    options?: MutationOperationOptions,
  ): ExecReturn<TMode, ODataResult<any>, never> {
    const { query, opOptions } = normalizeMutationArgs(queryOrOptions, options);
    const qs = serializeQueryString(this.entityTypeName, query as never, this.index);
    const fullPath = qs ? normalizePath(this.path, `?${qs}`) : this.path;
    const headers = buildOperationHeaders(opOptions);
    const responseSpec = resolveMutationResponseSpec(query, opOptions, headers);

    const serialized = serializeEntityPayload({
      mode: 'update',
      entityTypeName: this.entityTypeName,
      ...(this.containerName !== undefined ? { containerName: this.containerName } : {}),
      data: data as Readonly<Record<string, unknown>>,
      index: this.index,
      dialect: this.executor.context.dialect,
    });

    if (!serialized.hasBodyFields && serialized.nullNavDeletes.length > 0) {
      const [firstNav, ...restNavs] = serialized.nullNavDeletes;
      const followUps: Operation<void>[] = restNavs.map((navName) => ({
        method: 'DELETE',
        path: normalizePath(this.path, navName, '$ref'),
        responseSpec: { kind: 'void', expectEmpty: true },
        requiresChangeset: true,
      }));

      const deleteOp: Operation<any, never, ODataResult<any>> = {
        method: 'DELETE',
        path: normalizePath(this.path, firstNav!, '$ref'),
        ...(headers ? { headers } : {}),
        ...(opOptions?.signal !== undefined ? { signal: opOptions.signal } : {}),
        responseSpec: { kind: 'void', expectEmpty: true },
        requiresChangeset: true,
        ...(followUps.length > 0 ? { followUpOperations: followUps } : {}),
      };

      return this.executor.execute(deleteOp);
    }

    const followUps: Operation<void>[] = serialized.nullNavDeletes.map((navName) => ({
      method: 'DELETE',
      path: normalizePath(this.path, navName, '$ref'),
      responseSpec: { kind: 'void', expectEmpty: true },
      requiresChangeset: true,
    }));

    const operation: Operation<any, never, ODataResult<any>> = {
      method: 'PATCH',
      path: fullPath,
      ...(headers ? { headers } : {}),
      body: serialized.body,
      ...(opOptions?.signal !== undefined ? { signal: opOptions.signal } : {}),
      responseSpec,
      requiresChangeset: true,
      ...(serialized.hasBatchRefs ? { hasBatchRefs: true } : {}),
      ...(followUps.length > 0 ? { followUpOperations: followUps } : {}),
    };

    return this.executor.execute(operation);
  }

  public navigate<
    TNav extends keyof TModel['entities'][TEntityName]['navigations'] & string,
  >(
    nav: TNav,
  ): NavModelOf<TModel, TEntityName, TNav>['collection'] extends true
    ? NavigationCollectionResource<TModel, NavTargetEntity<TModel, TEntityName, TNav>, TMode>
    : NavigationSingleResource<TModel, NavTargetEntity<TModel, TEntityName, TNav>, TMode> {
    const entityDef = this.index.getEntityType(this.entityTypeName);
    const navDef = entityDef?.navigations[nav];
    if (!navDef) {
      throw new Error(
        `Unknown navigation "${nav}" on entity type "${this.entityTypeName}"`,
      );
    }

    const targetType = (this.index.getEntityType(navDef.target)?.name ??
      navDef.target) as NavTargetEntity<TModel, TEntityName, TNav>;
    const targetContainer = this.index.resolveNavigationTargetEntitySet(
      this.containerName ?? '',
      nav,
      targetType,
    );
    const navPath = normalizePath(this.path, nav);

    if (navDef.collection) {
      return new NavigationCollectionResource<
        TModel,
        NavTargetEntity<TModel, TEntityName, TNav>,
        TMode
      >(targetType, navPath, targetContainer, this.index, this.executor) as never;
    }

    return new NavigationSingleResource<
      TModel,
      NavTargetEntity<TModel, TEntityName, TNav>,
      TMode
    >(targetType, navPath, targetContainer, this.index, this.executor) as never;
  }

  public action<
    TName extends ZeroRequiredParamOpKeys<EntityActionsOf<TModel, TEntityName>>,
  >(
    name: TName,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<
      TModel,
      ResolveOpReturn<EntityActionsOf<TModel, TEntityName>[TName]>
    >,
    MatchingEntityName<
      TModel,
      ResolveOpReturn<EntityActionsOf<TModel, TEntityName>[TName]>
    >
  >;
  public action<
    TName extends keyof EntityActionsOf<TModel, TEntityName> & string,
    const TParams extends EntityActionsOf<TModel, TEntityName>[TName]['params'],
  >(
    name: TName,
    params: TParams,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<
      TModel,
      ResolveOpReturn<EntityActionsOf<TModel, TEntityName>[TName], TParams>
    >,
    MatchingEntityName<
      TModel,
      ResolveOpReturn<EntityActionsOf<TModel, TEntityName>[TName], TParams>
    >
  >;
  public action(
    name: string,
    paramsOrOptions?: unknown,
    options?: OperationCallOptions,
  ): ExecReturn<TMode, any, any> {
    const opDef = this.index.resolveBoundAction(this.entityTypeName, name, false);
    if (!opDef) {
      throw new Error(
        `Unknown entity-bound action "${name}" on entity type "${this.entityTypeName}"`,
      );
    }
    const { params, options: callOptions } = disambiguateOperationArgs(
      opDef,
      paramsOrOptions,
      options,
    );
    const qualifiedName = this.index.getOperationQualifiedName(opDef);
    const fullPath = normalizePath(this.path, qualifiedName);

    return executeActionOp(this.executor, this.index, opDef, fullPath, params, callOptions);
  }

  public function<
    TName extends ZeroRequiredParamOpKeys<EntityFunctionsOf<TModel, TEntityName>>,
  >(
    name: TName,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<
      TModel,
      ResolveOpReturn<EntityFunctionsOf<TModel, TEntityName>[TName]>
    >,
    MatchingEntityName<
      TModel,
      ResolveOpReturn<EntityFunctionsOf<TModel, TEntityName>[TName]>
    >
  >;
  public function<
    TName extends keyof EntityFunctionsOf<TModel, TEntityName> & string,
    const TParams extends EntityFunctionsOf<TModel, TEntityName>[TName]['params'],
  >(
    name: TName,
    params: TParams,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<
      TModel,
      ResolveOpReturn<EntityFunctionsOf<TModel, TEntityName>[TName], TParams>
    >,
    MatchingEntityName<
      TModel,
      ResolveOpReturn<EntityFunctionsOf<TModel, TEntityName>[TName], TParams>
    >
  >;
  public function(
    name: string,
    paramsOrOptions?: unknown,
    options?: OperationCallOptions,
  ): ExecReturn<TMode, any, any> {
    const overloads = this.index.resolveBoundFunctionOverloads(
      this.entityTypeName,
      name,
      false,
    );
    if (overloads.length === 0) {
      throw new Error(
        `Unknown entity-bound function "${name}" on entity type "${this.entityTypeName}"`,
      );
    }
    const { params, options: callOptions } = disambiguateOperationOverloadArgs(
      overloads,
      paramsOrOptions,
      options,
    );
    const paramNames = params ? Object.keys(params) : [];
    const opDef = this.index.pickOverload(overloads, paramNames);
    if (!opDef) {
      throw new Error(
        `Unknown entity-bound function "${name}" on entity type "${this.entityTypeName}"`,
      );
    }
    const qualifiedName = this.index.getOperationQualifiedName(opDef);

    return executeFunctionOp(
      this.executor,
      this.index,
      opDef,
      this.path,
      qualifiedName,
      params,
      callOptions,
    );
  }
}

// ============================================================================
// Concrete Resource Classes
// ============================================================================

export class CollectionResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch' = 'direct',
> extends BaseCollectionResource<TModel, TEntityName, TMode> {}

export class NavigationCollectionResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch' = 'direct',
> extends BaseCollectionResource<TModel, TEntityName, TMode> {
  public readonly ref: CollectionRefResource<TModel, TEntityName, TMode>;

  public constructor(
    entityTypeName: TEntityName,
    path: string,
    containerName: string | undefined,
    index: SchemaIndex,
    executor: Executor<TMode>,
  ) {
    super(entityTypeName, path, containerName, index, executor);
    this.ref = new CollectionRefResource<TModel, TEntityName, TMode>(
      path,
      entityTypeName,
      containerName,
      index,
      executor,
    );
  }
}

export class EntityResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch' = 'direct',
> extends BaseSingleResource<TModel, TEntityName, TMode> {
  public delete(
    options?: MutationOperationOptions,
  ): ExecReturn<TMode, ODataResult<void>, never> {
    const headers = buildOperationHeaders(options);

    const operation: Operation<void, never, ODataResult<void>> = {
      method: 'DELETE',
      path: this.path,
      ...(headers ? { headers } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      responseSpec: { kind: 'void', expectEmpty: true },
      requiresChangeset: true,
    };

    return this.executor.execute(operation);
  }
}

export class SingletonResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch' = 'direct',
> extends BaseSingleResource<TModel, TEntityName, TMode> {}

export class NavigationSingleResource<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TMode extends 'direct' | 'batch' = 'direct',
> extends BaseSingleResource<TModel, TEntityName, TMode> {
  public readonly ref: SingleRefResource<TModel, TEntityName, TMode>;

  public constructor(
    entityTypeName: TEntityName,
    path: string,
    containerName: string | undefined,
    index: SchemaIndex,
    executor: Executor<TMode>,
  ) {
    super(entityTypeName, path, containerName, index, executor);
    this.ref = new SingleRefResource<TModel, TEntityName, TMode>(
      path,
      entityTypeName,
      containerName,
      index,
      executor,
    );
  }
}

// ============================================================================
// ResourceRoot & Factory (Shared by OdataClient and BatchBuilder)
// ============================================================================

export interface ResourceRoot<
  TModel extends ServiceModel,
  TMode extends 'direct' | 'batch' = 'direct',
> {
  entitysets<TSet extends keyof TModel['entitySets'] & string>(
    entitySet: TSet,
  ): CollectionResource<
    TModel,
    EntityTypeFromEntitySet<TModel, TSet> & keyof TModel['entities'] & string,
    TMode
  >;

  singletons<TSingleton extends keyof TModel['singletons'] & string>(
    singleton: TSingleton,
  ): SingletonResource<
    TModel,
    TModel['singletons'][TSingleton] & keyof TModel['entities'] & string,
    TMode
  >;

  action<TName extends ZeroRequiredParamOpKeys<TModel['unboundActions']>>(
    name: TName,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<TModel, ResolveOpReturn<TModel['unboundActions'][TName]>>,
    MatchingEntityName<TModel, ResolveOpReturn<TModel['unboundActions'][TName]>>
  >;
  action<
    TName extends keyof TModel['unboundActions'] & string,
    const TParams extends TModel['unboundActions'][TName]['params'],
  >(
    name: TName,
    params: TParams,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<TModel, ResolveOpReturn<TModel['unboundActions'][TName], TParams>>,
    MatchingEntityName<TModel, ResolveOpReturn<TModel['unboundActions'][TName], TParams>>
  >;

  function<TName extends ZeroRequiredParamOpKeys<TModel['unboundFunctions']>>(
    name: TName,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<TModel, ResolveOpReturn<TModel['unboundFunctions'][TName]>>,
    MatchingEntityName<TModel, ResolveOpReturn<TModel['unboundFunctions'][TName]>>
  >;
  function<
    TName extends keyof TModel['unboundFunctions'] & string,
    const TParams extends TModel['unboundFunctions'][TName]['params'],
  >(
    name: TName,
    params: TParams,
    options?: OperationCallOptions,
  ): ExecReturn<
    TMode,
    OperationResult<TModel, ResolveOpReturn<TModel['unboundFunctions'][TName], TParams>>,
    MatchingEntityName<TModel, ResolveOpReturn<TModel['unboundFunctions'][TName], TParams>>
  >;
}

/**
 * Creates a unified `ResourceRoot` backed by `executor` (`'direct'` or `'batch'`).
 * Shared identically by `OdataClient` and `BatchBuilder` with zero duplicated builder code.
 */
export function createResourceRoot<
  TModel extends ServiceModel,
  TMode extends 'direct' | 'batch',
>(schema: TypedSchema<TModel>, executor: Executor<TMode>): ResourceRoot<TModel, TMode> {
  const index = getSchemaIndex(schema.runtime);

  const entitysets = <TSet extends keyof TModel['entitySets'] & string>(
    entitySet: TSet,
  ): CollectionResource<
    TModel,
    EntityTypeFromEntitySet<TModel, TSet> & keyof TModel['entities'] & string,
    TMode
  > => {
    const setDef = index.getEntitySet(entitySet);
    if (!setDef) {
      throw new Error(`Unknown entity set "${entitySet}"`);
    }
    const entityTypeName = (index.getEntityType(setDef.entityType)?.name ??
      setDef.entityType) as EntityTypeFromEntitySet<TModel, TSet> &
      keyof TModel['entities'] &
      string;
    return new CollectionResource(entityTypeName, entitySet, entitySet, index, executor);
  };

  const singletons = <TSingleton extends keyof TModel['singletons'] & string>(
    singleton: TSingleton,
  ): SingletonResource<
    TModel,
    TModel['singletons'][TSingleton] & keyof TModel['entities'] & string,
    TMode
  > => {
    const singletonDef = index.getSingleton(singleton);
    if (!singletonDef) {
      throw new Error(`Unknown singleton "${singleton}"`);
    }
    const entityTypeName = (index.getEntityType(singletonDef.entityType)?.name ??
      singletonDef.entityType) as TModel['singletons'][TSingleton] &
      keyof TModel['entities'] &
      string;
    return new SingletonResource(entityTypeName, singleton, singleton, index, executor);
  };

  const action = (
    name: string,
    paramsOrOptions?: unknown,
    options?: OperationCallOptions,
  ): ExecReturn<TMode, any, any> => {
    const opDef = index.resolveUnboundAction(name);
    if (!opDef) {
      throw new Error(`Unknown unbound action "${name}"`);
    }
    const { params, options: callOptions } = disambiguateOperationArgs(
      opDef,
      paramsOrOptions,
      options,
    );
    return executeActionOp(executor, index, opDef, name, params, callOptions);
  };

  const fn = (
    name: string,
    paramsOrOptions?: unknown,
    options?: OperationCallOptions,
  ): ExecReturn<TMode, any, any> => {
    const overloads = index.resolveUnboundFunctionOverloads(name);
    if (overloads.length === 0) {
      throw new Error(`Unknown unbound function "${name}"`);
    }
    const { params, options: callOptions } = disambiguateOperationOverloadArgs(
      overloads,
      paramsOrOptions,
      options,
    );
    const paramNames = params ? Object.keys(params) : [];
    const opDef = index.pickOverload(overloads, paramNames);
    if (!opDef) {
      throw new Error(`Unknown unbound function "${name}"`);
    }
    return executeFunctionOp(executor, index, opDef, '', name, params, callOptions);
  };

  return {
    entitysets,
    singletons,
    action: action as ResourceRoot<TModel, TMode>['action'],
    function: fn as ResourceRoot<TModel, TMode>['function'],
  };
}
