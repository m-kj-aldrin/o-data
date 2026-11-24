import { assertBodyAllowed } from './mock-transport.js';

/**
 * Multipart request parser and Fetch-compliant multipart response builders
 * for OData $batch testing.
 */

export interface ParsedBatchHttpRequestPart {
  readonly kind: 'request';
  readonly contentId?: string;
  readonly mimeHeaders: Record<string, string>;
  readonly method: string;
  readonly url: string;
  readonly httpVersion: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

export interface ParsedBatchChangesetPart {
  readonly kind: 'changeset';
  readonly boundary: string;
  readonly contentType: string;
  readonly mimeHeaders: Record<string, string>;
  readonly parts: readonly ParsedBatchHttpRequestPart[];
}

export type ParsedBatchPart = ParsedBatchHttpRequestPart | ParsedBatchChangesetPart;

export interface ParsedMultipartBatchRequest {
  readonly boundary: string;
  readonly contentType: string;
  readonly parts: readonly ParsedBatchPart[];
}

export interface MultipartHttpResponsePart {
  readonly kind?: 'response';
  readonly status: number;
  readonly statusText?: string;
  readonly headers?: HeadersInit;
  readonly body?: unknown;
  readonly contentId?: string;
}

export interface MultipartChangesetResponsePart {
  readonly kind: 'changeset';
  readonly boundary?: string;
  readonly quoteBoundary?: boolean;
  readonly contentTypePrefix?: string;
  readonly boundaryParamName?: string;
  readonly parts: readonly MultipartHttpResponsePart[];
}

export type MultipartBatchResponseItem =
  | MultipartHttpResponsePart
  | MultipartChangesetResponsePart;

export interface MultipartResponseOptions {
  readonly boundary?: string;
  readonly quoteBoundary?: boolean;
  readonly status?: number;
  readonly statusText?: string;
  readonly headers?: HeadersInit;
  readonly contentTypePrefix?: string;
  readonly boundaryParamName?: string;
  readonly lineEnding?: '\r\n' | '\n';
}

const DEFAULT_STATUS_TEXT: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  304: 'Not Modified',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  412: 'Precondition Failed',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitContentTypeParams(headerValue: string): string[] {
  const segments: string[] = [];
  let current = '';
  let inQuotes = false;
  let escaped = false;

  for (let i = 0; i < headerValue.length; i++) {
    const ch = headerValue[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === ';' && !inQuotes) {
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }

  segments.push(current);
  return segments;
}

export function extractMultipartBoundary(contentType: string): string {
  const segments = splitContentTypeParams(contentType);
  const mediaType = (segments[0] ?? '').trim().toLowerCase();
  if (!mediaType.startsWith('multipart/')) {
    throw new Error(`Expected multipart/* Content-Type, got "${contentType}"`);
  }

  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i]!.trim();
    if (!segment) continue;
    const eqIndex = segment.indexOf('=');
    if (eqIndex <= 0) continue;

    const paramName = segment.slice(0, eqIndex).trim().toLowerCase();
    if (paramName !== 'boundary') continue;

    let rawValue = segment.slice(eqIndex + 1).trim();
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
  if (text.startsWith('\r\n', index)) {
    return index + 2;
  }
  if (text.startsWith('\n', index)) {
    return index + 1;
  }
  return index;
}

export function splitMultipartSections(
  contentType: string,
  rawBody: string
): { boundary: string; sections: string[] } {
  const boundary = extractMultipartBoundary(contentType);
  const boundaryRegex = new RegExp(
    `(^|\\r?\\n)--${escapeRegExp(boundary)}(--)?[ \\t]*(?=\\r?\\n|$)`,
    'g'
  );

  const sections: string[] = [];
  let sawOpening = false;
  let sawClosing = false;
  let partStart = 0;

  let match: RegExpExecArray | null;
  while ((match = boundaryRegex.exec(rawBody)) !== null) {
    const isClosing = match[2] === '--';

    if (!sawOpening) {
      if (isClosing) {
        throw new Error(`Unexpected closing multipart boundary --${boundary}-- before opening boundary`);
      }
      sawOpening = true;
      partStart = skipSingleLineBreak(rawBody, match.index + match[0].length);
      continue;
    }

    sections.push(rawBody.slice(partStart, Math.max(partStart, match.index)));

    if (isClosing) {
      sawClosing = true;
      break;
    }

    partStart = skipSingleLineBreak(rawBody, match.index + match[0].length);
  }

  if (!sawOpening) {
    throw new Error(`Missing opening multipart boundary --${boundary}`);
  }
  if (!sawClosing) {
    throw new Error(`Missing closing multipart boundary --${boundary}--`);
  }

  return { boundary, sections };
}

function splitHeadersAndBody(raw: string): { head: string; body: string } {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) {
    return { head: raw, body: '' };
  }
  return {
    head: raw.slice(0, match.index),
    body: raw.slice(match.index + match[0].length),
  };
}

function parseHeaders(lines: readonly string[]): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of lines) {
    if (!line) continue;
    const colonIndex = line.indexOf(':');
    if (colonIndex <= 0) {
      throw new Error(`Malformed MIME/HTTP header line: "${line}"`);
    }
    const name = line.slice(0, colonIndex).trim().toLowerCase();
    const value = line.slice(colonIndex + 1).trim();
    const existing = headers[name];
    headers[name] = existing !== undefined ? `${existing}, ${value}` : value;
  }
  return headers;
}

function parseHttpRequestSection(
  mimeHeaders: Record<string, string>,
  mimeBody: string
): ParsedBatchHttpRequestPart {
  const { head, body } = splitHeadersAndBody(mimeBody);
  const lines = head.split(/\r?\n/).filter((line, index) => index === 0 || line.length > 0);
  const requestLine = (lines[0] ?? '').trim();
  const reqMatch = /^([A-Z]+)\s+(\S+)(?:\s+(HTTP\/\d+\.\d+))?$/i.exec(requestLine);
  if (!reqMatch) {
    throw new Error(`Malformed HTTP request line in multipart part: "${requestLine}"`);
  }

  const method = reqMatch[1]!.toUpperCase();
  const url = reqMatch[2]!;
  const httpVersion = reqMatch[3] ?? 'HTTP/1.1';
  const headers = parseHeaders(lines.slice(1));
  const contentId = mimeHeaders['content-id'];

  return {
    kind: 'request',
    ...(contentId !== undefined ? { contentId } : {}),
    mimeHeaders,
    method,
    url,
    httpVersion,
    headers,
    body,
  };
}

export function parseMultipartBatchBody(
  contentType: string,
  rawBody: string
): ParsedMultipartBatchRequest {
  const { boundary, sections } = splitMultipartSections(contentType, rawBody);
  const parts: ParsedBatchPart[] = [];

  for (const section of sections) {
    const { head: mimeHead, body: mimeBody } = splitHeadersAndBody(section);
    const mimeHeaders = parseHeaders(mimeHead.split(/\r?\n/));
    const partContentType = mimeHeaders['content-type'] ?? '';

    if (partContentType.trim().toLowerCase().startsWith('multipart/mixed')) {
      const nested = splitMultipartSections(partContentType, mimeBody);
      const nestedParts: ParsedBatchHttpRequestPart[] = [];

      for (const nestedSection of nested.sections) {
        const { head: nestedMimeHead, body: nestedMimeBody } = splitHeadersAndBody(nestedSection);
        const nestedMimeHeaders = parseHeaders(nestedMimeHead.split(/\r?\n/));
        const nestedContentType = (nestedMimeHeaders['content-type'] ?? '').trim().toLowerCase();
        if (nestedContentType.startsWith('multipart/')) {
          throw new Error('Nested changesets inside changesets are not allowed in OData $batch');
        }
        nestedParts.push(parseHttpRequestSection(nestedMimeHeaders, nestedMimeBody));
      }

      parts.push({
        kind: 'changeset',
        boundary: nested.boundary,
        contentType: partContentType,
        mimeHeaders,
        parts: nestedParts,
      });
    } else {
      parts.push(parseHttpRequestSection(mimeHeaders, mimeBody));
    }
  }

  return {
    boundary,
    contentType,
    parts,
  };
}

export async function parseMultipartBatchRequest(
  request: Request
): Promise<ParsedMultipartBatchRequest> {
  const contentType = request.headers.get('content-type');
  if (!contentType) {
    throw new Error('Multipart $batch Request is missing Content-Type header');
  }
  const rawBody = await request.clone().text();
  return parseMultipartBatchBody(contentType, rawBody);
}

export function httpResponsePart(
  status: number,
  body?: unknown,
  init?: {
    readonly statusText?: string;
    readonly headers?: HeadersInit;
    readonly contentId?: string;
  }
): MultipartHttpResponsePart {
  return {
    kind: 'response',
    status,
    ...(init?.statusText !== undefined ? { statusText: init.statusText } : {}),
    ...(init?.headers !== undefined ? { headers: init.headers } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(init?.contentId !== undefined ? { contentId: init.contentId } : {}),
  };
}

export function changesetResponsePart(
  parts: readonly MultipartHttpResponsePart[],
  options?: {
    readonly boundary?: string;
    readonly quoteBoundary?: boolean;
    readonly contentTypePrefix?: string;
    readonly boundaryParamName?: string;
  }
): MultipartChangesetResponsePart {
  return {
    kind: 'changeset',
    parts,
    ...(options?.boundary !== undefined ? { boundary: options.boundary } : {}),
    ...(options?.quoteBoundary !== undefined ? { quoteBoundary: options.quoteBoundary } : {}),
    ...(options?.contentTypePrefix !== undefined
      ? { contentTypePrefix: options.contentTypePrefix }
      : {}),
    ...(options?.boundaryParamName !== undefined
      ? { boundaryParamName: options.boundaryParamName }
      : {}),
  };
}

function formatMultipartContentType(
  prefix: string,
  paramName: string,
  boundary: string,
  quoteBoundary: boolean
): string {
  const boundaryToken = quoteBoundary ? `"${boundary}"` : boundary;
  return `${prefix}; ${paramName}=${boundaryToken}`;
}

function serializeHttpResponsePart(
  part: MultipartHttpResponsePart,
  eol: '\r\n' | '\n'
): string {
  const headers = new Headers(part.headers);
  let bodyText = '';

  if (part.body !== undefined && part.body !== null) {
    assertBodyAllowed(part.status, 'multipartBatchResponse inner part');
    if (typeof part.body === 'string') {
      bodyText = part.body;
    } else {
      bodyText = JSON.stringify(part.body);
      if (!headers.has('content-type')) {
        headers.set('content-type', 'application/json');
      }
    }
  }

  const mimeLines = [
    'Content-Type: application/http',
    'Content-Transfer-Encoding: binary',
  ];
  if (part.contentId !== undefined) {
    mimeLines.push(`Content-ID: ${part.contentId}`);
  }

  const statusText = part.statusText ?? DEFAULT_STATUS_TEXT[part.status] ?? '';
  const statusLine = statusText ? `HTTP/1.1 ${part.status} ${statusText}` : `HTTP/1.1 ${part.status}`;
  const httpHeaderLines: string[] = [];
  headers.forEach((value, key) => {
    httpHeaderLines.push(`${key}: ${value}`);
  });

  const httpSection = [statusLine, ...httpHeaderLines, '', bodyText].join(eol);
  return [...mimeLines, '', httpSection].join(eol);
}

function wrapMultipartSections(
  boundary: string,
  serializedSections: readonly string[],
  eol: '\r\n' | '\n'
): string {
  const chunks: string[] = [];
  for (const section of serializedSections) {
    chunks.push(`--${boundary}${eol}${section}${eol}`);
  }
  chunks.push(`--${boundary}--${eol}`);
  return chunks.join('');
}

function isChangesetResponsePart(
  item: MultipartBatchResponseItem
): item is MultipartChangesetResponsePart {
  return item.kind === 'changeset';
}

export function buildMultipartBatchBody(
  items: readonly MultipartBatchResponseItem[],
  options?: MultipartResponseOptions
): { readonly contentType: string; readonly body: string } {
  const eol = options?.lineEnding ?? '\r\n';
  const boundary = options?.boundary ?? 'batchresponse_0001';
  const quoteBoundary = options?.quoteBoundary ?? false;
  const contentTypePrefix = options?.contentTypePrefix ?? 'multipart/mixed';
  const boundaryParamName = options?.boundaryParamName ?? 'boundary';

  const contentType = formatMultipartContentType(
    contentTypePrefix,
    boundaryParamName,
    boundary,
    quoteBoundary
  );

  let changesetCounter = 0;
  const serializedTopLevel: string[] = [];

  for (const item of items) {
    if (isChangesetResponsePart(item)) {
      changesetCounter += 1;
      const csBoundary = item.boundary ?? `changesetresponse_${String(changesetCounter).padStart(4, '0')}`;
      const csContentType = formatMultipartContentType(
        item.contentTypePrefix ?? 'multipart/mixed',
        item.boundaryParamName ?? 'boundary',
        csBoundary,
        item.quoteBoundary ?? quoteBoundary
      );
      const nestedSections = item.parts.map((part) => serializeHttpResponsePart(part, eol));
      const nestedBody = wrapMultipartSections(csBoundary, nestedSections, eol);
      serializedTopLevel.push(`Content-Type: ${csContentType}${eol}${eol}${nestedBody}`);
    } else {
      serializedTopLevel.push(serializeHttpResponsePart(item, eol));
    }
  }

  return {
    contentType,
    body: wrapMultipartSections(boundary, serializedTopLevel, eol),
  };
}

export function multipartBatchResponse(
  items: readonly MultipartBatchResponseItem[],
  options?: MultipartResponseOptions
): Response {
  const status = options?.status ?? 200;
  assertBodyAllowed(status, 'multipartBatchResponse');

  const { contentType, body } = buildMultipartBatchBody(items, options);
  const headers = new Headers(options?.headers);
  if (!headers.has('content-type')) {
    headers.set('content-type', contentType);
  }

  return new Response(body, {
    status,
    ...(options?.statusText !== undefined ? { statusText: options.statusText } : {}),
    headers,
  });
}
