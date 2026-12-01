import { getSchemaIndex, type SchemaIndex } from '../schema/index-cache.js';
import type { EntityTypeFromEntitySet, ServiceModel, TypedSchema } from '../schema/types.js';
import {
  buildBatchRequest as buildBatchRequestInternal,
  executeBatch,
  type BatchBuilder,
  type BatchOptions,
  type ResolveBatchOutput,
} from './batch.js';
import { resolveDialect, type DialectInput, type ResolvedDialectConfig } from './dialect.js';
import { DirectExecutor, registerImmutableContext, type OperationContext } from './operation.js';
import { normalizePath } from './query.js';
import {
  createResourceRoot,
  type CollectionResource,
  type ResourceRoot,
  type SingletonResource,
} from './resources.js';
import type { ODataResult } from './response.js';

// ============================================================================
// OdataClient Configuration & Implementation (Decisions 3, 4, 7)
// ============================================================================

export type OdataClientOptions = {
  readonly baseUrl: string;
  readonly transport?: (request: Request) => Promise<Response>;
  readonly headers?: Readonly<Record<string, string>>;
  readonly dialect?: DialectInput;
};

const defaultFetchTransport = (request: Request): Promise<Response> => globalThis.fetch(request);

/**
 * Strongly typed OData 4.0 / 4.01 client unifying entity sets, singletons, navigations,
 * `$ref`, bound/unbound actions & functions, and typed `$batch` execution.
 */
export class OdataClient<TModel extends ServiceModel> {
  public readonly schema: TypedSchema<TModel>;
  public readonly baseUrl: string;
  public readonly dialect: ResolvedDialectConfig;
  public readonly index: SchemaIndex;

  private readonly context: OperationContext;
  private readonly root: ResourceRoot<TModel, 'direct'>;

  public readonly action: ResourceRoot<TModel, 'direct'>['action'];
  public readonly function: ResourceRoot<TModel, 'direct'>['function'];

  public constructor(schema: TypedSchema<TModel>, options: OdataClientOptions) {
    if (!options || typeof options.baseUrl !== 'string' || options.baseUrl.trim().length === 0) {
      throw new Error('OdataClient requires a non-empty baseUrl');
    }

    const normalizedBaseUrl = normalizePath(options.baseUrl.trim());
    const resolvedDialect = resolveDialect(options.dialect);
    const index = getSchemaIndex(schema.runtime);
    const defaultHeaders: Record<string, string> = options.headers
      ? { ...options.headers }
      : {};
    const transport = options.transport ?? defaultFetchTransport;

    this.schema = schema;
    this.baseUrl = normalizedBaseUrl;
    this.dialect = resolvedDialect;
    this.index = index;

    this.context = {
      baseUrl: normalizedBaseUrl,
      dialect: resolvedDialect,
      index,
      defaultHeaders,
      transport,
    };
    registerImmutableContext(this.context);

    const executor = new DirectExecutor(this.context);
    this.root = createResourceRoot<TModel, 'direct'>(schema, executor);
    this.action = this.root.action;
    this.function = this.root.function;
  }

  public entitysets<TSet extends keyof TModel['entitySets'] & string>(
    entitySet: TSet,
  ): CollectionResource<
    TModel,
    EntityTypeFromEntitySet<TModel, TSet> & keyof TModel['entities'] & string,
    'direct'
  > {
    return this.root.entitysets(entitySet);
  }

  public singletons<TSingleton extends keyof TModel['singletons'] & string>(
    singleton: TSingleton,
  ): SingletonResource<
    TModel,
    TModel['singletons'][TSingleton] & keyof TModel['entities'] & string,
    'direct'
  > {
    return this.root.singletons(singleton);
  }

  public batch<TShape>(
    callback: (b: BatchBuilder<TModel>) => TShape,
    options?: BatchOptions,
  ): Promise<ODataResult<ResolveBatchOutput<TShape>>> {
    return executeBatch<TModel, TShape>(this.schema, this.context, callback, options);
  }

  public buildBatchRequest<TShape>(
    callback: (b: BatchBuilder<TModel>) => TShape,
    options?: BatchOptions,
  ): Request {
    return buildBatchRequestInternal<TModel, TShape>(this.schema, this.context, callback, options);
  }
}
