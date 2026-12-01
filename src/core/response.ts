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

function isNullBodyStatus(status: number): boolean {
  return status === 204 || status === 304 || status === 101 || status === 205;
}

function isBlankString(text: string): boolean {
  const len = text.length;
  for (let i = 0; i < len; i++) {
    if (text.charCodeAt(i) > 32) {
      return false;
    }
  }
  return true;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function safeReadText(response: Response): Promise<string> {
  if (isNullBodyStatus(response.status) || response.body === null) {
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

function buildFailureFromParts(
  status: number,
  statusText: string,
  headers: Headers,
  rawText: string,
  fallbackMessage?: string,
): ODataFailure {
  const defaultMsg = fallbackMessage ?? (statusText || `HTTP ${status}`);

  if (isBlankString(rawText)) {
    return {
      ok: false,
      status,
      statusText,
      headers,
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
      status,
      statusText,
      headers,
      error: {
        message: fallbackMessage ?? rawText.trim(),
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
        status,
        statusText,
        headers,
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
        status,
        statusText,
        headers,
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
      status,
      statusText,
      headers,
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
    typeof parsed === 'string' && !isBlankString(parsed) ? parsed.trim() : defaultMsg;

  return {
    ok: false,
    status,
    statusText,
    headers,
    error: {
      message: primitiveMessage,
      raw: parsed,
    },
  };
}

function setCleanProp(clean: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(clean, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  } else {
    clean[key] = value;
  }
}

function cloneRecordPrefix(
  source: Record<string, unknown>,
  stopAtKey: string,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const prevKey in source) {
    if (prevKey === stopAtKey) {
      break;
    }
    setCleanProp(clean, prevKey, source[prevKey]);
  }
  return clean;
}

function stripAnnotationsRecursive(
  value: unknown,
  rawMeta: Record<string, unknown>,
  pathPrefix: string,
): unknown {
  if (typeof value !== 'object' || value === null) {
    return value;
  }

  if (Array.isArray(value)) {
    const len = value.length;
    let cleanArr: unknown[] | undefined;
    for (let i = 0; i < len; i++) {
      const item = value[i];
      let nextItem = item;
      if (typeof item === 'object' && item !== null) {
        nextItem = stripAnnotationsRecursive(item, rawMeta, `${pathPrefix}[${i}]`);
      }
      if (cleanArr) {
        cleanArr[i] = nextItem;
      } else if (nextItem !== item) {
        cleanArr = value.slice(0, i);
        cleanArr.length = len;
        cleanArr[i] = nextItem;
      }
    }
    return cleanArr ?? value;
  }

  const record = value as Record<string, unknown>;
  let clean: Record<string, unknown> | undefined;

  for (const key in record) {
    const propVal = record[key];
    if (key.indexOf('@') !== -1) {
      if (!clean) {
        clean = cloneRecordPrefix(record, key);
      }
      const metaKey = pathPrefix ? `${pathPrefix}.${key}` : key;
      rawMeta[metaKey] = propVal;
      continue;
    }

    let nextVal = propVal;
    if (typeof propVal === 'object' && propVal !== null) {
      const nextPrefix = pathPrefix ? `${pathPrefix}.${key}` : key;
      nextVal = stripAnnotationsRecursive(propVal, rawMeta, nextPrefix);
    }

    if (clean) {
      setCleanProp(clean, key, nextVal);
    } else if (nextVal !== propVal) {
      clean = cloneRecordPrefix(record, key);
      setCleanProp(clean, key, nextVal);
    }
  }

  return clean ?? record;
}

function extractTopLevelMeta(
  record: Record<string, unknown> | undefined,
  headers: Headers,
  rawMeta: Record<string, unknown>,
  scanBodyAnnotations: boolean,
): ODataMeta {
  const headerEtag = headers.get('etag') ?? undefined;
  const headerId = headers.get('odata-entityid') ?? headers.get('location') ?? undefined;

  let context: string | undefined;
  let count: number | undefined;
  let nextLink: string | undefined;
  let bodyEtag: string | undefined;
  let bodyId: string | undefined;

  if (record && scanBodyAnnotations) {
    for (const key in record) {
      if (key.indexOf('@') === -1) {
        continue;
      }
      const value = record[key];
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
 * @internal Synchronous OData response parser operating on pre-read response parts.
 * Used directly by `parseODataResponse` and `$batch` inner part parsing.
 */
export function parseODataResponseFromText<TData = unknown>(
  status: number,
  statusText: string,
  headers: Headers,
  rawText: string,
  spec: ResponseParseSpec,
  nextBuilder?: NextPageBuilder,
): ODataResult<TData> {
  const specKind = typeof spec === 'string' ? spec : spec.kind;
  const expectEmpty = typeof spec === 'string' ? false : Boolean(spec.expectEmpty);

  const isSuccessStatus = (status >= 200 && status < 300) || status === 304;
  if (!isSuccessStatus) {
    return buildFailureFromParts(status, statusText, headers, rawText);
  }

  const rawMeta: Record<string, unknown> = {};

  // Handle null-body or blank success statuses cleanly
  if (isNullBodyStatus(status) || isBlankString(rawText)) {
    const meta = extractTopLevelMeta(undefined, headers, rawMeta, false);
    return {
      ok: true,
      status,
      statusText,
      headers,
      data: undefined as TData,
      meta,
    };
  }

  const jsonResult = tryParseJson(rawText);
  if (!jsonResult.ok) {
    if (specKind === 'void' || expectEmpty) {
      const meta = extractTopLevelMeta(undefined, headers, rawMeta, false);
      return {
        ok: true,
        status,
        statusText,
        headers,
        data: undefined as TData,
        meta,
      };
    }
    return buildFailureFromParts(
      status,
      statusText,
      headers,
      rawText,
      `Failed to parse OData JSON response (HTTP ${status})`,
    );
  }

  const hasAnyAt = rawText.indexOf('@') !== -1;
  const parsed = jsonResult.value;
  const topRecord = isPlainRecord(parsed) ? parsed : undefined;
  const meta = extractTopLevelMeta(topRecord, headers, rawMeta, hasAnyAt);

  if (specKind === 'void' || expectEmpty) {
    return {
      ok: true,
      status,
      statusText,
      headers,
      data: undefined as TData,
      meta,
    };
  }

  if (specKind === 'collection') {
    let rawItems: unknown[];
    if (topRecord && Array.isArray(topRecord['value'])) {
      rawItems = topRecord['value'];
    } else if (Array.isArray(parsed)) {
      rawItems = parsed;
    } else {
      return {
        ok: false,
        status,
        statusText,
        headers,
        error: {
          message: 'Expected OData collection response with a "value" array',
          raw: parsed,
        },
      };
    }

    let strippedItems: unknown[];
    if (!hasAnyAt) {
      strippedItems = rawItems;
    } else {
      const len = rawItems.length;
      strippedItems = new Array<unknown>(len);
      for (let i = 0; i < len; i++) {
        strippedItems[i] = stripAnnotationsRecursive(rawItems[i], rawMeta, `value[${i}]`);
      }
    }

    const result: ODataSuccess<TData> & {
      next?: NextPageFetcher;
    } = {
      ok: true,
      status,
      statusText,
      headers,
      data: strippedItems as TData,
      meta,
    };

    if (meta.nextLink !== undefined && nextBuilder) {
      result.next = nextBuilder(meta.nextLink);
    }

    return result;
  }

  if (specKind === 'operation-value') {
    if (topRecord && 'value' in topRecord) {
      const val = topRecord['value'];
      const strippedValue = hasAnyAt ? stripAnnotationsRecursive(val, rawMeta, 'value') : val;
      return {
        ok: true,
        status,
        statusText,
        headers,
        data: strippedValue as TData,
        meta,
      };
    }

    const strippedValue = hasAnyAt ? stripAnnotationsRecursive(parsed, rawMeta, '') : parsed;
    return {
      ok: true,
      status,
      statusText,
      headers,
      data: strippedValue as TData,
      meta,
    };
  }

  // 'single' or 'operation-entity'
  if (parsed === null || (topRecord && topRecord['@odata.null'] === true)) {
    return {
      ok: true,
      status,
      statusText,
      headers,
      data: null as TData,
      meta,
    };
  }

  const stripped = hasAnyAt ? stripAnnotationsRecursive(parsed, rawMeta, '') : parsed;
  return {
    ok: true,
    status,
    statusText,
    headers,
    data: stripped as TData,
    meta,
  };
}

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
  const rawText = await safeReadText(response);
  return parseODataResponseFromText<TData>(
    response.status,
    response.statusText,
    response.headers,
    rawText,
    spec,
    nextBuilder,
  );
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
