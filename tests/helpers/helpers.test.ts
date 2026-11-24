import { describe, expect, it } from 'bun:test';
import {
  MockTransport,
  htmlErrorResponse,
  jsonResponse,
  noContentResponse,
  textErrorResponse,
} from './mock-transport.js';
import {
  buildMultipartBatchBody,
  changesetResponsePart,
  extractMultipartBoundary,
  httpResponsePart,
  multipartBatchResponse,
  parseMultipartBatchBody,
  parseMultipartBatchRequest,
  splitMultipartSections,
} from './multipart.js';
import {
  expectType,
  type AssertEqual,
  type AssertExtends,
  type AssertNotEqual,
  type Expect,
  type ExpectFalse,
  type IsNever,
} from './type-assert.js';

// ============================================================================
// Compile-time type assertion tests
// ============================================================================

type _t1 = Expect<AssertEqual<string, string>>;
type _t2 = ExpectFalse<AssertEqual<string, number>>;
type _t3 = ExpectFalse<AssertEqual<any, unknown>>;
type _t4 = ExpectFalse<AssertEqual<{ a: string }, { readonly a: string }>>;
type _t5 = ExpectFalse<AssertEqual<{ a?: string }, { a: string | undefined }>>;
type _t6 = Expect<AssertNotEqual<string, number>>;

type _n1 = Expect<IsNever<never>>;
type _n2 = ExpectFalse<IsNever<any>>;
type _n3 = ExpectFalse<IsNever<unknown>>;
type _n4 = ExpectFalse<IsNever<void>>;

type _e1 = Expect<AssertExtends<'a', 'a' | 'b'>>;
type _e2 = ExpectFalse<AssertExtends<'a' | 'b', 'a'>>;
type _e3 = Expect<AssertExtends<never, string>>;

// @ts-expect-error Expect must reject false
type _failExpect = Expect<AssertEqual<string, number>>;
// @ts-expect-error ExpectFalse must reject true
type _failExpectFalse = ExpectFalse<AssertEqual<string, string>>;

// ============================================================================
// Runtime tests
// ============================================================================

describe('type-assert runtime witness', () => {
  it('accepts matching types via expectType', () => {
    const value: { readonly id: number } = { id: 1 };
    expectType<{ readonly id: number }>(value);
    expect(value.id).toBe(1);
  });
});

describe('response builder helpers (Fetch compliance)', () => {
  it('builds jsonResponse with application/json and preserves custom status/headers', async () => {
    const res = jsonResponse({ value: [1, 2] }, { status: 201, headers: { 'OData-EntityId': 'items(1)' } });
    expect(res.status).toBe(201);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('odata-entityid')).toBe('items(1)');
    expect(await res.json()).toEqual({ value: [1, 2] });
  });

  it('respects explicit Content-Type header in jsonResponse', () => {
    const res = jsonResponse({ ok: true }, { headers: { 'Content-Type': 'application/json; odata.metadata=minimal' } });
    expect(res.headers.get('content-type')).toBe('application/json; odata.metadata=minimal');
  });

  it('builds Fetch-compliant null-body responses on 204 and 304', () => {
    const r204 = noContentResponse({ headers: { 'OData-EntityId': 'contacts(42)' } });
    expect(r204.status).toBe(204);
    expect(r204.body).toBeNull();
    expect(r204.headers.get('odata-entityid')).toBe('contacts(42)');

    const r304 = noContentResponse(304);
    expect(r304.status).toBe(304);
    expect(r304.body).toBeNull();
  });

  it('rejects bodies on null-body statuses (204, 304, 101, 205)', () => {
    for (const status of [101, 204, 205, 304]) {
      expect(() => jsonResponse({}, status)).toThrow(TypeError);
      expect(() => textErrorResponse('err', status)).toThrow(TypeError);
      expect(() => htmlErrorResponse('<p>err</p>', status)).toThrow(TypeError);
    }
  });

  it('builds textErrorResponse and htmlErrorResponse', async () => {
    const textRes = textErrorResponse('Unauthorized', 401);
    expect(textRes.status).toBe(401);
    expect(textRes.headers.get('content-type')).toContain('text/plain');
    expect(await textRes.text()).toBe('Unauthorized');

    const htmlRes = htmlErrorResponse('<h1>Bad Gateway</h1>', 502);
    expect(htmlRes.status).toBe(502);
    expect(htmlRes.headers.get('content-type')).toContain('text/html');
    expect(await htmlRes.text()).toBe('<h1>Bad Gateway</h1>');
  });
});

describe('MockTransport', () => {
  it('records request details and serves queued responses then fallback handler', async () => {
    const mock = new MockTransport();
    mock
      .enqueueJson({ id: 1 })
      .enqueueNoContent({ headers: { 'OData-EntityId': 'items(1)' } })
      .setHandler(async (req, recorded) => {
        // Handler can still read original Request body because MockTransport clones when recording
        const handlerReadBody = await req.text();
        expect(handlerReadBody).toBe(recorded.body);
        return jsonResponse({ echo: JSON.parse(handlerReadBody) });
      });

    const r1 = await mock.fetch(new Request('https://api.example.com/items', { method: 'GET', headers: { Accept: 'application/json' } }));
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({ id: 1 });

    const r2 = await mock.fetch(new Request('https://api.example.com/items(1)', { method: 'DELETE' }));
    expect(r2.status).toBe(204);
    expect(r2.body).toBeNull();

    const r3 = await mock.fetch(
      new Request('https://api.example.com/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Ada' }),
      })
    );
    expect(await r3.json()).toEqual({ echo: { name: 'Ada' } });

    expect(mock.requests).toHaveLength(3);
    expect(mock.requests[0]?.method).toBe('GET');
    expect(mock.requests[0]?.headers['accept']).toBe('application/json');
    expect(mock.requests[0]?.hasBody).toBe(false);
    expect(mock.requests[0]?.body).toBe('');

    const last = mock.lastRequest();
    expect(last?.method).toBe('POST');
    expect(last?.hasBody).toBe(true);
    expect(last?.body).toBe('{"name":"Ada"}');
    expect(last?.rawHeaders.get('Content-Type')).toBe('application/json');
  });

  it('throws when no queued response or handler exists', async () => {
    const mock = new MockTransport();
    await expect(mock.fetch('https://api.example.com/missing')).rejects.toThrow(
      'MockTransport: no queued response or handler for GET https://api.example.com/missing'
    );
  });

  it('handles pre-aborted and mid-flight aborted AbortSignal', async () => {
    const mock = new MockTransport([jsonResponse({ ok: true })]);
    const preAborted = new AbortController();
    preAborted.abort(new DOMException('Cancelled upfront', 'AbortError'));

    await expect(
      mock.fetch(new Request('https://api.example.com/items', { signal: preAborted.signal }))
    ).rejects.toThrow('Cancelled upfront');
    expect(mock.lastRequest()?.signal.aborted).toBe(true);

    mock.reset();
    const inFlight = new AbortController();
    mock.setHandler(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(jsonResponse({ late: true })), 50);
        })
    );
    const pending = mock.fetch(new Request('https://api.example.com/slow', { signal: inFlight.signal }));
    inFlight.abort(new DOMException('Aborted in flight', 'AbortError'));
    await expect(pending).rejects.toThrow('Aborted in flight');
  });
});

describe('multipart helpers', () => {
  it('extracts quoted, unquoted, and case-insensitive Content-Type boundaries', () => {
    expect(extractMultipartBoundary('multipart/mixed; boundary=batch_123')).toBe('batch_123');
    expect(extractMultipartBoundary('multipart/mixed; boundary="batch_123"')).toBe('batch_123');
    expect(
      extractMultipartBoundary('MULTIPART/MIXED; Charset=utf-8; BOUNDARY="batch;with=specials"')
    ).toBe('batch;with=specials');
    expect(() => extractMultipartBoundary('application/json')).toThrow();
    expect(() => extractMultipartBoundary('multipart/mixed')).toThrow();
    expect(() => extractMultipartBoundary('multipart/mixed; boundary=""')).toThrow();
  });

  it('parses top-level HTTP parts and nested multipart/mixed changeset parts', async () => {
    const rawBatch = [
      'Preamble text ignored',
      '--batch_outer',
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      '',
      'GET contacts?$top=5 HTTP/1.1',
      'Accept: application/json',
      '',
      '--batch_outer',
      'CONTENT-TYPE: Multipart/Mixed; BOUNDARY="changeset_inner"',
      '',
      '--changeset_inner',
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      'Content-ID: 1',
      '',
      'POST contacts HTTP/1.1',
      'Content-Type: application/json',
      '',
      '{"name":"Ada"}',
      '--changeset_inner',
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      'CONTENT-ID: 2',
      '',
      'POST incidents HTTP/1.1',
      'Content-Type: application/json',
      '',
      '{"title":"Support","contact@odata.bind":"$1"}',
      '--changeset_inner--',
      '--batch_outer--',
      'Epilogue ignored',
    ].join('\r\n');

    const request = new Request('https://api.example.com/$batch', {
      method: 'POST',
      headers: {
        'Content-Type': 'Multipart/Mixed; Boundary="batch_outer"',
      },
      body: rawBatch,
    });

    const parsed = await parseMultipartBatchRequest(request);
    // Verify original Request body was not consumed by parseMultipartBatchRequest
    expect(await request.text()).toBe(rawBatch);

    expect(parsed.boundary).toBe('batch_outer');
    expect(parsed.parts).toHaveLength(2);

    const p0 = parsed.parts[0];
    expect(p0?.kind).toBe('request');
    if (p0?.kind === 'request') {
      expect(p0.method).toBe('GET');
      expect(p0.url).toBe('contacts?$top=5');
      expect(p0.headers['accept']).toBe('application/json');
      expect(p0.body).toBe('');
    }

    const p1 = parsed.parts[1];
    expect(p1?.kind).toBe('changeset');
    if (p1?.kind === 'changeset') {
      expect(p1.boundary).toBe('changeset_inner');
      expect(p1.parts).toHaveLength(2);
      expect(p1.parts[0]?.contentId).toBe('1');
      expect(p1.parts[0]?.method).toBe('POST');
      expect(p1.parts[0]?.url).toBe('contacts');
      expect(JSON.parse(p1.parts[0]?.body ?? '')).toEqual({ name: 'Ada' });

      expect(p1.parts[1]?.contentId).toBe('2');
      expect(p1.parts[1]?.url).toBe('incidents');
      expect(JSON.parse(p1.parts[1]?.body ?? '')).toEqual({
        title: 'Support',
        'contact@odata.bind': '$1',
      });
    }
  });

  it('rejects malformed multipart bodies', () => {
    expect(() =>
      parseMultipartBatchBody('multipart/mixed; boundary=b1', '--b1\r\nContent-Type: application/http\r\n\r\nGET / HTTP/1.1\r\n\r\n')
    ).toThrow('Missing closing multipart boundary');

    expect(() =>
      parseMultipartBatchBody('multipart/mixed; boundary=b1', 'no boundary here')
    ).toThrow('Missing opening multipart boundary');
  });

  it('builds multipart batch responses with quoted/unquoted boundaries, case-insensitive params, and nested changesets', async () => {
    const res = multipartBatchResponse(
      [
        httpResponsePart(200, { value: [{ id: 1 }] }),
        changesetResponsePart(
          [
            httpResponsePart(201, { id: 10 }, { contentId: '1', headers: { 'OData-EntityId': 'contacts(10)' } }),
            httpResponsePart(204, undefined, { contentId: '2' }),
          ],
          {
            boundary: 'cs_resp_1',
            quoteBoundary: true,
            contentTypePrefix: 'Multipart/Mixed',
            boundaryParamName: 'BOUNDARY',
          }
        ),
      ],
      {
        boundary: 'batch_resp_1',
        quoteBoundary: true,
        contentTypePrefix: 'MULTIPART/MIXED',
        boundaryParamName: 'Boundary',
      }
    );

    expect(res.status).toBe(200);
    const contentType = res.headers.get('content-type') ?? '';
    expect(contentType).toBe('MULTIPART/MIXED; Boundary="batch_resp_1"');
    expect(extractMultipartBoundary(contentType)).toBe('batch_resp_1');

    const raw = await res.text();
    const outer = splitMultipartSections(contentType, raw);
    expect(outer.sections).toHaveLength(2);
    expect(outer.sections[0]).toContain('HTTP/1.1 200 OK');
    expect(outer.sections[0]).toContain('{"value":[{"id":1}]}');
    expect(outer.sections[1]).toContain('Content-Type: Multipart/Mixed; BOUNDARY="cs_resp_1"');
    expect(outer.sections[1]).toContain('Content-ID: 1');
    expect(outer.sections[1]).toContain('HTTP/1.1 201 Created');
    expect(outer.sections[1]).toContain('Content-ID: 2');
    expect(outer.sections[1]).toContain('HTTP/1.1 204 No Content');
  });

  it('enforces Fetch null-body rules on multipart response builders', () => {
    expect(() =>
      buildMultipartBatchBody([httpResponsePart(204, { illegal: true })])
    ).toThrow(TypeError);

    expect(() =>
      multipartBatchResponse([], { status: 204 })
    ).toThrow(TypeError);

    expect(() =>
      multipartBatchResponse([httpResponsePart(304, 'not modified body')])
    ).toThrow(TypeError);
  });
});
