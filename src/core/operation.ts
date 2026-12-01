import type { SchemaIndex } from '../schema/index-cache.js';
import type { ResolvedDialectConfig } from './dialect.js';
import { buildPreferHeader, mergeRequestHeaders, normalizePath } from './query.js';
import {
  parseODataResponse,
  type CollectionResult,
  type NextPageBuilder,
  type ODataResult,
  type ResponseParseSpec,
} from './response.js';

// ============================================================================
// Unified Operation Descriptor, Batch Handle & Executor Contract
// ============================================================================

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export type OperationContext = {
  readonly baseUrl: string;
  readonly dialect: ResolvedDialectConfig;
  readonly index: SchemaIndex;
  readonly defaultHeaders: Record<string, string>;
  readonly transport: (request: Request) => Promise<Response>;
};

export type Operation<
  TData = unknown,
  TEntityName extends string = never,
  TResult = ODataResult<TData>,
> = {
  readonly method: HttpMethod;
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  readonly responseSpec: ResponseParseSpec;
  readonly requiresChangeset: boolean;
  readonly entityTypeName?: TEntityName;
  readonly nextBuilder?: NextPageBuilder;
  readonly hasBatchRefs?: boolean;
  readonly followUpOperations?: readonly Operation<void>[];
  readonly _resultType?: TResult;
};

export type BatchOperation<
  TData = unknown,
  TEntityName extends string = string,
  TResult = ODataResult<TData>,
> = {
  readonly __batchOperation: true;
  readonly id: string;
  readonly entityTypeName?: TEntityName;
  readonly operation: Operation<TData, TEntityName, TResult>;
  readonly _resultType?: TResult;
};

export type ExtractResultData<TResult> = TResult extends ODataResult<unknown>
  ? Extract<TResult, { readonly ok: true }>['data']
  : unknown;

export type ExecReturn<
  TMode extends 'direct' | 'batch',
  TResult,
  TEntityName extends string = never,
> = TMode extends 'direct'
  ? Promise<TResult>
  : BatchOperation<ExtractResultData<TResult>, TEntityName, TResult>;

export interface Executor<TMode extends 'direct' | 'batch' = 'direct' | 'batch'> {
  readonly mode: TMode;
  readonly context: OperationContext;
  execute<
    TData,
    TEntityName extends string = never,
    TResult = ODataResult<TData>,
  >(
    operation: Operation<TData, TEntityName, TResult>,
  ): ExecReturn<TMode, TResult, TEntityName>;
}

// ============================================================================
// Immutable Context Fast Cache & URL Helpers
// ============================================================================

interface ContextFastCache {
  readonly baseGetHeaders: Record<string, string>;
  readonly baseJsonHeaders: Record<string, string>;
  readonly defaultNextBuilder: NextPageBuilder;
}

const immutableContextCache = new WeakMap<OperationContext, ContextFastCache>();

function getOrCreateContextCache(context: OperationContext): ContextFastCache {
  const baseGetHeaders = mergeRequestHeaders(
    { Accept: 'application/json' },
    context.dialect.defaultHeaders,
    context.defaultHeaders,
  );
  const baseJsonHeaders = mergeRequestHeaders(baseGetHeaders, {
    'Content-Type': 'application/json',
  });
  const cache: ContextFastCache = {
    baseGetHeaders,
    baseJsonHeaders,
    defaultNextBuilder: createNextPageBuilder(context),
  };
  immutableContextCache.set(context, cache);
  return cache;
}

/** @internal Marks an `OdataClient`-owned immutable `OperationContext` so per-request headers and nextBuilder are cached. */
export function registerImmutableContext(context: OperationContext): void {
  if (!immutableContextCache.has(context)) {
    getOrCreateContextCache(context);
  }
}

/** @internal Returns a cached default `NextPageBuilder` for registered immutable contexts, or creates one. */
export function getDefaultNextPageBuilder(context: OperationContext): NextPageBuilder {
  const cached = immutableContextCache.get(context);
  return cached ? cached.defaultNextBuilder : createNextPageBuilder(context);
}

/** @internal Fast case-insensitive prefix check for `http://` or `https://`. */
export function isHttpUrl(value: string): boolean {
  const len = value.length;
  if (len < 7) {
    return false;
  }
  const c0 = value.charCodeAt(0);
  if (c0 !== 104 && c0 !== 72 /* h / H */) {
    return false;
  }
  const c1 = value.charCodeAt(1);
  if (c1 !== 116 && c1 !== 84 /* t / T */) {
    return false;
  }
  const c2 = value.charCodeAt(2);
  if (c2 !== 116 && c2 !== 84 /* t / T */) {
    return false;
  }
  const c3 = value.charCodeAt(3);
  if (c3 !== 112 && c3 !== 80 /* p / P */) {
    return false;
  }
  const c4 = value.charCodeAt(4);
  if (c4 === 58 /* : */) {
    return value.charCodeAt(5) === 47 && value.charCodeAt(6) === 47;
  }
  if (c4 === 115 || c4 === 83 /* s / S */) {
    return (
      len >= 8 &&
      value.charCodeAt(5) === 58 &&
      value.charCodeAt(6) === 47 &&
      value.charCodeAt(7) === 47
    );
  }
  return false;
}

// ============================================================================
// Request Construction & Next-Page Builder
// ============================================================================

function resolveAbsoluteOrServiceUrl(baseUrl: string, targetPath: string): string {
  if (isHttpUrl(targetPath)) {
    return targetPath;
  }
  if (targetPath.charCodeAt(0) === 47 /* '/' */) {
    if (isHttpUrl(baseUrl)) {
      return new URL(targetPath, baseUrl).toString();
    }
    return targetPath;
  }
  return normalizePath(baseUrl, targetPath);
}

/**
 * Builds a Web Fetch `Request` for an `Operation` against `context`,
 * merging dialect headers, context default headers, and operation-specific headers.
 */
export function buildOperationRequest(
  operation: Operation<any, any, any>,
  context: OperationContext,
): Request {
  const url = resolveAbsoluteOrServiceUrl(context.baseUrl, operation.path);
  const hasJsonBody = operation.body !== undefined && operation.method !== 'GET';

  const cached = immutableContextCache.get(context);
  let headers: Record<string, string>;
  if (cached) {
    const base = hasJsonBody ? cached.baseJsonHeaders : cached.baseGetHeaders;
    headers = operation.headers ? mergeRequestHeaders(base, operation.headers) : base;
  } else {
    headers = mergeRequestHeaders(
      { Accept: 'application/json' },
      context.dialect.defaultHeaders,
      context.defaultHeaders,
      hasJsonBody ? { 'Content-Type': 'application/json' } : undefined,
      operation.headers,
    );
  }

  const serializedBody = hasJsonBody
    ? typeof operation.body === 'string'
      ? operation.body
      : JSON.stringify(operation.body)
    : undefined;

  const init: RequestInit = {
    method: operation.method,
    headers,
    ...(serializedBody !== undefined ? { body: serializedBody } : {}),
    ...(operation.signal !== undefined ? { signal: operation.signal } : {}),
  };

  return new Request(url, init);
}

/**
 * Creates a `NextPageBuilder` bound to `context` so `@odata.nextLink` pagination works
 * identically across direct queries and `$batch` inner collection responses.
 */
export function createNextPageBuilder(
  context: OperationContext,
  inheritedHeaders?: Readonly<Record<string, string>>,
): NextPageBuilder {
  const nextBuilder: NextPageBuilder = (nextLink: string) => {
    return async (options): Promise<CollectionResult<any>> => {
      const prefer = buildPreferHeader(options?.prefer);
      const mergedHeaders =
        inheritedHeaders || prefer || options?.headers
          ? mergeRequestHeaders(
              inheritedHeaders,
              prefer ? { Prefer: prefer } : undefined,
              options?.headers,
            )
          : undefined;

      const nextOp: Operation<any[], never, CollectionResult<any>> = {
        method: 'GET',
        path: nextLink,
        ...(mergedHeaders && Object.keys(mergedHeaders).length > 0 ? { headers: mergedHeaders } : {}),
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
        responseSpec: 'collection',
        requiresChangeset: false,
        nextBuilder,
      };

      const request = buildOperationRequest(nextOp, context);
      const response = await context.transport(request);
      return parseODataResponse<any[]>(
        response,
        'collection',
        nextBuilder,
      ) as Promise<CollectionResult<any>>;
    };
  };

  return nextBuilder;
}

// ============================================================================
// Direct Executor
// ============================================================================

function getResponseSpecKind(spec: ResponseParseSpec): string {
  return typeof spec === 'string' ? spec : spec.kind;
}

/**
 * Direct HTTP executor sending each `Operation` immediately via `context.transport`.
 */
export class DirectExecutor implements Executor<'direct'> {
  public readonly mode = 'direct' as const;
  public readonly context: OperationContext;

  public constructor(context: OperationContext) {
    this.context = context;
  }

  public execute<
    TData,
    TEntityName extends string = never,
    TResult = ODataResult<TData>,
  >(operation: Operation<TData, TEntityName, TResult>): Promise<TResult> {
    return this.executeAsync(operation);
  }

  private async executeAsync<
    TData,
    TEntityName extends string,
    TResult,
  >(operation: Operation<TData, TEntityName, TResult>): Promise<TResult> {
    if (operation.hasBatchRefs) {
      throw new Error('BatchRef values can only be used inside client.batch() operations');
    }

    const request = buildOperationRequest(operation, this.context);
    const response = await this.context.transport(request);

    const nextBuilder =
      operation.nextBuilder ??
      (getResponseSpecKind(operation.responseSpec) === 'collection'
        ? operation.headers
          ? createNextPageBuilder(this.context, operation.headers)
          : getDefaultNextPageBuilder(this.context)
        : undefined);

    const primary = await parseODataResponse<TData>(
      response,
      operation.responseSpec,
      nextBuilder,
    );

    if (!primary.ok) {
      return primary as TResult;
    }

    if (operation.followUpOperations && operation.followUpOperations.length > 0) {
      for (const followUp of operation.followUpOperations) {
        const followUpWithSignal: Operation<void> =
          followUp.signal === undefined && operation.signal !== undefined
            ? { ...followUp, signal: operation.signal }
            : followUp;
        const followUpResult = await this.executeAsync<void, never, ODataResult<void>>(
          followUpWithSignal,
        );
        if (!followUpResult.ok) {
          return followUpResult as TResult;
        }
      }
    }

    return primary as TResult;
  }
}
