import { describe, expect, it } from 'bun:test';
import {
  createPaginateIterable,
  paginate,
  parseCollectionResponse,
  parseODataResponse,
  type CollectionResult,
} from '../../src/core/response.js';
import {
  htmlErrorResponse,
  jsonResponse,
  noContentResponse,
  textErrorResponse,
} from '../helpers/mock-transport.js';

describe('parseODataResponse (Decision 1)', () => {
  it('checks response.ok first and parses OData JSON errors without double-wrapping', async () => {
    const res = jsonResponse(
      {
        error: {
          code: '0x80040217',
          message: 'Entity Not Found',
          target: 'contacts',
          details: [{ code: 'MissingId', message: 'No contact with that ID' }],
          innererror: { type: 'NotFoundException' },
        },
      },
      { status: 404, statusText: 'Not Found' },
    );

    const parsed = await parseODataResponse(res, 'single');
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.status).toBe(404);
      expect(parsed.statusText).toBe('Not Found');
      expect(parsed.error.code).toBe('0x80040217');
      expect(parsed.error.message).toBe('Entity Not Found');
      expect(parsed.error.target).toBe('contacts');
      expect(parsed.error.details).toHaveLength(1);
      expect(parsed.error.innererror).toEqual({ type: 'NotFoundException' });
      expect((parsed.error as Record<string, unknown>)['error']).toBeUndefined();
      expect(parsed.error.raw).toEqual({
        error: {
          code: '0x80040217',
          message: 'Entity Not Found',
          target: 'contacts',
          details: [{ code: 'MissingId', message: 'No contact with that ID' }],
          innererror: { type: 'NotFoundException' },
        },
      });
    }
  });

  it('safely handles non-JSON 502 HTML and 401 plain-text errors without SyntaxError', async () => {
    const htmlRes = htmlErrorResponse('<html><body><h1>502 Bad Gateway</h1></body></html>', {
      status: 502,
      statusText: 'Bad Gateway',
    });
    const parsedHtml = await parseODataResponse(htmlRes, 'collection');
    expect(parsedHtml.ok).toBe(false);
    if (!parsedHtml.ok) {
      expect(parsedHtml.status).toBe(502);
      expect(parsedHtml.error.message).toContain('502 Bad Gateway');
      expect(parsedHtml.error.raw).toBe('<html><body><h1>502 Bad Gateway</h1></body></html>');
    }

    const textRes = textErrorResponse('Invalid bearer token', {
      status: 401,
      statusText: 'Unauthorized',
    });
    const parsedText = await parseODataResponse(textRes, 'void');
    expect(parsedText.ok).toBe(false);
    if (!parsedText.ok) {
      expect(parsedText.status).toBe(401);
      expect(parsedText.error.message).toBe('Invalid bearer token');
      expect(parsedText.error.raw).toBe('Invalid bearer token');
    }
  });

  it('handles Fetch-compliant empty 204, 304, and empty 201 responses with OData-EntityId & ETag', async () => {
    const r204 = noContentResponse({
      status: 204,
      headers: {
        'OData-EntityId': 'https://api.example.com/odata/contacts(123)',
        ETag: 'W/"1"',
      },
    });
    const parsed204 = await parseODataResponse<undefined>(r204, 'void');
    expect(parsed204.ok).toBe(true);
    if (parsed204.ok) {
      expect(parsed204.data).toBeUndefined();
      expect(parsed204.meta.id).toBe('https://api.example.com/odata/contacts(123)');
      expect(parsed204.meta.etag).toBe('W/"1"');
      expect(parsed204.meta.raw).toEqual({});
    }

    const r304 = noContentResponse(304);
    const parsed304 = await parseODataResponse<undefined>(r304, 'single');
    expect(parsed304.ok).toBe(true);
    if (parsed304.ok) {
      expect(parsed304.data).toBeUndefined();
    }

    const empty201 = new Response(null, {
      status: 201,
      headers: { Location: 'https://api.example.com/odata/contacts(456)' },
    });
    const parsed201 = await parseODataResponse<undefined>(empty201, 'single');
    expect(parsed201.ok).toBe(true);
    if (parsed201.ok) {
      expect(parsed201.data).toBeUndefined();
      expect(parsed201.meta.id).toBe('https://api.example.com/odata/contacts(456)');
    }
  });

  it('ignores response body when expectEmpty is true while still capturing meta.id', async () => {
    const res = jsonResponse(
      {
        '@odata.context': 'https://api.example.com/odata/$metadata#contacts/$entity',
        '@odata.id': 'https://api.example.com/odata/contacts(99)',
        contactid: '99',
        fullname: 'Ada',
      },
      201,
    );

    const parsed = await parseODataResponse<undefined>(res, { kind: 'single', expectEmpty: true });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data).toBeUndefined();
      expect(parsed.meta.id).toBe('https://api.example.com/odata/contacts(99)');
    }
  });

  it('strips @odata.* and *@* annotations recursively from single and expanded entities into meta.raw', async () => {
    const res = jsonResponse({
      '@odata.context': 'https://api.example.com/odata/$metadata#orders/$entity',
      '@odata.etag': 'W/"10"',
      orderid: 'o-1',
      statecode: 0,
      'statecode@OData.Community.Display.V1.FormattedValue': 'Active',
      customer_contact: {
        '@odata.etag': 'W/"20"',
        contactid: 'c-1',
        fullname: 'Ada',
        'gendercode@OData.Community.Display.V1.FormattedValue': 'Female',
      },
      order_lines: [
        {
          '@odata.etag': 'W/"30"',
          lineNo: 1,
          sku: 'SKU-1',
        },
      ],
    });

    const parsed = await parseODataResponse<{
      orderid: string;
      statecode: number;
      customer_contact: { contactid: string; fullname: string };
      order_lines: Array<{ lineNo: number; sku: string }>;
    }>(res, 'single');

    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data).toEqual({
        orderid: 'o-1',
        statecode: 0,
        customer_contact: {
          contactid: 'c-1',
          fullname: 'Ada',
        },
        order_lines: [{ lineNo: 1, sku: 'SKU-1' }],
      });
      expect(parsed.meta.context).toBe(
        'https://api.example.com/odata/$metadata#orders/$entity',
      );
      expect(parsed.meta.etag).toBe('W/"10"');
      expect(parsed.meta.raw['@odata.context']).toBe(
        'https://api.example.com/odata/$metadata#orders/$entity',
      );
      expect(parsed.meta.raw['statecode@OData.Community.Display.V1.FormattedValue']).toBe(
        'Active',
      );
      expect(parsed.meta.raw['customer_contact.@odata.etag']).toBe('W/"20"');
      expect(
        parsed.meta.raw['customer_contact.gendercode@OData.Community.Display.V1.FormattedValue'],
      ).toBe('Female');
      expect(parsed.meta.raw['order_lines[0].@odata.etag']).toBe('W/"30"');
    }
  });

  it('unwraps collection { value: [...] }, strips item annotations, and attaches next() only when nextLink and nextBuilder exist', async () => {
    const noNext = await parseCollectionResponse<{ id: number }>(
      jsonResponse({
        '@odata.context': 'https://api.example.com/odata/$metadata#items',
        '@odata.count': 1,
        value: [{ '@odata.etag': 'W/"1"', id: 1 }],
      }),
      () => async (): Promise<CollectionResult<{ id: number }>> => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers(),
        data: [],
        meta: { raw: {} },
      }),
    );

    expect(noNext.ok).toBe(true);
    if (noNext.ok) {
      expect(noNext.data).toEqual([{ id: 1 }]);
      expect(noNext.meta.count).toBe(1);
      expect(noNext.meta.nextLink).toBeUndefined();
      expect(noNext.next).toBeUndefined();
      expect('next' in noNext).toBe(false);
    }

    const withNextNoBuilder = await parseCollectionResponse<{ id: number }>(
      jsonResponse({
        '@odata.nextLink': 'items?$skiptoken=2',
        value: [{ id: 1 }],
      }),
    );
    expect(withNextNoBuilder.ok).toBe(true);
    if (withNextNoBuilder.ok) {
      expect(withNextNoBuilder.meta.nextLink).toBe('items?$skiptoken=2');
      expect(withNextNoBuilder.next).toBeUndefined();
    }
  });

  it('unwraps operation-value primitives/enums/collections and preserves domain "value" property on operation-entity', async () => {
    const primitiveRes = await parseODataResponse<boolean>(
      jsonResponse({
        '@odata.context': 'https://api.example.com/odata/$metadata#Edm.Boolean',
        value: true,
      }),
      'operation-value',
    );
    expect(primitiveRes.ok).toBe(true);
    if (primitiveRes.ok) {
      expect(primitiveRes.data).toBe(true);
    }

    const stringArrayRes = await parseODataResponse<string[]>(
      jsonResponse({
        '@odata.context': 'https://api.example.com/odata/$metadata#Collection(Edm.String)',
        value: ['alpha', 'beta'],
      }),
      'operation-value',
    );
    expect(stringArrayRes.ok).toBe(true);
    if (stringArrayRes.ok) {
      expect(stringArrayRes.data).toEqual(['alpha', 'beta']);
    }

    const entityWithValueProp = await parseODataResponse<{ key: string; value: string }>(
      jsonResponse({
        '@odata.context': 'https://api.example.com/odata/$metadata#Setting',
        key: 'theme',
        value: 'dark',
      }),
      'operation-entity',
    );
    expect(entityWithValueProp.ok).toBe(true);
    if (entityWithValueProp.ok) {
      expect(entityWithValueProp.data).toEqual({ key: 'theme', value: 'dark' });
    }
  });
});

describe('createPaginateIterable / paginate', () => {
  it('walks res.next() lazily across pages and stops cleanly on exhaustion or early break', async () => {
    const fetchedLinks: string[] = [];

    const makePage = (link: string): (() => Promise<CollectionResult<{ id: number }>>) => {
      return async () => {
        fetchedLinks.push(link);
        if (link === 'page1') {
          return parseCollectionResponse<{ id: number }>(
            jsonResponse({
              '@odata.nextLink': 'page2',
              value: [{ id: 1 }, { id: 2 }],
            }),
            (nextLink) => makePage(nextLink),
          );
        }
        if (link === 'page2') {
          return parseCollectionResponse<{ id: number }>(
            jsonResponse({
              '@odata.nextLink': 'page3',
              value: [{ id: 3 }],
            }),
            (nextLink) => makePage(nextLink),
          );
        }
        return parseCollectionResponse<{ id: number }>(
          jsonResponse({
            value: [{ id: 4 }],
          }),
          (nextLink) => makePage(nextLink),
        );
      };
    };

    const collected: number[] = [];
    for await (const page of paginate(makePage('page1'))) {
      expect(page.ok).toBe(true);
      if (page.ok) {
        collected.push(...page.data.map((x) => x.id));
      }
    }
    expect(collected).toEqual([1, 2, 3, 4]);
    expect(fetchedLinks).toEqual(['page1', 'page2', 'page3']);

    // Early break must not prefetch next page
    fetchedLinks.length = 0;
    for await (const page of createPaginateIterable(makePage('page1'))) {
      expect(page.ok).toBe(true);
      break;
    }
    expect(fetchedLinks).toEqual(['page1']);
  });

  it('yields failure page and terminates iteration cleanly', async () => {
    const pages: CollectionResult<{ id: number }>[] = [];
    const fetchPage = async (): Promise<CollectionResult<{ id: number }>> =>
      parseCollectionResponse<{ id: number }>(textErrorResponse('Gateway timeout', 504));

    for await (const page of paginate(fetchPage)) {
      pages.push(page);
    }

    expect(pages).toHaveLength(1);
    expect(pages[0]?.ok).toBe(false);
    if (pages[0] && !pages[0].ok) {
      expect(pages[0].status).toBe(504);
      expect(pages[0].error.message).toBe('Gateway timeout');
    }
  });
});
