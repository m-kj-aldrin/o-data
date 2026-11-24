/**
 * Fetch-spec-compliant mock transport and HTTP response helpers for tests.
 */

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

export function isNullBodyStatus(status: number): boolean {
  return NULL_BODY_STATUSES.has(status);
}

export function assertBodyAllowed(status: number, context: string): void {
  if (NULL_BODY_STATUSES.has(status)) {
    throw new TypeError(`${context}: Fetch spec forbids response body on status ${status}`);
  }
}

function resolveResponseInit(
  init?: ResponseInit | number,
  defaultStatus = 200
): { status: number; init: ResponseInit } {
  if (typeof init === 'number') {
    return { status: init, init: { status: init } };
  }
  const resolved = init ?? {};
  return {
    status: resolved.status ?? defaultStatus,
    init: resolved,
  };
}

export function jsonResponse(data: unknown, init?: ResponseInit | number): Response {
  const { status, init: resolvedInit } = resolveResponseInit(init, 200);
  assertBodyAllowed(status, 'jsonResponse');

  const headers = new Headers(resolvedInit.headers);
  if (!headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }

  return new Response(JSON.stringify(data), {
    ...resolvedInit,
    status,
    headers,
  });
}

export function noContentResponse(init?: ResponseInit | number): Response {
  const { status, init: resolvedInit } = resolveResponseInit(init, 204);
  return new Response(null, {
    ...resolvedInit,
    status,
  });
}

export function textErrorResponse(text: string, init?: ResponseInit | number): Response {
  const { status, init: resolvedInit } = resolveResponseInit(init, 500);
  assertBodyAllowed(status, 'textErrorResponse');

  const headers = new Headers(resolvedInit.headers);
  if (!headers.has('content-type')) {
    headers.set('content-type', 'text/plain; charset=utf-8');
  }

  return new Response(text, {
    ...resolvedInit,
    status,
    headers,
  });
}

export function htmlErrorResponse(html: string, init?: ResponseInit | number): Response {
  const { status, init: resolvedInit } = resolveResponseInit(init, 500);
  assertBodyAllowed(status, 'htmlErrorResponse');

  const headers = new Headers(resolvedInit.headers);
  if (!headers.has('content-type')) {
    headers.set('content-type', 'text/html; charset=utf-8');
  }

  return new Response(html, {
    ...resolvedInit,
    status,
    headers,
  });
}

export interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly rawHeaders: Headers;
  readonly body: string;
  readonly hasBody: boolean;
  readonly signal: AbortSignal;
  readonly request: Request;
}

export type MockResponseHandler = (
  request: Request,
  recorded: RecordedRequest
) => Response | Promise<Response>;

export type MockQueueItem = Response | MockResponseHandler;

function createAbortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
}

async function recordRequest(request: Request): Promise<RecordedRequest> {
  const hasBody = request.body !== null;
  const body = hasBody ? await request.clone().text() : '';
  const headers: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  return {
    method: request.method,
    url: request.url,
    headers,
    rawHeaders: new Headers(request.headers),
    body,
    hasBody,
    signal: request.signal,
    request,
  };
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(createAbortReason(signal));
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(createAbortReason(signal));
    };

    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      }
    );
  });
}

export class MockTransport {
  #requests: RecordedRequest[] = [];
  #queue: MockQueueItem[] = [];
  #handler: MockResponseHandler | undefined;

  constructor(initial?: MockQueueItem | readonly MockQueueItem[]) {
    if (typeof initial === 'function') {
      this.#handler = initial;
    } else if (initial instanceof Response) {
      this.#queue.push(initial);
    } else if (initial !== undefined) {
      this.#queue.push(...initial);
    }
  }

  readonly fetch = async (
    input: Request | URL | string,
    init?: RequestInit
  ): Promise<Response> => {
    const request =
      input instanceof Request
        ? init !== undefined
          ? new Request(input, init)
          : input
        : new Request(input, init);

    const recorded = await recordRequest(request);
    this.#requests.push(recorded);

    if (request.signal.aborted) {
      throw createAbortReason(request.signal);
    }

    const next = this.#queue.shift();
    if (next !== undefined) {
      if (typeof next === 'function') {
        return raceWithAbort(Promise.resolve(next(request, recorded)), request.signal);
      }
      return next;
    }

    if (this.#handler !== undefined) {
      return raceWithAbort(Promise.resolve(this.#handler(request, recorded)), request.signal);
    }

    throw new Error(
      `MockTransport: no queued response or handler for ${recorded.method} ${recorded.url}`
    );
  };

  enqueue(...items: MockQueueItem[]): this {
    this.#queue.push(...items);
    return this;
  }

  enqueueJson(data: unknown, init?: ResponseInit | number): this {
    return this.enqueue(jsonResponse(data, init));
  }

  enqueueNoContent(init?: ResponseInit | number): this {
    return this.enqueue(noContentResponse(init));
  }

  setHandler(handler: MockResponseHandler | undefined): this {
    this.#handler = handler;
    return this;
  }

  get requests(): readonly RecordedRequest[] {
    return this.#requests;
  }

  lastRequest(): RecordedRequest | undefined {
    return this.#requests[this.#requests.length - 1];
  }

  clearRequests(): void {
    this.#requests = [];
  }

  reset(): void {
    this.#requests = [];
    this.#queue = [];
    this.#handler = undefined;
  }
}
