import type { QueryOperationOptions } from './query.js';

// ============================================================================
// Decision 1 — Response Shapes & Metadata Types
// ============================================================================

export type ODataMeta = {
  context?: string;
  count?: number;
  nextLink?: string;
  etag?: string;
  id?: string;
  raw: Record<string, unknown>;
};

export type ODataError = {
  code?: string;
  message: string;
  target?: string;
  details?: unknown[];
  innererror?: unknown;
  raw: unknown;
};

export type ODataSuccess<TData> = {
  readonly ok: true;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly data: TData;
  readonly meta: ODataMeta;
};

export type ODataFailure = {
  readonly ok: false;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly error: ODataError;
};

export type ODataResult<TData> = ODataSuccess<TData> | ODataFailure;

export type NextPageFetcher<TItem = unknown> = (
  options?: QueryOperationOptions,
) => Promise<CollectionResult<TItem>>;

export type NextPageBuilder<TItem = any> = (nextLink: string) => NextPageFetcher<TItem>;

export type CollectionResult<TItem> =
  | (ODataSuccess<TItem[]> & {
      readonly next?: (options?: QueryOperationOptions) => Promise<CollectionResult<TItem>>;
    })
  | ODataFailure;

export type ResponseParseKind =
  | 'collection'
  | 'single'
  | 'void'
  | 'operation-value'
  | 'operation-entity';

export type ResponseParseSpecObject = {
  readonly kind: ResponseParseKind;
  readonly expectEmpty?: boolean;
  readonly context?: string;
};

export type ResponseParseSpec = ResponseParseKind | ResponseParseSpecObject;

// ============================================================================
// Internal Helpers
// ============================================================================

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAnnotationKey(key: string): boolean {
  return key.startsWith('@') || key.includes('@');
}

function normalizeParseSpec(spec: ResponseParseSpec): ResponseParseSpecObject {
  return typeof spec === 'string' ? { kind: spec } : spec;
}

async function safeReadText(response: Response): Promise<string> {
  if (NULL_BODY_STATUSES.has(response.status) || response.body === null) {
    return '';
  }
  try {
    return await response.text();
  } catch {
    return '';
  }
}

function tryParseJson(text: string): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

function extractErrorMessage(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (isPlainRecord(value) && typeof value['value'] === 'string') {
    return value['value'];
  }
  return undefined;
}

function buildFailureFromResponse(
  response: Response,
  rawText: string,
  fallbackMessage?: string,
): ODataFailure {
  const defaultMsg = fallbackMessage ?? (response.statusText || `HTTP ${response.status}`);
  const trimmed = rawText.trim();

  if (trimmed.length === 0) {
    return {
      ok: false,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      error: {
        message: defaultMsg,
        raw: rawText,
      },
    };
  }

  const parsedResult = tryParseJson(rawText);
  if (!parsedResult.ok) {
    return {
      ok: false,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      error: {
        message: fallbackMessage ?? trimmed,
        raw: rawText,
      },
    };
  }

  const parsed = parsedResult.value;
  if (isPlainRecord(parsed)) {
    // Standard OData { error: { code, message, target, details, innererror } }
    if (isPlainRecord(parsed['error'])) {
      const inner = parsed['error'];
      const code =
        typeof inner['code'] === 'string'
          ? inner['code']
          : inner['code'] !== undefined && inner['code'] !== null
            ? String(inner['code'])
            : undefined;
      const message = extractErrorMessage(inner['message']) ?? defaultMsg;
      const target = typeof inner['target'] === 'string' ? inner['target'] : undefined;
      const details = Array.isArray(inner['details']) ? inner['details'] : undefined;
      const innererror =
        inner['innererror'] !== undefined ? inner['innererror'] : inner['innerError'];

      return {
        ok: false,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        error: {
          ...(code !== undefined ? { code } : {}),
          message,
          ...(target !== undefined ? { target } : {}),
          ...(details !== undefined ? { details } : {}),
          ...(innererror !== undefined ? { innererror } : {}),
          raw: parsed,
        },
      };
    }

    // OAuth / flat JSON error shape: { error: 'invalid_token', error_description: '...' }
    if (typeof parsed['error'] === 'string') {
      const code = parsed['error'];
      const message =
        typeof parsed['error_description'] === 'string'
          ? parsed['error_description']
          : extractErrorMessage(parsed['message']) ?? code;

      return {
        ok: false,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        error: {
          code,
          message,
          raw: parsed,
        },
      };
    }

    // Generic JSON object with message/code
    const code = typeof parsed['code'] === 'string' ? parsed['code'] : undefined;
    const message = extractErrorMessage(parsed['message']) ?? defaultMsg;
    const target = typeof parsed['target'] === 'string' ? parsed['target'] : undefined;
    const details = Array.isArray(parsed['details']) ? parsed['details'] : undefined;
    const innererror =
      parsed['innererror'] !== undefined ? parsed['innererror'] : parsed['innerError'];

    return {
      ok: false,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      error: {
        ...(code !== undefined ? { code } : {}),
        message,
        ...(target !== undefined ? { target } : {}),
        ...(details !== undefined ? { details } : {}),
        ...(innererror !== undefined ? { innererror } : {}),
        raw: parsed,
      },
    };
  }

  const primitiveMessage =
    typeof parsed === 'string' && parsed.trim().length > 0 ? parsed.trim() : defaultMsg;

  return {
    ok: false,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    error: {
      message: primitiveMessage,
      raw: parsed,
    },
  };
}

function stripAnnotationsRecursive(
  value: unknown,
  rawMeta: Record<string, unknown>,
  pathPrefix: string,
): unknown {
  if (Array.isArray(value)) {
    return value.map((item, idx) =>
      stripAnnotationsRecursive(item, rawMeta, `${pathPrefix}[${idx}]`),
    );
  }

  if (!isPlainRecord(value)) {
    return value;
  }

  const clean: Record<string, unknown> = {};
  for (const [key, propVal] of Object.entries(value)) {
    if (isAnnotationKey(key)) {
      const metaKey = pathPrefix ? `${pathPrefix}.${key}` : key;
      rawMeta[metaKey] = propVal;
    } else {
      const nextPrefix = pathPrefix ? `${pathPrefix}.${key}` : key;
      clean[key] = stripAnnotationsRecursive(propVal, rawMeta, nextPrefix);
    }
  }
  return clean;
}

function extractTopLevelMeta(
  record: Record<string, unknown> | undefined,
  response: Response,
  rawMeta: Record<string, unknown>,
): ODataMeta {
  const headerEtag = response.headers.get('etag') ?? undefined;
  const headerId =
    response.headers.get('odata-entityid') ?? response.headers.get('location') ?? undefined;

  let context: string | undefined;
  let count: number | undefined;
  let nextLink: string | undefined;
  let bodyEtag: string | undefined;
  let bodyId: string | undefined;

  if (record) {
    for (const [key, value] of Object.entries(record)) {
      if (!isAnnotationKey(key)) {
        continue;
      }
      rawMeta[key] = value;
      if (key === '@odata.context' && typeof value === 'string') {
        context = value;
      } else if (key === '@odata.count' && typeof value === 'number') {
        count = value;
      } else if (key === '@odata.nextLink' && typeof value === 'string') {
        nextLink = value;
      } else if (key === '@odata.etag' && typeof value === 'string') {
        bodyEtag = value;
      } else if (key === '@odata.id' && typeof value === 'string') {
        bodyId = value;
      }
    }
  }

  const etag = bodyEtag ?? headerEtag;
  const id = bodyId ?? headerId;

  return {
    ...(context !== undefined ? { context } : {}),
    ...(count !== undefined ? { count } : {}),
    ...(nextLink !== undefined ? { nextLink } : {}),
    ...(etag !== undefined ? { etag } : {}),
    ...(id !== undefined ? { id } : {}),
    raw: rawMeta,
  };
}

// ============================================================================
// Response Parser & Pagination
// ============================================================================

/**
 * Parses a Web Fetch `Response` into a strict `ODataResult<TData>` discriminated union.
 * Checks `response.ok` first, parses errors safely without throwing `SyntaxError`,
 * strips `@odata.*` / `@*` annotations into `meta.raw`, and attaches `next()` when
 * `@odata.nextLink` and `nextBuilder` are present on collection responses.
 */
export async function parseODataResponse<TData = unknown>(
  response: Response,
  spec: ResponseParseSpec,
  nextBuilder?: NextPageBuilder,
): Promise<ODataResult<TData>> {
  const parsedSpec = normalizeParseSpec(spec);

  // Check response.ok FIRST on every path (allowing 304 Not Modified empty success status)
  if (!response.ok && response.status !== 304) {
    const rawText = await safeReadText(response);
    return buildFailureFromResponse(response, rawText);
  }

  const rawMeta: Record<string, unknown> = {};

  // Handle null-body success statuses (204, 304, etc.) cleanly without touching body
  if (NULL_BODY_STATUSES.has(response.status)) {
    const meta = extractTopLevelMeta(undefined, response, rawMeta);
    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      data: undefined as TData,
      meta,
    };
  }

  const rawText = await safeReadText(response);
  if (rawText.trim().length === 0) {
    const meta = extractTopLevelMeta(undefined, response, rawMeta);
    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      data: undefined as TData,
      meta,
    };
  }

  const jsonResult = tryParseJson(rawText);
  if (!jsonResult.ok) {
    if (parsedSpec.kind === 'void' || parsedSpec.expectEmpty) {
      const meta = extractTopLevelMeta(undefined, response, rawMeta);
      return {
        ok: true,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        data: undefined as TData,
        meta,
      };
    }
    return buildFailureFromResponse(
      response,
      rawText,
      `Failed to parse OData JSON response (HTTP ${response.status})`,
    );
  }

  const parsed = jsonResult.value;
  const topRecord = isPlainRecord(parsed) ? parsed : undefined;
  const meta = extractTopLevelMeta(topRecord, response, rawMeta);

  if (parsedSpec.kind === 'void' || parsedSpec.expectEmpty) {
    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      data: undefined as TData,
      meta,
    };
  }

  if (parsedSpec.kind === 'collection') {
    let rawItems: unknown[];
    if (topRecord && Array.isArray(topRecord['value'])) {
      rawItems = topRecord['value'];
    } else if (Array.isArray(parsed)) {
      rawItems = parsed;
    } else {
      return {
        ok: false,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        error: {
          message: 'Expected OData collection response with a "value" array',
          raw: parsed,
        },
      };
    }

    const strippedItems = rawItems.map((item, idx) =>
      stripAnnotationsRecursive(item, rawMeta, `value[${idx}]`),
    );

    const result: ODataSuccess<TData> & {
      next?: NextPageFetcher;
    } = {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      data: strippedItems as TData,
      meta,
    };

    if (meta.nextLink !== undefined && nextBuilder) {
      result.next = nextBuilder(meta.nextLink);
    }

    return result;
  }

  if (parsedSpec.kind === 'operation-value') {
    if (topRecord && 'value' in topRecord) {
      const strippedValue = stripAnnotationsRecursive(topRecord['value'], rawMeta, 'value');
      return {
        ok: true,
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        data: strippedValue as TData,
        meta,
      };
    }

    const strippedValue = stripAnnotationsRecursive(parsed, rawMeta, '');
    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      data: strippedValue as TData,
      meta,
    };
  }

  // 'single' or 'operation-entity'
  if (parsed === null || (topRecord && topRecord['@odata.null'] === true)) {
    return {
      ok: true,
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
      data: null as TData,
      meta,
    };
  }

  const stripped = stripAnnotationsRecursive(parsed, rawMeta, '');
  return {
    ok: true,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    data: stripped as TData,
    meta,
  };
}

/**
 * Typed convenience wrapper around `parseODataResponse` returning `CollectionResult<TItem>`.
 */
export async function parseCollectionResponse<TItem = unknown>(
  response: Response,
  nextBuilder?: NextPageBuilder<TItem>,
  spec?: Omit<ResponseParseSpecObject, 'kind'>,
): Promise<CollectionResult<TItem>> {
  return parseODataResponse<TItem[]>(
    response,
    spec ? { ...spec, kind: 'collection' } : 'collection',
    nextBuilder,
  ) as Promise<CollectionResult<TItem>>;
}

/**
 * Creates a lazy `AsyncIterable<CollectionResult<TItem>>` walking `page.next()` links until
 * exhausted or an error page is encountered.
 */
export function createPaginateIterable<TItem>(
  source: (() => Promise<CollectionResult<TItem>>) | CollectionResult<TItem>,
): AsyncIterable<CollectionResult<TItem>> {
  const fetchFirst = typeof source === 'function' ? source : () => Promise.resolve(source);

  return {
    [Symbol.asyncIterator](): AsyncIterator<CollectionResult<TItem>> {
      let nextStep: (() => Promise<CollectionResult<TItem>>) | undefined = fetchFirst;

      return {
        async next(): Promise<IteratorResult<CollectionResult<TItem>>> {
          if (!nextStep) {
            return { value: undefined, done: true };
          }
          const run = nextStep;
          nextStep = undefined;

          const page = await run();
          if (page.ok && page.next) {
            const nextFn = page.next;
            nextStep = () => nextFn();
          }

          return { value: page, done: false };
        },
      };
    },
  };
}

/** Alias for `createPaginateIterable`. */
export const paginate = createPaginateIterable;
