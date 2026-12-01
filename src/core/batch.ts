import type { ServiceModel, TypedSchema } from '../schema/types.js';
import { mergeRequestHeaders } from './dialect.js';
import {
  createNextPageBuilder,
  getDefaultNextPageBuilder,
  isHttpUrl,
  type BatchOperation,
  type ExecReturn,
  type Executor,
  type ExtractResultData,
  type Operation,
  type OperationContext,
} from './operation.js';
import { createBatchRef, resolveBatchRefsInPayload, type BatchRef } from './payload.js';
import {
  buildPreferHeader,
  normalizePath,
  type PreferOptions,
  type RequestOptions,
} from './query.js';
import {
  parseODataResponse,
  parseODataResponseFromText,
  type NextPageBuilder,
  type ODataFailure,
  type ODataMeta,
  type ODataResult,
  type ResponseParseSpec,
} from './response.js';
import { createResourceRoot, type ResourceRoot } from './resources.js';

// ============================================================================
// Public Types & Result Shape Resolution (Decision 3)
// ============================================================================

export type BatchOptions = RequestOptions & {
  prefer?: PreferOptions;
};

type PreserveAsLeaf =
  | ((...args: never[]) => unknown)
  | Date
  | RegExp
  | Error
  | Map<any, any>
  | Set<any>
  | Promise<any>;

/**
 * Recursively unwraps `BatchOperation` handles returned from a `client.batch((b) => ...)`
 * callback across records, exact tuples (`as const`), dynamic arrays, and single operations,
 * while preserving literal/primitive values returned alongside operations.
 */
export type ResolveBatchOutput<T> = 0 extends 1 & T
  ? T
  : T extends BatchOperation<any, any, infer TResult>
    ? TResult
    : T extends readonly unknown[]
      ? { -readonly [K in keyof T]: ResolveBatchOutput<T[K]> }
      : T extends PreserveAsLeaf
        ? T
        : T extends object
          ? { [K in keyof T]: ResolveBatchOutput<T[K]> }
          : T;

/**
 * Typed batch callback DSL exposing unified `entitysets`, `singletons`, `action`, `function`
 * builders alongside `ref()` for `$<Content-ID>` references and `changeset()` for explicit atomic groups.
 */
export type BatchBuilder<TModel extends ServiceModel> = ResourceRoot<TModel, 'batch'> & {
  readonly ref: <TEntityName extends string>(
    op: BatchOperation<any, TEntityName, any> &
      ([TEntityName] extends [never] ? never : unknown),
  ) => BatchRef<TEntityName>;
  readonly changeset: <T>(fn: () => T) => T;
};

export type QueuedBatchItem = {
  readonly id: string;
  readonly batchOperation: BatchOperation<any, any, any>;
  readonly operation: Operation<any, any, any>;
  readonly changesetGroupId?: number;
  readonly contentId?: string;
};

export type PreparedBatch<TShape> = {
  readonly request: Request;
  readonly operations: readonly QueuedBatchItem[];
  readonly shape: TShape;
  readonly parseResponse: (
    response: Response,
  ) => Promise<ODataResult<ResolveBatchOutput<TShape>>>;
  readonly mapResult: (
    data: TShape,
    results: readonly ODataResult<any>[],
  ) => ResolveBatchOutput<TShape>;
};

// ============================================================================
// Internal Planning Structures
// ============================================================================

type InternalQueuedItem = {
  readonly id: string;
  readonly primaryIndex: number;
  readonly batchOperation: BatchOperation<any, any, any>;
  readonly operation: Operation<any, any, any>;
  readonly changesetGroupId?: number;
};

type PlannedOperationEntry = {
  readonly primaryIndex: number;
  readonly isFollowUp: boolean;
  readonly batchOperation: BatchOperation<any, any, any>;
  readonly operation: Operation<any, any, any>;
  contentId?: string;
};

type PlannedTopLevelPart =
  | {
      readonly kind: 'request';
      readonly entry: PlannedOperationEntry;
    }
  | {
      readonly kind: 'changeset';
      readonly entries: readonly PlannedOperationEntry[];
    };

// ============================================================================
// Batch Executor
// ============================================================================

/**
 * Batch collector implementing `Executor<'batch'>`.
 * Records operations queued via unified resource builders without sending HTTP requests.
 */
export class BatchExecutor implements Executor<'batch'> {
  public readonly mode = 'batch' as const;
  public readonly context: OperationContext;

  private readonly queuedItems: InternalQueuedItem[] = [];
  private readonly opToIndex = new Map<BatchOperation<any, any, any>, number>();
  private activeChangesetGroupId: number | undefined;
  private nextChangesetGroupId = 1;
  private opCounter = 0;

  public constructor(context: OperationContext) {
    this.context = context;
  }

  public execute<
    TData,
    TEntityName extends string = never,
    TResult = ODataResult<TData>,
  >(
    operation: Operation<TData, TEntityName, TResult>,
  ): ExecReturn<'batch', TResult, TEntityName> {
    if (this.activeChangesetGroupId !== undefined && !operation.requiresChangeset) {
      throw new Error(
        `Read (${operation.method}) operation "${operation.path}" cannot be queued inside b.changeset()`,
      );
    }

    const primaryIndex = this.queuedItems.length;
    const id = `batch_op_${this.opCounter++}`;
    const batchOp: BatchOperation<ExtractResultData<TResult>, TEntityName, TResult> = {
      __batchOperation: true,
      id,
      ...(operation.entityTypeName !== undefined
        ? { entityTypeName: operation.entityTypeName }
        : {}),
      operation,
    };

    this.queuedItems.push({
      id,
      primaryIndex,
      batchOperation: batchOp,
      operation,
      ...(this.activeChangesetGroupId !== undefined
        ? { changesetGroupId: this.activeChangesetGroupId }
        : {}),
    });
    this.opToIndex.set(batchOp, primaryIndex);

    return batchOp as ExecReturn<'batch', TResult, TEntityName>;
  }

  public runInChangeset<T>(fn: () => T): T {
    if (this.activeChangesetGroupId !== undefined) {
      throw new Error('Nested changesets are not allowed in OData $batch');
    }

    const groupId = this.nextChangesetGroupId++;
    this.activeChangesetGroupId = groupId;
    try {
      const result = fn();
      if (
        result !== null &&
        (typeof result === 'object' || typeof result === 'function') &&
        typeof (result as { then?: unknown }).then === 'function'
      ) {
        throw new Error('b.changeset() callback must be synchronous');
      }
      return result;
    } finally {
      this.activeChangesetGroupId = undefined;
    }
  }

  public createRef<TEntityName extends string>(
    op: BatchOperation<any, TEntityName, any>,
  ): BatchRef<TEntityName> {
    if (
      !op ||
      typeof op !== 'object' ||
      op.__batchOperation !== true ||
      !this.opToIndex.has(op)
    ) {
      throw new Error('b.ref() requires a BatchOperation queued in the current batch');
    }

    if (!op.operation.requiresChangeset) {
      throw new Error(
        `b.ref() cannot reference a non-changeset ${op.operation.method} operation ("${op.operation.path}")`,
      );
    }

    return createBatchRef(op);
  }

  public hasOperation(op: BatchOperation<any, any, any>): boolean {
    return this.opToIndex.has(op);
  }

  public getQueuedItems(): readonly InternalQueuedItem[] {
    return this.queuedItems;
  }
}

// ============================================================================
// Multipart Serialization (RFC 2046 / OData v4 & v4.01 $batch)
// ============================================================================

const CRLF = '\r\n';

function createBoundary(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

function getBasePathname(baseUrl: string): string {
  try {
    return new URL(baseUrl, 'http://localhost').pathname;
  } catch {
    return baseUrl.startsWith('/') ? baseUrl : `/${baseUrl}`;
  }
}

function stripAbsolutePrefix(url: string, baseUrl: string): string {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  if (normalizedBase.length > 0 && url.startsWith(`${normalizedBase}/`)) {
    return url.slice(normalizedBase.length + 1);
  }
  return url;
}

interface BatchSerializeEnv {
  readonly context: OperationContext;
  readonly mode: 'service-relative' | 'host-relative' | 'absolute';
  readonly isBaseHttp: boolean;
  readonly basePathname: string;
  readonly cleanBasePathname: string;
  readonly baseGetHeaders: Record<string, string>;
  readonly baseJsonHeaders: Record<string, string>;
  readonly baseGetHeaderBlock: string;
  readonly baseJsonHeaderBlock: string;
}

function formatHeaderBlock(headers: Readonly<Record<string, string>>): string {
  let out = '';
  for (const key in headers) {
    out += `${key}: ${headers[key]!}${CRLF}`;
  }
  return out;
}

function createBatchSerializeEnv(context: OperationContext): BatchSerializeEnv {
  const basePathname = getBasePathname(context.baseUrl);
  const cleanBasePathname = basePathname.replace(/\/+$/, '');
  const baseGetHeaders = mergeRequestHeaders(
    { Accept: 'application/json' },
    context.dialect.defaultHeaders,
    context.defaultHeaders,
  );
  const baseJsonHeaders = mergeRequestHeaders(baseGetHeaders, {
    'Content-Type': 'application/json',
  });
  return {
    context,
    mode: context.dialect.batchPathMode,
    isBaseHttp: isHttpUrl(context.baseUrl),
    basePathname,
    cleanBasePathname,
    baseGetHeaders,
    baseJsonHeaders,
    baseGetHeaderBlock: formatHeaderBlock(baseGetHeaders),
    baseJsonHeaderBlock: formatHeaderBlock(baseJsonHeaders),
  };
}

function resolveBatchPartPath(path: string, env: BatchSerializeEnv): string {
  const mode = env.mode;
  const isAbsUrl = isHttpUrl(path);

  if (mode === 'absolute') {
    if (isAbsUrl) {
      return path;
    }
    if (path.charCodeAt(0) === 47 /* '/' */) {
      return env.isBaseHttp ? new URL(path, env.context.baseUrl).toString() : path;
    }
    return normalizePath(env.context.baseUrl, path);
  }

  if (mode === 'host-relative') {
    if (isAbsUrl) {
      const parsed = new URL(path);
      return `${parsed.pathname}${parsed.search}`;
    }
    if (
      env.cleanBasePathname.length > 0 &&
      (path === env.cleanBasePathname || path.startsWith(`${env.cleanBasePathname}/`))
    ) {
      return path;
    }
    return normalizePath(env.basePathname, path);
  }

  if (isAbsUrl) {
    return stripAbsolutePrefix(path, env.context.baseUrl);
  }

  if (path.length > 0 && path.charCodeAt(0) === 47) {
    let start = 1;
    while (start < path.length && path.charCodeAt(start) === 47) {
      start++;
    }
    return path.slice(start);
  }
  return path;
}

function wrapMultipartSections(boundary: string, sections: readonly string[]): string {
  const prefix = `--${boundary}${CRLF}`;
  let out = '';
  for (let i = 0; i < sections.length; i++) {
    out += `${prefix}${sections[i]!}${CRLF}`;
  }
  return `${out}--${boundary}--${CRLF}`;
}

function serializeInnerHttpOperation(
  operation: Operation<any, any, any>,
  env: BatchSerializeEnv,
  contentId: string | undefined,
  resolveRef: (ref: BatchRef) => string,
): string {
  const requestPath = resolveBatchPartPath(operation.path, env);
  const hasBody = operation.body !== undefined && operation.method !== 'GET';

  const headerBlock = operation.headers
    ? formatHeaderBlock(
        mergeRequestHeaders(hasBody ? env.baseJsonHeaders : env.baseGetHeaders, operation.headers),
      )
    : hasBody
      ? env.baseJsonHeaderBlock
      : env.baseGetHeaderBlock;

  let bodyText = '';
  if (hasBody) {
    if (typeof operation.body === 'string') {
      bodyText = operation.body;
    } else {
      const resolved = resolveBatchRefsInPayload(operation.body, resolveRef);
      bodyText = JSON.stringify(resolved);
    }
  }

  const mimeHead =
    contentId !== undefined
      ? `Content-Type: application/http${CRLF}Content-Transfer-Encoding: binary${CRLF}Content-ID: ${contentId}${CRLF}${CRLF}`
      : `Content-Type: application/http${CRLF}Content-Transfer-Encoding: binary${CRLF}${CRLF}`;

  return `${mimeHead}${operation.method} ${requestPath} HTTP/1.1${CRLF}${headerBlock}${CRLF}${bodyText}`;
}

function groupQueuedItems(items: readonly InternalQueuedItem[]): PlannedTopLevelPart[] {
  const parts: PlannedTopLevelPart[] = [];

  type PendingChangeset = {
    readonly groupKey: string;
    readonly entries: PlannedOperationEntry[];
  };
  let pending: PendingChangeset | undefined;

  const flushPending = (): void => {
    if (pending && pending.entries.length > 0) {
      parts.push({ kind: 'changeset', entries: pending.entries });
    }
    pending = undefined;
  };

  const pushWriteEntry = (entry: PlannedOperationEntry, groupKey: string): void => {
    if (pending && pending.groupKey !== groupKey) {
      flushPending();
    }
    if (!pending) {
      pending = { groupKey, entries: [] };
    }
    pending.entries.push(entry);
  };

  for (const item of items) {
    const primaryEntry: PlannedOperationEntry = {
      primaryIndex: item.primaryIndex,
      isFollowUp: false,
      batchOperation: item.batchOperation,
      operation: item.operation,
    };

    const followUps = item.operation.followUpOperations ?? [];

    if (!item.operation.requiresChangeset) {
      flushPending();
      parts.push({ kind: 'request', entry: primaryEntry });

      for (const followUp of followUps) {
        const followUpEntry: PlannedOperationEntry = {
          primaryIndex: item.primaryIndex,
          isFollowUp: true,
          batchOperation: item.batchOperation,
          operation: followUp,
        };
        if (followUp.requiresChangeset) {
          pushWriteEntry(followUpEntry, 'auto');
        } else {
          flushPending();
          parts.push({ kind: 'request', entry: followUpEntry });
        }
      }
      continue;
    }

    const groupKey =
      item.changesetGroupId !== undefined ? `explicit:${item.changesetGroupId}` : 'auto';
    pushWriteEntry(primaryEntry, groupKey);

    for (const followUp of followUps) {
      const followUpEntry: PlannedOperationEntry = {
        primaryIndex: item.primaryIndex,
        isFollowUp: true,
        batchOperation: item.batchOperation,
        operation: followUp,
      };
      if (followUp.requiresChangeset) {
        pushWriteEntry(followUpEntry, groupKey);
      } else {
        flushPending();
        parts.push({ kind: 'request', entry: followUpEntry });
      }
    }
  }

  flushPending();
  return parts;
}

function buildBatchMultipartBody(
  plannedParts: readonly PlannedTopLevelPart[],
  executor: BatchExecutor,
  context: OperationContext,
  batchBoundary: string,
): string {
  const env = createBatchSerializeEnv(context);
  let nextContentId = 1;
  const assignedContentIds = new Map<BatchOperation<any, any, any>, string>();
  const topSections: string[] = new Array<string>(plannedParts.length);

  const resolveRef = (ref: BatchRef): string => {
    if (!executor.hasOperation(ref.operation)) {
      throw new Error('BatchRef points to an operation from a different batch');
    }
    const contentIdToken = assignedContentIds.get(ref.operation);
    if (!contentIdToken) {
      throw new Error(
        'BatchRef points to an operation queued after the referencing operation or without a Content-ID',
      );
    }
    return contentIdToken;
  };

  for (let p = 0; p < plannedParts.length; p++) {
    const part = plannedParts[p]!;
    if (part.kind === 'request') {
      topSections[p] = serializeInnerHttpOperation(part.entry.operation, env, undefined, resolveRef);
      continue;
    }

    const csBoundary = createBoundary('changeset');
    const csEntries = part.entries;
    const csSections: string[] = new Array<string>(csEntries.length);

    for (let e = 0; e < csEntries.length; e++) {
      const entry = csEntries[e]!;
      const cid = String(nextContentId++);
      entry.contentId = cid;
      csSections[e] = serializeInnerHttpOperation(entry.operation, env, cid, resolveRef);
      if (!entry.isFollowUp) {
        assignedContentIds.set(entry.batchOperation, `$${cid}`);
      }
    }

    const csBody = wrapMultipartSections(csBoundary, csSections);
    topSections[p] = `Content-Type: multipart/mixed; boundary=${csBoundary}${CRLF}${CRLF}${csBody}`;
  }

  return wrapMultipartSections(batchBoundary, topSections);
}

// ============================================================================
// Recursive Multipart Response Parser (RFC 2046)
// ============================================================================

type ParsedHttpResponsePart = {
  readonly kind: 'http';
  readonly contentId?: string;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly body: string;
};

type ParsedChangesetResponsePart = {
  readonly kind: 'changeset';
  readonly parts: readonly ParsedResponsePart[];
};

type ParsedResponsePart = ParsedHttpResponsePart | ParsedChangesetResponsePart;

function splitContentTypeParams(headerValue: string): string[] {
  if (headerValue.indexOf(';') === -1) {
    return [headerValue];
  }
  const segments: string[] = [];
  let start = 0;
  let inQuotes = false;
  let escaped = false;
  const len = headerValue.length;

  for (let i = 0; i < len; i++) {
    const ch = headerValue.charCodeAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === 92 /* '\\' */ && inQuotes) {
      escaped = true;
      continue;
    }
    if (ch === 34 /* '"' */) {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === 59 /* ';' */ && !inQuotes) {
      segments.push(headerValue.slice(start, i));
      start = i + 1;
    }
  }

  segments.push(headerValue.slice(start));
  return segments;
}

function extractMediaType(contentType: string): string {
  const semi = contentType.indexOf(';');
  if (semi === -1) {
    return contentType.trim().toLowerCase();
  }
  const first = contentType.slice(0, semi);
  if (first.indexOf('"') === -1) {
    return first.trim().toLowerCase();
  }
  const segments = splitContentTypeParams(contentType);
  return (segments[0] ?? '').trim().toLowerCase();
}

function extractMultipartBoundary(contentType: string): string {
  const segments = splitContentTypeParams(contentType);
  const mediaType = (segments[0] ?? '').trim().toLowerCase();
  if (!mediaType.startsWith('multipart/')) {
    throw new Error(`Expected multipart/* Content-Type, got "${contentType}"`);
  }

  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i]!.trim();
    if (!segment) {
      continue;
    }
    const eqIdx = segment.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const paramName = segment.slice(0, eqIdx).trim().toLowerCase();
    if (paramName !== 'boundary') {
      continue;
    }

    let rawValue = segment.slice(eqIdx + 1).trim();
    if (rawValue.startsWith('"') && rawValue.endsWith('"') && rawValue.length >= 2) {
      rawValue = rawValue.slice(1, -1).replace(/\\(.)/g, '$1');
    }
    if (!rawValue) {
      throw new Error(`Empty multipart boundary in Content-Type "${contentType}"`);
    }
    return rawValue;
  }

  throw new Error(`Missing multipart boundary parameter in Content-Type "${contentType}"`);
}

function skipSingleLineBreak(text: string, index: number): number {
  const c = text.charCodeAt(index);
  if (c === 13 && text.charCodeAt(index + 1) === 10) {
    return index + 2;
  }
  if (c === 10) {
    return index + 1;
  }
  return index;
}

function splitMultipartSections(contentType: string, rawBody: string): string[] {
  const boundary = extractMultipartBoundary(contentType);
  const marker = `--${boundary}`;
  const markerLen = marker.length;
  const bodyLen = rawBody.length;

  const sections: string[] = [];
  let sawOpening = false;
  let sawClosing = false;
  let partStart = 0;
  let searchFrom = 0;

  while (searchFrom < bodyLen) {
    const idx = rawBody.indexOf(marker, searchFrom);
    if (idx === -1) {
      break;
    }

    // Boundary must be at start of body or immediately preceded by \n (with optional \r)
    let matchStart: number;
    if (idx === 0) {
      matchStart = 0;
    } else if (rawBody.charCodeAt(idx - 1) === 10 /* '\n' */) {
      matchStart = idx >= 2 && rawBody.charCodeAt(idx - 2) === 13 /* '\r' */ ? idx - 2 : idx - 1;
    } else {
      searchFrom = idx + 1;
      continue;
    }

    let after = idx + markerLen;
    let isClosing = false;
    if (after + 1 < bodyLen && rawBody.charCodeAt(after) === 45 && rawBody.charCodeAt(after + 1) === 45) {
      isClosing = true;
      after += 2;
    }

    while (after < bodyLen) {
      const ch = rawBody.charCodeAt(after);
      if (ch === 32 || ch === 9) {
        after++;
      } else {
        break;
      }
    }

    // Must be followed by \r?\n or EOF
    if (after < bodyLen) {
      const nextCh = rawBody.charCodeAt(after);
      if (nextCh !== 10 && !(nextCh === 13 && rawBody.charCodeAt(after + 1) === 10)) {
        searchFrom = idx + 1;
        continue;
      }
    }

    if (!sawOpening) {
      if (isClosing) {
        throw new Error(
          `Unexpected closing multipart boundary --${boundary}-- before opening boundary`,
        );
      }
      sawOpening = true;
      partStart = skipSingleLineBreak(rawBody, after);
      searchFrom = partStart;
      continue;
    }

    sections.push(rawBody.slice(partStart, Math.max(partStart, matchStart)));

    if (isClosing) {
      sawClosing = true;
      break;
    }

    partStart = skipSingleLineBreak(rawBody, after);
    searchFrom = partStart;
  }

  if (!sawOpening) {
    throw new Error(`Missing opening multipart boundary --${boundary}`);
  }
  if (!sawClosing) {
    throw new Error(`Missing closing multipart boundary --${boundary}--`);
  }

  return sections;
}

function splitHeadersAndBody(raw: string): { readonly head: string; readonly body: string } {
  const crlfIdx = raw.indexOf('\r\n\r\n');
  if (crlfIdx !== -1) {
    // Verify no earlier \n\n exists before crlfIdx
    const lfIdx = raw.indexOf('\n\n');
    if (lfIdx === -1 || lfIdx > crlfIdx) {
      return {
        head: raw.slice(0, crlfIdx),
        body: raw.slice(crlfIdx + 4),
      };
    }
  }
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) {
    return { head: raw, body: '' };
  }
  return {
    head: raw.slice(0, match.index),
    body: raw.slice(match.index + match[0].length),
  };
}

function parseMimeHeaders(head: string): Record<string, string> {
  const headers: Record<string, string> = {};
  let pos = 0;
  const len = head.length;
  while (pos < len) {
    let eol = head.indexOf('\n', pos);
    if (eol === -1) {
      eol = len;
    }
    const lineEnd = eol > pos && head.charCodeAt(eol - 1) === 13 ? eol - 1 : eol;
    if (lineEnd > pos) {
      const line = head.slice(pos, lineEnd);
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0) {
        const name = line.slice(0, colonIdx).trim().toLowerCase();
        const value = line.slice(colonIdx + 1).trim();
        const existing = headers[name];
        headers[name] = existing !== undefined ? `${existing}, ${value}` : value;
      }
    }
    pos = eol + 1;
  }
  return headers;
}

function normalizeContentId(value: string): string {
  let trimmed = value.trim();
  if (trimmed.startsWith('<') && trimmed.endsWith('>') && trimmed.length >= 2) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (trimmed.startsWith('$')) {
    trimmed = trimmed.slice(1);
  }
  return trimmed;
}

function parseHttpResponseSection(
  mimeHeaders: Readonly<Record<string, string>>,
  mimeBody: string,
): ParsedHttpResponsePart {
  let start = 0;
  const len = mimeBody.length;
  while (start < len) {
    const ch = mimeBody.charCodeAt(start);
    if (ch === 13 || ch === 10) {
      start++;
    } else {
      break;
    }
  }
  const normalizedStart = start > 0 ? mimeBody.slice(start) : mimeBody;
  const { head, body } = splitHeadersAndBody(normalizedStart);

  // Parse status line (first line of head)
  let firstEol = head.indexOf('\n');
  if (firstEol === -1) {
    firstEol = head.length;
  }
  const firstLineEnd = firstEol > 0 && head.charCodeAt(firstEol - 1) === 13 ? firstEol - 1 : firstEol;
  const statusLine = head.slice(0, firstLineEnd).trim();

  const statusMatch = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:\s+(.*))?$/i.exec(statusLine);
  if (!statusMatch) {
    throw new Error(`Malformed HTTP status line in $batch response part: "${statusLine}"`);
  }

  const status = Number(statusMatch[1]);
  const statusText = (statusMatch[2] ?? '').trim();
  const headers = new Headers();

  let pos = firstEol + 1;
  const headLen = head.length;
  while (pos < headLen) {
    let eol = head.indexOf('\n', pos);
    if (eol === -1) {
      eol = headLen;
    }
    const lineEnd = eol > pos && head.charCodeAt(eol - 1) === 13 ? eol - 1 : eol;
    if (lineEnd > pos) {
      const colonIdx = head.indexOf(':', pos);
      if (colonIdx > pos && colonIdx < lineEnd) {
        const name = head.slice(pos, colonIdx).trim();
        const value = head.slice(colonIdx + 1, lineEnd).trim();
        if (name.length > 0) {
          headers.append(name, value);
        }
      }
    }
    pos = eol + 1;
  }

  const rawContentId = mimeHeaders['content-id'] ?? headers.get('content-id') ?? undefined;
  const contentId = rawContentId !== undefined ? normalizeContentId(rawContentId) : undefined;

  return {
    kind: 'http',
    ...(contentId !== undefined ? { contentId } : {}),
    status,
    statusText,
    headers,
    body,
  };
}

function parseMultipartResponseRecursive(
  contentType: string,
  rawBody: string,
): ParsedResponsePart[] {
  const sections = splitMultipartSections(contentType, rawBody);
  const parts: ParsedResponsePart[] = new Array<ParsedResponsePart>(sections.length);
  const emptyHeaders: Record<string, string> = {};

  for (let i = 0; i < sections.length; i++) {
    const section = sections[i]!;
    if (/^\s*HTTP\/\d+(?:\.\d+)?\s+\d{3}/i.test(section)) {
      parts[i] = parseHttpResponseSection(emptyHeaders, section);
      continue;
    }

    const { head: mimeHead, body: mimeBody } = splitHeadersAndBody(section);
    const mimeHeaders = parseMimeHeaders(mimeHead);
    const partContentType = mimeHeaders['content-type'] ?? '';

    if (extractMediaType(partContentType).startsWith('multipart/')) {
      const subParts = parseMultipartResponseRecursive(partContentType, mimeBody);
      parts[i] = { kind: 'changeset', parts: subParts };
    } else {
      parts[i] = parseHttpResponseSection(mimeHeaders, mimeBody);
    }
  }

  return parts;
}

function flattenParsedHttpParts(parts: readonly ParsedResponsePart[]): ParsedHttpResponsePart[] {
  const result: ParsedHttpResponsePart[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part.kind === 'http') {
      result.push(part);
    } else {
      result.push(...flattenParsedHttpParts(part.parts));
    }
  }
  return result;
}

function getResponseSpecKind(spec: ResponseParseSpec): string {
  return typeof spec === 'string' ? spec : spec.kind;
}

function resolveNextPageBuilder(
  operation: Operation<any, any, any>,
  context: OperationContext,
): NextPageBuilder | undefined {
  if (operation.nextBuilder) {
    return operation.nextBuilder;
  }
  if (getResponseSpecKind(operation.responseSpec) === 'collection') {
    return operation.headers
      ? createNextPageBuilder(context, operation.headers)
      : getDefaultNextPageBuilder(context);
  }
  return undefined;
}

function parseInnerHttpPart(
  part: ParsedHttpResponsePart,
  operation: Operation<any, any, any>,
  context: OperationContext,
): ODataResult<any> {
  if (!(Number.isInteger(part.status) && part.status >= 200 && part.status <= 599)) {
    return {
      ok: false,
      status: part.status,
      statusText: part.statusText,
      headers: part.headers,
      error: {
        message: `Invalid HTTP status ${part.status} in $batch response part`,
        raw: part.body,
      },
    };
  }

  const nextBuilder = resolveNextPageBuilder(operation, context);
  return parseODataResponseFromText(
    part.status,
    part.statusText,
    part.headers,
    part.body,
    operation.responseSpec,
    nextBuilder,
  );
}

function makeBatchError(
  status: number,
  statusText: string,
  headers: Headers,
  message: string,
  raw: unknown,
  code?: string,
): ODataFailure {
  return {
    ok: false,
    status,
    statusText,
    headers,
    error: {
      ...(code !== undefined ? { code } : {}),
      message,
      raw,
    },
  };
}

// ============================================================================
// Result Mapping
// ============================================================================

function isBatchOperationHandle(value: unknown): value is BatchOperation<any, any, any> {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__batchOperation' in value &&
    (value as Record<string, unknown>)['__batchOperation'] === true
  );
}

function isPlainObjectForMap(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Error ||
    value instanceof Map ||
    value instanceof Set ||
    value instanceof Promise
  ) {
    return false;
  }
  return true;
}

function mapShapeWithResults(
  shape: unknown,
  resultsByOp: ReadonlyMap<BatchOperation<any, any, any>, ODataResult<any>>,
): unknown {
  if (isBatchOperationHandle(shape)) {
    const result = resultsByOp.get(shape);
    if (!result) {
      throw new Error(
        `Batch result shape references a BatchOperation ("${shape.id}") that was not queued in this batch`,
      );
    }
    return result;
  }

  if (Array.isArray(shape)) {
    return shape.map((item) => mapShapeWithResults(item, resultsByOp));
  }

  if (!isPlainObjectForMap(shape)) {
    return shape;
  }

  const mapped: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(shape)) {
    mapped[key] = mapShapeWithResults(val, resultsByOp);
  }
  return mapped;
}

// ============================================================================
// Public Batch Entry Points
// ============================================================================

function matchAndParseChangeset(
  plannedEntries: readonly PlannedOperationEntry[],
  parsedPart: ParsedChangesetResponsePart,
  outerResponse: Response,
  context: OperationContext,
): {
  readonly entryResults: Map<PlannedOperationEntry, ODataResult<any>>;
  readonly failure?: ODataFailure;
} {
  const subParts = flattenParsedHttpParts(parsedPart.parts);
  const entryByCid = new Map<string, number>();
  for (let eIdx = 0; eIdx < plannedEntries.length; eIdx++) {
    const cid = plannedEntries[eIdx]!.contentId;
    if (cid !== undefined) {
      entryByCid.set(cid, eIdx);
    }
  }

  const matchedSubParts = new Map<number, ParsedHttpResponsePart>();
  const usedSubPartIndices = new Set<number>();

  // Pass 1: Match by Content-ID when present
  for (let sIdx = 0; sIdx < subParts.length; sIdx++) {
    const subPart = subParts[sIdx]!;
    if (subPart.contentId !== undefined) {
      const eIdx = entryByCid.get(subPart.contentId);
      if (eIdx !== undefined && !matchedSubParts.has(eIdx)) {
        matchedSubParts.set(eIdx, subPart);
        usedSubPartIndices.add(sIdx);
      }
    }
  }

  // Pass 2: Match remaining unmatched parts positionally
  const unmatchedEntries: number[] = [];
  for (let eIdx = 0; eIdx < plannedEntries.length; eIdx++) {
    if (!matchedSubParts.has(eIdx)) {
      unmatchedEntries.push(eIdx);
    }
  }
  const unmatchedSubParts: ParsedHttpResponsePart[] = [];
  for (let sIdx = 0; sIdx < subParts.length; sIdx++) {
    if (!usedSubPartIndices.has(sIdx)) {
      unmatchedSubParts.push(subParts[sIdx]!);
    }
  }
  const pairCount = Math.min(unmatchedEntries.length, unmatchedSubParts.length);
  for (let k = 0; k < pairCount; k++) {
    matchedSubParts.set(unmatchedEntries[k]!, unmatchedSubParts[k]!);
  }

  // Pass 3: Parse matched changeset operations and capture first changeset failure
  const entryResults = new Map<PlannedOperationEntry, ODataResult<any>>();
  let changesetFailure: ODataFailure | undefined;

  for (let eIdx = 0; eIdx < plannedEntries.length; eIdx++) {
    const entry = plannedEntries[eIdx]!;
    const subPart = matchedSubParts.get(eIdx);
    if (!subPart) {
      continue;
    }
    const opResult = parseInnerHttpPart(subPart, entry.operation, context);
    if (!opResult.ok && !changesetFailure) {
      changesetFailure = opResult;
    }
    entryResults.set(entry, opResult);
  }

  // Pass 4: Propagate atomic failure (or missing-part error) to any unmatched changeset entries
  for (let eIdx = 0; eIdx < plannedEntries.length; eIdx++) {
    const entry = plannedEntries[eIdx]!;
    if (entryResults.has(entry)) {
      continue;
    }
    entryResults.set(
      entry,
      changesetFailure ??
        makeBatchError(
          outerResponse.status,
          outerResponse.statusText,
          outerResponse.headers,
          `Missing response part in changeset for Content-ID ${entry.contentId ?? 'unknown'}`,
          null,
          'MISSING_CHANGESET_PART',
        ),
    );
  }

  return {
    entryResults,
    ...(changesetFailure ? { failure: changesetFailure } : {}),
  };
}

function consolidateQueuedResults(
  queued: readonly InternalQueuedItem[],
  entryResults: ReadonlyMap<PlannedOperationEntry, ODataResult<any>>,
  outerResponse: Response,
): Map<BatchOperation<any, any, any>, ODataResult<any>> {
  const primaryResultsByIndex = new Map<number, ODataResult<any>>();
  const followUpsByIndex = new Map<number, ODataResult<any>[]>();

  for (const [entry, res] of entryResults.entries()) {
    if (!entry.isFollowUp) {
      primaryResultsByIndex.set(entry.primaryIndex, res);
      continue;
    }
    const list = followUpsByIndex.get(entry.primaryIndex);
    if (list) {
      list.push(res);
    } else {
      followUpsByIndex.set(entry.primaryIndex, [res]);
    }
  }

  const finalResultsByOp = new Map<BatchOperation<any, any, any>, ODataResult<any>>();
  for (const item of queued) {
    let resolved = primaryResultsByIndex.get(item.primaryIndex);
    if (!resolved) {
      resolved = makeBatchError(
        outerResponse.status,
        outerResponse.statusText,
        outerResponse.headers,
        `Missing result for batch operation "${item.id}"`,
        null,
        'MISSING_BATCH_PART',
      );
    } else if (resolved.ok) {
      const followUpResults = followUpsByIndex.get(item.primaryIndex);
      if (followUpResults) {
        for (const followUpRes of followUpResults) {
          if (!followUpRes.ok) {
            resolved = followUpRes;
            break;
          }
        }
      }
    }
    finalResultsByOp.set(item.batchOperation, resolved);
  }

  return finalResultsByOp;
}

async function parseOuterBatchResponse<TShape>(
  response: Response,
  plannedParts: readonly PlannedTopLevelPart[],
  queued: readonly InternalQueuedItem[],
  shape: TShape,
  context: OperationContext,
): Promise<ODataResult<ResolveBatchOutput<TShape>>> {
  // Check outer !response.ok FIRST (never return ok:true or empty results on batch error)
  if (!response.ok) {
    if (response.status === 304) {
      return makeBatchError(
        response.status,
        response.statusText,
        response.headers,
        response.statusText || 'HTTP 304',
        '',
      );
    }
    return (await parseODataResponse(response, 'void')) as ODataFailure;
  }

  const outerContentType = response.headers.get('content-type') ?? '';
  const isNullOuterStatus =
    response.status === 204 ||
    response.status === 304 ||
    response.status === 101 ||
    response.status === 205;
  const rawText = isNullOuterStatus ? '' : await response.text();

  let parsedTopParts: ParsedResponsePart[];
  if (plannedParts.length === 0 && (isNullOuterStatus || rawText.trim().length === 0)) {
    parsedTopParts = [];
  } else if (!outerContentType) {
    return makeBatchError(
      response.status,
      response.statusText,
      response.headers,
      'Missing Content-Type header in $batch response',
      rawText,
    );
  } else {
    try {
      parsedTopParts = parseMultipartResponseRecursive(outerContentType, rawText);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return makeBatchError(
        response.status,
        response.statusText,
        response.headers,
        `Failed to parse $batch multipart response: ${message}`,
        rawText,
      );
    }
  }

  const entryResults = new Map<PlannedOperationEntry, ODataResult<any>>();
  let firstFailure: ODataFailure | undefined;

  for (let i = 0; i < plannedParts.length; i++) {
    const planned = plannedParts[i]!;
    const parsed = parsedTopParts[i];

    if (!parsed) {
      const missingFailure = firstFailure
        ? makeBatchError(
            firstFailure.status,
            firstFailure.statusText,
            firstFailure.headers,
            `Batch execution stopped after earlier failure: ${firstFailure.error.message}`,
            firstFailure.error.raw,
            'BATCH_ABORTED',
          )
        : makeBatchError(
            response.status,
            response.statusText,
            response.headers,
            `Missing response part #${i + 1} in $batch response`,
            null,
            'MISSING_BATCH_PART',
          );

      if (planned.kind === 'request') {
        entryResults.set(planned.entry, missingFailure);
      } else {
        for (const entry of planned.entries) {
          entryResults.set(entry, missingFailure);
        }
      }
      continue;
    }

    if (planned.kind === 'request') {
      if (parsed.kind === 'http') {
        const parsedOpResult = parseInnerHttpPart(parsed, planned.entry.operation, context);
        if (!parsedOpResult.ok && !firstFailure) {
          firstFailure = parsedOpResult;
        }
        entryResults.set(planned.entry, parsedOpResult);
      } else {
        const mismatch = makeBatchError(
          response.status,
          response.statusText,
          response.headers,
          `Expected application/http response for batch request #${i + 1}, received multipart/mixed`,
          rawText,
        );
        if (!firstFailure) {
          firstFailure = mismatch;
        }
        entryResults.set(planned.entry, mismatch);
      }
      continue;
    }

    if (parsed.kind === 'http') {
      if (planned.entries.length === 1) {
        const singleEntry = planned.entries[0]!;
        const singleRes = parseInnerHttpPart(parsed, singleEntry.operation, context);
        if (!singleRes.ok && !firstFailure) {
          firstFailure = singleRes;
        }
        entryResults.set(singleEntry, singleRes);
      } else {
        const dummyParse = parseInnerHttpPart(
          parsed,
          {
            method: 'POST',
            path: '$batch',
            responseSpec: 'void',
            requiresChangeset: true,
          },
          context,
        );
        const csFailure = !dummyParse.ok
          ? dummyParse
          : makeBatchError(
              parsed.status,
              parsed.statusText,
              parsed.headers,
              `Expected multipart/mixed changeset response for ${planned.entries.length} operations, received single HTTP ${parsed.status}`,
              parsed.body,
            );
        if (!firstFailure) {
          firstFailure = csFailure;
        }
        for (const entry of planned.entries) {
          entryResults.set(entry, csFailure);
        }
      }
      continue;
    }

    const csParsed = matchAndParseChangeset(planned.entries, parsed, response, context);
    for (const [entry, res] of csParsed.entryResults.entries()) {
      entryResults.set(entry, res);
    }
    if (csParsed.failure && !firstFailure) {
      firstFailure = csParsed.failure;
    }
  }

  const finalResultsByOp = consolidateQueuedResults(queued, entryResults, response);
  const mappedData = mapShapeWithResults(shape, finalResultsByOp) as ResolveBatchOutput<TShape>;

  const headerEtag = response.headers.get('etag') ?? undefined;
  const headerId =
    response.headers.get('odata-entityid') ?? response.headers.get('location') ?? undefined;
  const meta: ODataMeta = {
    ...(headerEtag !== undefined ? { etag: headerEtag } : {}),
    ...(headerId !== undefined ? { id: headerId } : {}),
    raw: {},
  };

  return {
    ok: true,
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
    data: mappedData,
    meta,
  };
}

/**
 * Prepares a `$batch` execution plan: invokes `callback(b)`, builds the multipart `Request`,
 * tracks queued operations with serialization-time `Content-ID`s, and returns response parsing
 * and result mapping hooks.
 */
export function prepareBatch<TModel extends ServiceModel, TShape>(
  schema: TypedSchema<TModel>,
  context: OperationContext,
  callback: (b: BatchBuilder<TModel>) => TShape,
  options?: BatchOptions,
): PreparedBatch<TShape> {
  const executor = new BatchExecutor(context);
  const root = createResourceRoot<TModel, 'batch'>(schema, executor);

  const builder: BatchBuilder<TModel> = {
    ...root,
    ref: <TEntityName extends string>(
      op: BatchOperation<any, TEntityName, any> &
        ([TEntityName] extends [never] ? never : unknown),
    ): BatchRef<TEntityName> => executor.createRef(op),
    changeset: <T>(fn: () => T): T => executor.runInChangeset(fn),
  };

  const shape = callback(builder);
  const queued = executor.getQueuedItems();
  const plannedParts = groupQueuedItems(queued);

  const batchBoundary = createBoundary('batch');
  const body = buildBatchMultipartBody(plannedParts, executor, context, batchBoundary);

  const prefer = buildPreferHeader(options?.prefer);
  const outerHeaders = mergeRequestHeaders(
    { Accept: 'multipart/mixed' },
    context.dialect.defaultHeaders,
    context.defaultHeaders,
    prefer ? { Prefer: prefer } : undefined,
    options?.headers,
    { 'Content-Type': `multipart/mixed; boundary=${batchBoundary}` },
  );

  const batchUrl = normalizePath(context.baseUrl, '$batch');
  const requestInit: RequestInit = {
    method: 'POST',
    headers: outerHeaders,
    body,
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  };
  const request = new Request(batchUrl, requestInit);

  const primaryToContentId = new Map<number, string>();
  for (const part of plannedParts) {
    if (part.kind === 'changeset') {
      for (const entry of part.entries) {
        if (!entry.isFollowUp && entry.contentId !== undefined) {
          primaryToContentId.set(entry.primaryIndex, entry.contentId);
        }
      }
    }
  }

  const operations: QueuedBatchItem[] = queued.map((item) => {
    const cid = primaryToContentId.get(item.primaryIndex);
    return {
      id: item.id,
      batchOperation: item.batchOperation,
      operation: item.operation,
      ...(item.changesetGroupId !== undefined ? { changesetGroupId: item.changesetGroupId } : {}),
      ...(cid !== undefined ? { contentId: cid } : {}),
    };
  });

  const mapResult = (
    data: TShape,
    results: readonly ODataResult<any>[],
  ): ResolveBatchOutput<TShape> => {
    const resultsByOp = new Map<BatchOperation<any, any, any>, ODataResult<any>>();
    for (let i = 0; i < queued.length; i++) {
      const item = queued[i]!;
      const res = results[i];
      if (res !== undefined) {
        resultsByOp.set(item.batchOperation, res);
      }
    }
    return mapShapeWithResults(data, resultsByOp) as ResolveBatchOutput<TShape>;
  };

  const parseResponse = (
    response: Response,
  ): Promise<ODataResult<ResolveBatchOutput<TShape>>> =>
    parseOuterBatchResponse(response, plannedParts, queued, shape, context);

  return {
    request,
    operations,
    shape,
    parseResponse,
    mapResult,
  };
}

/**
 * Builds an inspectable OData `$batch` Web Fetch `Request` without executing it over the transport.
 */
export function buildBatchRequest<TModel extends ServiceModel, TShape>(
  schema: TypedSchema<TModel>,
  context: OperationContext,
  callback: (b: BatchBuilder<TModel>) => TShape,
  options?: BatchOptions,
): Request {
  return prepareBatch(schema, context, callback, options).request;
}

/**
 * Executes a typed OData `$batch` request via `context.transport`, recursively parsing
 * multipart and nested changeset sub-responses into strongly typed `ODataResult` shapes.
 */
export async function executeBatch<TModel extends ServiceModel, TShape>(
  schema: TypedSchema<TModel>,
  context: OperationContext,
  callback: (b: BatchBuilder<TModel>) => TShape,
  options?: BatchOptions,
): Promise<ODataResult<ResolveBatchOutput<TShape>>> {
  const prepared = prepareBatch(schema, context, callback, options);
  const response = await context.transport(prepared.request);
  return prepared.parseResponse(response);
}
