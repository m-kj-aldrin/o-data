import { describe, expect, it } from 'bun:test';
import { OdataClient } from '../../src/core/client.js';
import {
  CollectionResource,
  EntityResource,
  NavigationCollectionResource,
  NavigationSingleResource,
  SingletonResource,
  createResourceRoot,
} from '../../src/core/resources.js';
import { DirectExecutor } from '../../src/core/operation.js';
import { resolveDialect } from '../../src/core/dialect.js';
import { defineSchema, getSchemaIndex } from '../../src/schema.js';
import {
  MockTransport,
  htmlErrorResponse,
  jsonResponse,
  noContentResponse,
  textErrorResponse,
} from '../helpers/mock-transport.js';

const testSchema = defineSchema({
  namespace: 'Support.Service',
  enums: {
    TicketStatus: {
      members: { Open: 0, Pending: 1, Closed: 2 },
    },
  },
  entityTypes: {
    AbstractNode: {
      abstract: true,
      properties: {
        label: { kind: 'primitive', type: 'Edm.String', nullable: true },
      },
      navigations: {
        owner_contact: { target: 'Contact', collection: false, nullable: true },
      },
    },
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
      entityActions: {
        VerifyContact: {
          returnType: { kind: 'primitive', type: 'Edm.Boolean' },
        },
      },
      entityFunctions: {
        GetOpenTicketCount: {
          returnType: { kind: 'primitive', type: 'Edm.Int32' },
        },
      },
    },
    Ticket: {
      keys: ['ticketid'],
      properties: {
        ticketid: { kind: 'primitive', type: 'Edm.Guid' },
        title: { kind: 'primitive', type: 'Edm.String' },
        priority: { kind: 'primitive', type: 'Edm.Int32' },
        status: { kind: 'enum', target: 'TicketStatus' },
      },
      navigations: {
        ticket_contact: { target: 'Contact', collection: false, nullable: true },
        regarding_node: { target: 'AbstractNode', collection: false, nullable: true },
        ticket_lines: { target: 'OrderLine', collection: true },
      },
      entityActions: {
        Close: {
          parameters: {
            resolution: { kind: 'primitive', type: 'Edm.String', nullable: true },
          },
        },
      },
      collectionActions: {
        BulkClose: {
          parameters: {
            reason: { kind: 'primitive', type: 'Edm.String', nullable: false },
          },
          returnType: { kind: 'primitive', type: 'Edm.Int32' },
        },
      },
      collectionFunctions: {
        HighPriority: {
          returnType: { kind: 'entity', target: 'Ticket', collection: true },
        },
      },
    },
    OrderLine: {
      keys: ['orderId', 'lineNo'],
      properties: {
        orderId: { kind: 'primitive', type: 'Edm.String' },
        lineNo: { kind: 'primitive', type: 'Edm.Int32' },
        sku: { kind: 'primitive', type: 'Edm.String' },
      },
    },
    Partner: {
      keys: ['id'],
      properties: {
        id: { kind: 'primitive', type: 'Edm.Int32' },
        name: { kind: 'primitive', type: 'Edm.String' },
      },
    },
  },
  entitySets: {
    contacts: { entityType: 'Contact' },
    tickets: { entityType: 'Ticket' },
    order_lines: { entityType: 'OrderLine' },
    partners_a: { entityType: 'Partner' },
    partners_b: { entityType: 'Partner' },
  },
  singletons: {
    me: {
      entityType: 'Contact',
      navigationBindings: {
        contact_tickets: 'tickets',
        parent_contact: 'contacts',
      },
    },
  },
});

const CONTACT_ID = '11111111-1111-1111-1111-111111111111';
const TICKET_ID = '22222222-2222-2222-2222-222222222222';

describe('OdataClient & Resource Tree', () => {
  it('normalizes baseUrl, exposes readonly schema/dialect/baseUrl, and defaults transport to globalThis.fetch', async () => {
    const transport = new MockTransport();
    const client = new OdataClient(testSchema, {
      baseUrl: '  https://api.example.com/odata///  ',
      transport: transport.fetch,
      headers: { Authorization: 'Bearer tok', Prefer: 'odata.include-annotations="*"' },
    });

    expect(client.baseUrl).toBe('https://api.example.com/odata');
    expect(client.schema).toBe(testSchema);
    expect(client.dialect.preset).toBe('odata-4.01');

    const rootOnlyClient = new OdataClient(testSchema, {
      baseUrl: '/',
      transport: transport.fetch,
    });
    expect(rootOnlyClient.baseUrl).toBe('/');

    expect(() => new OdataClient(testSchema, { baseUrl: '   ' })).toThrow('non-empty baseUrl');

    // Default globalThis.fetch fallback
    const originalFetch = globalThis.fetch;
    let calledUrl = '';
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      calledUrl = input instanceof Request ? input.url : String(input);
      return jsonResponse({ value: [] });
    }) as typeof globalThis.fetch;

    try {
      const fetchClient = new OdataClient(testSchema, {
        baseUrl: 'https://fetch.example.com/v1/',
      });
      const res = await fetchClient.entitysets('contacts').query();
      expect(res.ok).toBe(true);
      expect(calledUrl).toBe('https://fetch.example.com/v1/contacts');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('supports CollectionResource query with QueryOperationOptions and Prefer header merging', async () => {
    const transport = new MockTransport([
      jsonResponse({
        '@odata.context': 'https://api.example.com/odata/$metadata#contacts(contactid,fullname)',
        '@odata.count': 1,
        value: [
          {
            '@odata.etag': 'W/"1"',
            contactid: CONTACT_ID,
            fullname: 'Ada Lovelace',
            '@OData.Community.Display.V1.FormattedValue': 'Ada',
          },
        ],
      }),
    ]);

    const client = new OdataClient(testSchema, {
      baseUrl: 'https://api.example.com/odata/',
      transport: transport.fetch,
      headers: {
        Authorization: 'Bearer secret',
        Prefer: 'odata.include-annotations="*"',
      },
    });

    const controller = new AbortController();
    const res = await client.entitysets('contacts').query(
      {
        select: ['contactid', 'fullname'],
        filter: (f) => f.eq('fullname', 'Ada Lovelace'),
        orderby: [['fullname', 'asc']],
        top: 10,
        skip: 0,
        count: true,
        search: 'Ada',
      },
      {
        prefer: { maxpagesize: 25 },
        headers: { 'X-Trace': 'req-1', Prefer: 'odata.track-changes' },
        signal: controller.signal,
      },
    );

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data).toEqual([{ contactid: CONTACT_ID, fullname: 'Ada Lovelace' }]);
      expect(res.meta.count).toBe(1);
      expect(res.meta.raw['value[0].@odata.etag']).toBe('W/"1"');
      expect(res.next).toBeUndefined();
    }

    const req = transport.lastRequest()!;
    expect(req.method).toBe('GET');
    expect(req.headers['authorization']).toBe('Bearer secret');
    expect(req.headers['x-trace']).toBe('req-1');
    expect(req.headers['prefer']).toBe(
      'odata.include-annotations="*", odata.maxpagesize=25, odata.track-changes',
    );
    expect(decodeURIComponent(req.url)).toContain(
      "https://api.example.com/odata/contacts?$select=contactid,fullname&$filter=fullname eq 'Ada Lovelace'&$orderby=fullname asc&$top=10&$skip=0&$count=true&$search=Ada",
    );
  });

  it('paginates collections via .paginate() across @odata.nextLink pages and stops on errors', async () => {
    const transport = new MockTransport([
      jsonResponse({
        '@odata.nextLink': 'contacts?$skiptoken=page2',
        value: [{ contactid: CONTACT_ID, fullname: 'Ada' }],
      }),
      jsonResponse({
        '@odata.nextLink': 'https://api.example.com/odata/contacts?$skiptoken=page3',
        value: [{ contactid: CONTACT_ID, fullname: 'Grace' }],
      }),
      jsonResponse({
        value: [{ contactid: CONTACT_ID, fullname: 'Alan' }],
      }),
    ]);

    const client = new OdataClient(testSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });

    const pages: string[][] = [];
    for await (const page of client.entitysets('contacts').paginate(
      { select: ['contactid', 'fullname'] },
      { prefer: { maxpagesize: 1 }, headers: { 'X-Page-Root': 'yes' } },
    )) {
      expect(page.ok).toBe(true);
      if (page.ok) {
        pages.push(page.data.map((c) => c.fullname));
      }
    }

    expect(pages).toEqual([['Ada'], ['Grace'], ['Alan']]);
    expect(transport.requests).toHaveLength(3);
    expect(transport.requests[1]?.url).toBe('https://api.example.com/odata/contacts?$skiptoken=page2');
    expect(transport.requests[1]?.headers['x-page-root']).toBe('yes');
    expect(transport.requests[1]?.headers['prefer']).toContain('odata.maxpagesize=1');
    expect(transport.requests[2]?.url).toBe('https://api.example.com/odata/contacts?$skiptoken=page3');
  });

  it('supports all .create() overloads, OData-EntityId capture on 204, $100 refund string safety, and return_representation', async () => {
    const transport = new MockTransport([
      noContentResponse({
        headers: {
          'OData-EntityId': `https://api.example.com/odata/tickets(${TICKET_ID})`,
        },
      }),
      jsonResponse(
        {
          '@odata.context': 'https://api.example.com/odata/$metadata#tickets(title)/$entity',
          title: '$100 refund',
        },
        201,
      ),
      jsonResponse(
        {
          ticketid: TICKET_ID,
          title: 'VIP',
          priority: 1,
          status: 'Open',
        },
        201,
      ),
      jsonResponse(
        {
          '@odata.context': 'https://api.example.com/odata/$metadata#tickets(ticketid,title)/$entity',
          ticketid: TICKET_ID,
          title: 'Combined',
        },
        201,
      ),
    ]);

    const client = new OdataClient(testSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });

    // 1. Basic create -> 204 empty
    const r1 = await client.entitysets('tickets').create({
      title: '$100 refund',
      priority: 2,
      status: 'Open',
      ticket_contact: CONTACT_ID,
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.data).toBeUndefined();
      expect(r1.meta.id).toBe(`https://api.example.com/odata/tickets(${TICKET_ID})`);
    }
    expect(JSON.parse(transport.requests[0]!.body)).toEqual({
      title: '$100 refund',
      priority: 2,
      status: 'Open',
      'ticket_contact@odata.bind': `contacts(${CONTACT_ID})`,
    });

    // 2. create(data, { select })
    const r2 = await client.entitysets('tickets').create(
      { title: '$100 refund', priority: 1, status: 'Open' },
      { select: ['title'] },
    );
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.data).toEqual({ title: '$100 refund' });
    }
    expect(transport.requests[1]?.url).toBe('https://api.example.com/odata/tickets?$select=title');

    // 3. create(data, { prefer: { return_representation: true }, headers, signal })
    const controller = new AbortController();
    const r3 = await client.entitysets('tickets').create(
      { title: 'VIP', priority: 1, status: 'Open' },
      {
        prefer: { return_representation: true },
        headers: { 'X-Create': 'full' },
        signal: controller.signal,
      },
    );
    expect(r3.ok).toBe(true);
    if (r3.ok) {
      expect(r3.data).toEqual({ ticketid: TICKET_ID, title: 'VIP', priority: 1, status: 'Open' });
    }
    expect(transport.requests[2]?.headers['prefer']).toBe('return=representation');
    expect(transport.requests[2]?.headers['x-create']).toBe('full');

    // 4. create(data, { select }, { prefer: { return_representation: true }, headers, signal })
    const r4 = await client.entitysets('tickets').create(
      { title: 'Combined', priority: 1, status: 'Open' },
      { select: ['ticketid', 'title'] },
      {
        prefer: { return_representation: true },
        headers: { 'X-Create': '3arg' },
        signal: controller.signal,
      },
    );
    expect(r4.ok).toBe(true);
    if (r4.ok) {
      expect(r4.data).toEqual({ ticketid: TICKET_ID, title: 'Combined' });
    }
    expect(transport.requests[3]?.url).toBe(
      'https://api.example.com/odata/tickets?$select=ticketid,title',
    );
    expect(transport.requests[3]?.headers['prefer']).toBe('return=representation');
    expect(transport.requests[3]?.headers['x-create']).toBe('3arg');
  });

  it('supports EntityResource CRUD (query, update with If-Match/select/return_representation, delete with options & signal) and composite keys', async () => {
    const transport = new MockTransport([
      jsonResponse({
        orderId: "O'1",
        lineNo: 2,
        sku: 'SKU-2',
      }),
      jsonResponse({
        sku: 'SKU-2-UPDATED',
      }),
      noContentResponse(),
    ]);

    const client = new OdataClient(testSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });

    const line = client.entitysets('order_lines').key({ orderId: "O'1", lineNo: 2 });
    const getRes = await line.query(
      { select: ['orderId', 'lineNo', 'sku'] },
      { prefer: { include_annotations: '*' }, headers: { 'X-Item': '1' } },
    );
    expect(getRes.ok).toBe(true);
    expect(transport.requests[0]?.url).toBe(
      "https://api.example.com/odata/order_lines(orderId='O''1',lineNo=2)?$select=orderId,lineNo,sku",
    );
    expect(transport.requests[0]?.headers['prefer']).toBe('odata.include-annotations="*"');
    expect(transport.requests[0]?.headers['x-item']).toBe('1');

    const updateRes = await line.update(
      { sku: 'SKU-2-UPDATED' },
      { select: ['sku'] },
      {
        prefer: { return_representation: true },
        headers: { 'If-Match': 'W/"1"' },
      },
    );
    expect(updateRes.ok).toBe(true);
    if (updateRes.ok) {
      expect(updateRes.data).toEqual({ sku: 'SKU-2-UPDATED' });
    }
    expect(transport.requests[1]?.method).toBe('PATCH');
    expect(transport.requests[1]?.headers['if-match']).toBe('W/"1"');
    expect(transport.requests[1]?.headers['prefer']).toBe('return=representation');

    const delController = new AbortController();
    const delRes = await line.delete({
      headers: { 'If-Match': '*' },
      signal: delController.signal,
    });
    expect(delRes.ok).toBe(true);
    if (delRes.ok) {
      expect(delRes.data).toBeUndefined();
    }
    expect(transport.requests[2]?.method).toBe('DELETE');
    expect(transport.requests[2]?.url).toBe(
      "https://api.example.com/odata/order_lines(orderId='O''1',lineNo=2)",
    );
    expect(transport.requests[2]?.headers['if-match']).toBe('*');
  });

  it('supports Singletons, chained .navigate(), .key(), .paginate(), and $ref (add, remove single/composite, set, delete)', async () => {
    const transport = new MockTransport([
      // 1. Singleton query with options
      jsonResponse({ contactid: CONTACT_ID, fullname: 'Ada Me', email: 'ada@example.com', birthdate: null }),
      // 2. Singleton update
      noContentResponse(),
      // 3. Singleton -> navigate collection -> query
      jsonResponse({
        value: [{ ticketid: TICKET_ID, title: 'My Ticket', priority: 1, status: 'Open' }],
      }),
      // 4. Singleton -> navigate collection -> key -> navigate single -> query
      jsonResponse({ contactid: CONTACT_ID, fullname: 'Ada Owner', email: null, birthdate: null }),
      // 5. NavigationCollectionResource.create
      noContentResponse({ headers: { 'OData-EntityId': `tickets(${TICKET_ID})` } }),
      // 6. Collection ref.add (with key)
      noContentResponse(),
      // 7. Collection ref.remove (single key)
      noContentResponse(),
      // 8. Collection ref.remove (composite key)
      noContentResponse(),
      // 9. Single ref.set (with [entitySet, key] tuple)
      noContentResponse(),
      // 10. Single ref.delete
      noContentResponse(),
      // 11. NavigationCollectionResource.paginate (2 pages)
      jsonResponse({
        '@odata.nextLink': 'me/contact_tickets?$skiptoken=p2',
        value: [{ ticketid: TICKET_ID, title: 'Nav P1', priority: 1, status: 'Open' }],
      }),
      jsonResponse({
        value: [{ ticketid: TICKET_ID, title: 'Nav P2', priority: 2, status: 'Closed' }],
      }),
    ]);

    const client = new OdataClient(testSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });

    const me = client.singletons('me');
    expect(me).toBeInstanceOf(SingletonResource);

    // 1. Singleton query with QueryOperationOptions
    const meRes = await me.query(
      { select: ['contactid', 'fullname'] },
      { prefer: { include_annotations: '*' }, headers: { 'X-Me': '1' } },
    );
    expect(meRes.ok).toBe(true);
    expect(transport.requests[0]?.url).toBe(
      'https://api.example.com/odata/me?$select=contactid,fullname',
    );
    expect(transport.requests[0]?.headers['prefer']).toBe('odata.include-annotations="*"');
    expect(transport.requests[0]?.headers['x-me']).toBe('1');

    // 2. Singleton update
    const updMe = await me.update({ fullname: 'Ada Updated' });
    expect(updMe.ok).toBe(true);
    expect(transport.requests[1]?.method).toBe('PATCH');
    expect(transport.requests[1]?.url).toBe('https://api.example.com/odata/me');

    // 3. Singleton -> collection navigation
    const myTicketsNav = me.navigate('contact_tickets');
    expect(myTicketsNav).toBeInstanceOf(NavigationCollectionResource);
    await myTicketsNav.query(
      { top: 5 },
      { prefer: { maxpagesize: 5 }, headers: { 'X-Nav': 'coll' } },
    );
    expect(transport.requests[2]?.url).toBe(
      'https://api.example.com/odata/me/contact_tickets?$top=5',
    );
    expect(transport.requests[2]?.headers['prefer']).toBe('odata.maxpagesize=5');

    // 4. Chained navigate -> key -> navigate -> query
    const ticketEntity = myTicketsNav.key(TICKET_ID);
    expect(ticketEntity).toBeInstanceOf(EntityResource);
    const ticketContactNav = ticketEntity.navigate('ticket_contact');
    expect(ticketContactNav).toBeInstanceOf(NavigationSingleResource);
    await ticketContactNav.query(
      { select: ['fullname'] },
      {
        prefer: { include_annotations: '*' },
        headers: { 'X-Nav': 'single' },
        signal: new AbortController().signal,
      },
    );
    expect(transport.requests[3]?.url).toBe(
      `https://api.example.com/odata/me/contact_tickets(${TICKET_ID})/ticket_contact?$select=fullname`,
    );
    expect(transport.requests[3]?.headers['x-nav']).toBe('single');
    expect(transport.requests[3]?.headers['prefer']).toBe('odata.include-annotations="*"');

    // 5. Create via NavigationCollectionResource
    await myTicketsNav.create({ title: 'Nav Ticket', priority: 3, status: 'Pending' });
    expect(transport.requests[4]?.method).toBe('POST');
    expect(transport.requests[4]?.url).toBe('https://api.example.com/odata/me/contact_tickets');

    // 6. Collection ref.add
    await myTicketsNav.ref.add(TICKET_ID, { headers: { 'X-Ref': 'add' } });
    expect(transport.requests[5]?.method).toBe('POST');
    expect(transport.requests[5]?.url).toBe(
      'https://api.example.com/odata/me/contact_tickets/$ref',
    );
    expect(JSON.parse(transport.requests[5]!.body)).toEqual({
      '@odata.id': `https://api.example.com/odata/tickets(${TICKET_ID})`,
    });
    expect(transport.requests[5]?.headers['x-ref']).toBe('add');

    // 7. Collection ref.remove (single key)
    await myTicketsNav.ref.remove(TICKET_ID, { headers: { 'X-Ref': 'remove' } });
    expect(transport.requests[6]?.method).toBe('DELETE');
    expect(transport.requests[6]?.url).toBe(
      `https://api.example.com/odata/me/contact_tickets(${TICKET_ID})/$ref`,
    );
    expect(transport.requests[6]?.headers['x-ref']).toBe('remove');

    // 8. Collection ref.remove (composite key)
    const linesNav = client.entitysets('tickets').key(TICKET_ID).navigate('ticket_lines');
    await linesNav.ref.remove({ orderId: "O'1", lineNo: 7 });
    expect(transport.requests[7]?.method).toBe('DELETE');
    expect(transport.requests[7]?.url).toBe(
      `https://api.example.com/odata/tickets(${TICKET_ID})/ticket_lines(orderId='O''1',lineNo=7)/$ref`,
    );

    // 9. Single ref.set (abstract target via tuple)
    const regardingNav = client.entitysets('tickets').key(TICKET_ID).navigate('regarding_node');
    await regardingNav.ref.set(['contacts', CONTACT_ID], { headers: { 'X-Ref': 'set' } });
    expect(transport.requests[8]?.method).toBe('PUT');
    expect(transport.requests[8]?.url).toBe(
      `https://api.example.com/odata/tickets(${TICKET_ID})/regarding_node/$ref`,
    );
    expect(JSON.parse(transport.requests[8]!.body)).toEqual({
      '@odata.id': `https://api.example.com/odata/contacts(${CONTACT_ID})`,
    });
    expect(transport.requests[8]?.headers['x-ref']).toBe('set');

    // 10. Single ref.delete
    const refSignal = new AbortController().signal;
    await regardingNav.ref.delete({ headers: { 'If-Match': '*' }, signal: refSignal });
    expect(transport.requests[9]?.method).toBe('DELETE');
    expect(transport.requests[9]?.url).toBe(
      `https://api.example.com/odata/tickets(${TICKET_ID})/regarding_node/$ref`,
    );
    expect(transport.requests[9]?.headers['if-match']).toBe('*');

    // 11. NavigationCollectionResource.paginate
    const navTitles: string[] = [];
    for await (const page of myTicketsNav.paginate({ select: ['title'] })) {
      if (page.ok) {
        navTitles.push(...page.data.map((t) => t.title));
      }
    }
    expect(navTitles).toEqual(['Nav P1', 'Nav P2']);
  });

  it('handles HTTP/non-JSON errors, AbortSignal cancellation, and unknown containers cleanly', async () => {
    const transport = new MockTransport([
      htmlErrorResponse('<html>502 Bad Gateway</html>', 502),
      textErrorResponse('Unauthorized', 401),
      jsonResponse(
        {
          error: {
            code: '0x80040217',
            message: 'Record not found',
          },
        },
        404,
      ),
    ]);

    const client = new OdataClient(testSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });

    const r502 = await client.entitysets('contacts').query();
    expect(r502.ok).toBe(false);
    if (!r502.ok) {
      expect(r502.status).toBe(502);
      expect(r502.error.raw).toContain('502 Bad Gateway');
    }

    const r401 = await client.singletons('me').query();
    expect(r401.ok).toBe(false);
    if (!r401.ok) {
      expect(r401.status).toBe(401);
      expect(r401.error.message).toBe('Unauthorized');
    }

    const r404 = await client.entitysets('contacts').key(CONTACT_ID).delete();
    expect(r404.ok).toBe(false);
    if (!r404.ok) {
      expect(r404.status).toBe(404);
      expect(r404.error.code).toBe('0x80040217');
      expect(r404.error.message).toBe('Record not found');
    }

    const aborted = new AbortController();
    aborted.abort(new DOMException('Stopped by caller', 'AbortError'));
    await expect(
      client.entitysets('contacts').key(CONTACT_ID).delete({ signal: aborted.signal }),
    ).rejects.toThrow('Stopped by caller');

    const root = createResourceRoot(testSchema, new DirectExecutor({
      baseUrl: 'https://api.example.com/odata',
      dialect: resolveDialect(),
      index: getSchemaIndex(testSchema.runtime),
      defaultHeaders: {},
      transport: transport.fetch,
    }));
    expect(root.entitysets('contacts')).toBeInstanceOf(CollectionResource);
    expect(() => (root as any).entitysets('missing')).toThrow('Unknown entity set');
    expect(() => (root as any).singletons('missing')).toThrow('Unknown singleton');
  });
});
