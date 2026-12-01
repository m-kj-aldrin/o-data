import { describe, expect, it } from 'bun:test';
import {
  buildPreferHeader,
  mergeRequestHeaders,
  normalizePath,
  serializeQueryString,
  type CollectionQueryObject,
  type SingleQueryObject,
} from '../../src/core/query.js';
import { resolveDialect } from '../../src/core/dialect.js';
import {
  DirectExecutor,
  buildOperationRequest,
  type Operation,
  type OperationContext,
} from '../../src/core/operation.js';
import { defineSchema, getSchemaIndex } from '../../src/schema.js';
import {
  MockTransport,
  jsonResponse,
  noContentResponse,
} from '../helpers/mock-transport.js';

const testSchema = defineSchema({
  namespace: 'Support.Service',
  enums: {
    TicketStatus: {
      members: { Open: 0, Pending: 1, Closed: 2 },
    },
  },
  entityTypes: {
    Contact: {
      keys: ['contactid'],
      properties: {
        contactid: { kind: 'primitive', type: 'Edm.Guid' },
        fullname: { kind: 'primitive', type: 'Edm.String' },
        email: { kind: 'primitive', type: 'Edm.String', nullable: true },
        birthdate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
      },
      navigations: {
        parent_contact: { target: 'Contact', collection: false, nullable: true },
        contact_tickets: { target: 'Ticket', collection: true },
      },
    },
    Ticket: {
      keys: ['ticketid'],
      properties: {
        ticketid: { kind: 'primitive', type: 'Edm.Guid' },
        title: { kind: 'primitive', type: 'Edm.String' },
        priority: { kind: 'primitive', type: 'Edm.Int32' },
        status: { kind: 'enum', target: 'TicketStatus' },
        createdon: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
      },
      navigations: {
        ticket_contact: { target: 'Contact', collection: false, nullable: true },
      },
    },
  },
  entitySets: {
    contacts: { entityType: 'Contact' },
    tickets: { entityType: 'Ticket' },
  },
});

type TestModel = NonNullable<typeof testSchema._model>;
const index = getSchemaIndex(testSchema.runtime);

describe('resolveDialect (Decision 7)', () => {
  it('defaults to odata-4.01 preset', () => {
    const d = resolveDialect();
    expect(d.preset).toBe('odata-4.01');
    expect(d.odataVersion).toBe('4.01');
    expect(d.odataMaxVersion).toBe('4.01');
    expect(d.batchPathMode).toBe('service-relative');
    expect(d.nullNavMode).toBe('patch-null');
    expect(d.defaultHeaders).toEqual({
      'OData-Version': '4.01',
      'OData-MaxVersion': '4.01',
    });
  });

  it('resolves odata-4.0 and dynamics presets accurately', () => {
    const v40 = resolveDialect('odata-4.0');
    expect(v40.odataVersion).toBe('4.0');
    expect(v40.odataMaxVersion).toBe('4.0');
    expect(v40.batchPathMode).toBe('service-relative');
    expect(v40.nullNavMode).toBe('delete-ref');

    const dyn = resolveDialect('dynamics');
    expect(dyn.odataVersion).toBe('4.0');
    expect(dyn.odataMaxVersion).toBe('4.0');
    expect(dyn.batchPathMode).toBe('host-relative');
    expect(dyn.nullNavMode).toBe('patch-null');
  });

  it('merges partial dialect overrides cleanly onto preset defaults', () => {
    const custom = resolveDialect({
      preset: 'dynamics',
      nullNavMode: 'delete-ref',
      defaultHeaders: {
        Prefer: 'odata.include-annotations="*"',
      },
    });
    expect(custom.preset).toBe('dynamics');
    expect(custom.odataVersion).toBe('4.0');
    expect(custom.batchPathMode).toBe('host-relative');
    expect(custom.nullNavMode).toBe('delete-ref');
    expect(custom.defaultHeaders).toEqual({
      'OData-Version': '4.0',
      'OData-MaxVersion': '4.0',
      Prefer: 'odata.include-annotations="*"',
    });

    const abs = resolveDialect({
      preset: 'odata-4.0',
      batchPathMode: 'absolute',
    });
    expect(abs.preset).toBe('odata-4.0');
    expect(abs.odataVersion).toBe('4.0');
    expect(abs.batchPathMode).toBe('absolute');
  });
});

describe('normalizePath, buildPreferHeader & mergeRequestHeaders', () => {
  it('normalizes paths without double slashes or corrupting trailing slashes in query strings', () => {
    expect(normalizePath('https://api.example.com/odata/', '/contacts')).toBe(
      'https://api.example.com/odata/contacts',
    );
    expect(normalizePath('https://api.example.com/odata/', 'contacts', 'nav', '$ref')).toBe(
      'https://api.example.com/odata/contacts/nav/$ref',
    );
    expect(normalizePath('/', 'contacts')).toBe('/contacts');
    expect(normalizePath('/api/odata/', '/contacts/')).toBe('/api/odata/contacts');
    expect(normalizePath('https://api.example.com/odata/', "contacts?$filter=name eq 'a/'")).toBe(
      "https://api.example.com/odata/contacts?$filter=name eq 'a/'",
    );
    expect(normalizePath('https://api.example.com/odata', '?$count=true')).toBe(
      'https://api.example.com/odata?$count=true',
    );
  });

  it('builds structured Prefer header values', () => {
    expect(buildPreferHeader(undefined)).toBeUndefined();
    expect(buildPreferHeader({})).toBeUndefined();
    expect(
      buildPreferHeader({
        maxpagesize: 50,
        return_representation: true,
        include_annotations: '*',
        continue_on_error: true,
        raw: ['odata.track-changes', 'respond-async'],
      }),
    ).toBe(
      'odata.maxpagesize=50, return=representation, odata.include-annotations="*", odata.continue-on-error, odata.track-changes, respond-async',
    );
    expect(buildPreferHeader({ return_representation: false })).toBe('return=minimal');
    expect(buildPreferHeader({ include_annotations: '"OData.Community.*"' })).toBe(
      'odata.include-annotations="OData.Community.*"',
    );
    expect(() => buildPreferHeader({ maxpagesize: 0 })).toThrow();
  });

  it('merges Prefer headers by comma-joining instead of overwriting and handles case-insensitive headers', () => {
    const merged = mergeRequestHeaders(
      {
        Authorization: 'Bearer old',
        Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue,OData.Community.*"',
      },
      {
        authorization: 'Bearer new',
        prefer: 'odata.maxpagesize=25, return=representation',
      },
      {
        PREFER: 'odata.maxpagesize=25, odata.continue-on-error',
        'X-Custom': undefined,
      },
    );

    expect(merged).toEqual({
      authorization: 'Bearer new',
      Prefer:
        'odata.include-annotations="OData.Community.Display.V1.FormattedValue,OData.Community.*", odata.maxpagesize=25, return=representation, odata.continue-on-error',
    });
  });
});

describe('serializeQueryString', () => {
  it('returns empty string for empty or undefined queries', () => {
    expect(serializeQueryString('Ticket', undefined, index)).toBe('');
    expect(serializeQueryString('Ticket', {}, index)).toBe('');
  });

  it('serializes select, filter, single & multi-column orderby, top, skip, count, search', () => {
    const q: CollectionQueryObject<TestModel, 'Ticket'> = {
      select: ['ticketid', 'title', 'status'],
      filter: (f) =>
        f.and(
          f.eq('status', 'Open'),
          f.contains('title', "O'Reilly & Co"),
          f.gt('priority', 1),
        ),
      orderby: [
        ['priority', 'desc'],
        ['title', 'asc'],
      ],
      top: 15,
      skip: 30,
      count: true,
      search: 'billing & refund',
    };

    const qs = serializeQueryString('Ticket', q, index);
    const url = new URL(`https://api.example.com/odata/tickets?${qs}`);

    expect(qs).toContain('$select=ticketid,title,status');
    expect(qs).toContain('$orderby=priority desc,title asc');
    expect(qs).toContain('$top=15');
    expect(qs).toContain('$skip=30');
    expect(qs).toContain('$count=true');
    expect(url.searchParams.get('$filter')).toBe(
      "status eq Support.Service.TicketStatus'Open' and contains(title,'O''Reilly & Co') and priority gt 1",
    );
    expect(url.searchParams.get('$search')).toBe('billing & refund');
  });

  it('serializes single-tuple orderby with explicit or default direction', () => {
    expect(serializeQueryString('Ticket', { orderby: ['title', 'desc'] }, index)).toBe(
      '$orderby=title desc',
    );
    expect(serializeQueryString('Ticket', { orderby: ['title'] }, index)).toBe(
      '$orderby=title asc',
    );
  });

  it('serializes nested $expand including $skip, $top, $filter, $orderby, $count, and deep expand', () => {
    const q: SingleQueryObject<TestModel, 'Contact'> = {
      select: ['contactid', 'fullname'],
      expand: {
        parent_contact: {
          select: ['fullname'],
          expand: {
            parent_contact: true,
          },
        },
        contact_tickets: {
          select: ['title', 'priority'],
          filter: (f) => f.ne('status', 'Closed'),
          orderby: [
            ['priority', 'desc'],
            ['createdon', 'asc'],
          ],
          top: 5,
          skip: 10,
          count: true,
        },
      },
    };

    const qs = serializeQueryString('Contact', q, index);
    const decoded = decodeURIComponent(qs);

    expect(decoded).toBe(
      "$select=contactid,fullname&$expand=parent_contact($select=fullname;$expand=parent_contact),contact_tickets($select=title,priority;$filter=status ne Support.Service.TicketStatus'Closed';$orderby=priority desc,createdon asc;$top=5;$skip=10;$count=true)",
    );
  });

  it('rejects unknown navigation properties and negative top/skip', () => {
    expect(() =>
      serializeQueryString('Ticket', { expand: { nonexistent: true } } as never, index),
    ).toThrow('Unknown navigation property "nonexistent"');
    expect(() => serializeQueryString('Ticket', { top: -1 }, index)).toThrow('Invalid $top');
    expect(() => serializeQueryString('Ticket', { skip: -5 }, index)).toThrow('Invalid $skip');
  });
});

describe('DirectExecutor & Operation', () => {
  const createContext = (transport: MockTransport, dialectInput?: Parameters<typeof resolveDialect>[0]): OperationContext => {
    const dialect = resolveDialect(dialectInput);
    return {
      baseUrl: 'https://api.example.com/odata/',
      dialect,
      index,
      defaultHeaders: { Prefer: 'odata.include-annotations="*"' },
      transport: transport.fetch,
    };
  };

  it('builds Request with merged Prefer headers across dialect, context, and operation', async () => {
    const transport = new MockTransport([
      jsonResponse({
        '@odata.context': 'https://api.example.com/odata/$metadata#tickets',
        value: [{ ticketid: '00000000-0000-0000-0000-000000000001', title: 'Help' }],
      }),
    ]);

    const ctx = createContext(transport, 'odata-4.01');
    const executor = new DirectExecutor(ctx);

    const op: Operation<Array<{ ticketid: string; title: string }>> = {
      method: 'GET',
      path: 'tickets?$select=ticketid,title',
      headers: {
        Prefer: 'odata.maxpagesize=20',
        'X-Trace': 'trace-1',
      },
      responseSpec: 'collection',
      requiresChangeset: false,
    };

    const res = await executor.execute(op);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toEqual([
        { ticketid: '00000000-0000-0000-0000-000000000001', title: 'Help' },
      ]);
    }

    const req = transport.lastRequest()!;
    expect(req.method).toBe('GET');
    expect(req.url).toBe('https://api.example.com/odata/tickets?$select=ticketid,title');
    expect(req.headers['odata-version']).toBe('4.01');
    expect(req.headers['odata-maxversion']).toBe('4.01');
    expect(req.headers['prefer']).toBe('odata.include-annotations="*", odata.maxpagesize=20');
    expect(req.headers['x-trace']).toBe('trace-1');
    expect(req.hasBody).toBe(false);
  });

  it('propagates AbortSignal for pre-aborted and in-flight aborted operations', async () => {
    const transport = new MockTransport([jsonResponse({ value: [] })]);
    const executor = new DirectExecutor(createContext(transport));

    const preAborted = new AbortController();
    preAborted.abort(new DOMException('Cancelled before send', 'AbortError'));

    await expect(
      executor.execute({
        method: 'GET',
        path: 'tickets',
        signal: preAborted.signal,
        responseSpec: 'collection',
        requiresChangeset: false,
      }),
    ).rejects.toThrow('Cancelled before send');

    transport.reset();
    const inFlight = new AbortController();
    transport.setHandler(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(jsonResponse({ value: [] })), 50);
        }),
    );

    const pending = executor.execute({
      method: 'GET',
      path: 'tickets',
      signal: inFlight.signal,
      responseSpec: 'collection',
      requiresChangeset: false,
    });
    inFlight.abort(new DOMException('Cancelled in flight', 'AbortError'));
    await expect(pending).rejects.toThrow('Cancelled in flight');
  });

  it('executes followUpOperations on success and stops on failure', async () => {
    const transport = new MockTransport([noContentResponse(), noContentResponse()]);
    const executor = new DirectExecutor(createContext(transport, 'odata-4.0'));

    const res = await executor.execute({
      method: 'PATCH',
      path: 'tickets(00000000-0000-0000-0000-000000000001)',
      body: { title: 'Updated' },
      responseSpec: { kind: 'void', expectEmpty: true },
      requiresChangeset: true,
      followUpOperations: [
        {
          method: 'DELETE',
          path: 'tickets(00000000-0000-0000-0000-000000000001)/ticket_contact/$ref',
          responseSpec: 'void',
          requiresChangeset: true,
        },
      ],
    });

    expect(res.ok).toBe(true);
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[0]?.method).toBe('PATCH');
    expect(transport.requests[1]?.method).toBe('DELETE');
    expect(transport.requests[1]?.url).toBe(
      'https://api.example.com/odata/tickets(00000000-0000-0000-0000-000000000001)/ticket_contact/$ref',
    );
  });

  it('rejects unresolved BatchRefs in DirectExecutor and builds Request via buildOperationRequest', () => {
    const transport = new MockTransport();
    const ctx = createContext(transport);
    const executor = new DirectExecutor(ctx);

    expect(() =>
      executor.execute({
        method: 'POST',
        path: 'tickets',
        body: { title: 'Test' },
        hasBatchRefs: true,
        responseSpec: 'void',
        requiresChangeset: true,
      }),
    ).toThrow('BatchRef values can only be used inside client.batch()');

    const req = buildOperationRequest(
      {
        method: 'POST',
        path: 'tickets',
        body: { title: '$100 refund' },
        responseSpec: 'void',
        requiresChangeset: true,
      },
      ctx,
    );
    expect(req.headers.get('content-type')).toBe('application/json');
  });

  it('attaches working next() on DirectExecutor collection results for relative and absolute nextLinks', async () => {
    const transport = new MockTransport([
      jsonResponse({
        '@odata.nextLink': 'tickets?$skiptoken=page2',
        value: [{ ticketid: '1', title: 'First' }],
      }),
      jsonResponse({
        value: [{ ticketid: '2', title: 'Second' }],
      }),
    ]);

    const executor = new DirectExecutor(createContext(transport, 'odata-4.01'));
    const page1 = await executor.execute<
      Array<{ ticketid: string; title: string }>,
      never,
      import('../../src/core/response.js').CollectionResult<{ ticketid: string; title: string }>
    >({
      method: 'GET',
      path: 'tickets',
      headers: { Prefer: 'odata.maxpagesize=1' },
      responseSpec: 'collection',
      requiresChangeset: false,
    });

    expect(page1.ok).toBe(true);
    if (page1.ok) {
      expect(page1.next).toBeDefined();
      const page2 = await page1.next!({
        headers: { 'X-Page': '2' },
        prefer: { continue_on_error: true },
      });
      expect(page2.ok).toBe(true);
      if (page2.ok) {
        expect(page2.data).toEqual([{ ticketid: '2', title: 'Second' }]);
        expect(page2.next).toBeUndefined();
      }
    }

    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]?.url).toBe(
      'https://api.example.com/odata/tickets?$skiptoken=page2',
    );
    expect(transport.requests[1]?.headers['x-page']).toBe('2');
    expect(transport.requests[1]?.headers['prefer']).toContain('odata.include-annotations="*"');
    expect(transport.requests[1]?.headers['prefer']).toContain('odata.maxpagesize=1');
    expect(transport.requests[1]?.headers['prefer']).toContain('odata.continue-on-error');
  });
});
