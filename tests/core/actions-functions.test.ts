import { describe, expect, it } from 'bun:test';
import { OdataClient } from '../../src/core/client.js';
import type { Executor, Operation, OperationContext } from '../../src/core/operation.js';
import { createResourceRoot } from '../../src/core/resources.js';
import { resolveDialect } from '../../src/core/dialect.js';
import { createSchema, defineSchema, getSchemaIndex, type RuntimeSchema } from '../../src/schema.js';
import {
  MockTransport,
  jsonResponse,
  noContentResponse,
} from '../helpers/mock-transport.js';

const opsSchema = defineSchema({
  namespace: 'Sales.Service',
  enums: {
    Priority: {
      members: { Low: 0, Normal: 1, High: 2 },
    },
  },
  complexTypes: {
    MoneySummary: {
      properties: {
        value: { kind: 'primitive', type: 'Edm.Decimal' },
        currency: { kind: 'primitive', type: 'Edm.String' },
      },
    },
  },
  entityTypes: {
    BaseItem: {
      abstract: true,
      keys: ['id'],
      properties: {
        id: { kind: 'primitive', type: 'Edm.Guid' },
        title: { kind: 'primitive', type: 'Edm.String' },
      },
      entityActions: {
        Archive: {
          parameters: {
            reason: { kind: 'primitive', type: 'Edm.String', nullable: true },
          },
          returnType: { kind: 'primitive', type: 'Edm.Boolean' },
        },
      },
      collectionActions: {
        ArchiveBatch: {
          parameters: {
            dryRun: { kind: 'primitive', type: 'Edm.Boolean', nullable: true },
          },
          returnType: { kind: 'primitive', type: 'Edm.Int32' },
        },
      },
      entityFunctions: {
        GetAuditTrail: {
          returnType: { kind: 'primitive', type: 'Edm.String', collection: true },
        },
      },
      collectionFunctions: {
        CountArchived: {
          returnType: { kind: 'primitive', type: 'Edm.Int32' },
        },
      },
    },
    Contact: {
      keys: ['contactid'],
      properties: {
        contactid: { kind: 'primitive', type: 'Edm.Guid' },
        fullname: { kind: 'primitive', type: 'Edm.String' },
      },
      navigations: {
        contact_orders: { target: 'Order', collection: true },
      },
      entityActions: {
        MergeNote: {
          parameters: {
            note: { kind: 'primitive', type: 'Edm.String', nullable: true },
          },
        },
      },
      entityFunctions: {
        Summary: {
          returnType: { kind: 'complex', target: 'MoneySummary' },
        },
      },
    },
    Order: {
      baseType: 'BaseItem',
      properties: {
        priority: { kind: 'enum', target: 'Priority' },
        orderDate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
      },
      navigations: {
        order_contact: { target: 'Contact', collection: false, nullable: true },
      },
      entityActions: {
        Approve: {
          parameters: {
            approver: { kind: 'entity', target: 'Contact', nullable: false },
            note: { kind: 'primitive', type: 'Edm.String', nullable: true },
          },
          returnType: { kind: 'entity', target: 'Order' },
        },
      },
      collectionActions: {
        ResetQueue: {
          returnType: { kind: 'primitive', type: 'Edm.Boolean' },
        },
      },
      entityFunctions: {
        GetApproverTags: {
          parameters: {
            prefix: { kind: 'primitive', type: 'Edm.String', nullable: false },
          },
          returnType: { kind: 'primitive', type: 'Edm.String', collection: true },
        },
      },
      collectionFunctions: {
        FindByPriority: {
          parameters: {
            priority: { kind: 'enum', target: 'Priority', nullable: false },
            customer: { kind: 'entity', target: 'Contact', nullable: true },
            tag: { kind: 'primitive', type: 'Edm.String', nullable: false },
          },
          returnType: { kind: 'entity', target: 'Order', collection: true },
        },
      },
    },
  },
  entitySets: {
    contacts: { entityType: 'Contact' },
    orders: { entityType: 'Order' },
  },
  singletons: {
    featuredOrder: {
      entityType: 'Order',
      navigationBindings: {
        order_contact: 'contacts',
      },
    },
  },
  actions: {
    WhoAmIAction: {
      isBound: false,
      parameters: {},
      returnType: { kind: 'primitive', type: 'Edm.Guid' },
    },
    CreateLeadOrder: {
      isBound: false,
      parameters: {
        customer: { kind: 'entity', target: 'Contact', nullable: false },
        priority: { kind: 'enum', target: 'Priority', nullable: false },
        title: { kind: 'primitive', type: 'Edm.String', nullable: false },
        effectiveDate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
      },
      returnType: { kind: 'entity', target: 'Order' },
    },
    ClearCache: {
      isBound: false,
      parameters: {},
    },
  },
  functions: {
    WhoAmI: {
      isBound: false,
      parameters: {},
      returnType: { kind: 'primitive', type: 'Edm.Guid' },
    },
    SearchOrders: {
      isBound: false,
      parameters: {
        queryText: { kind: 'primitive', type: 'Edm.String', nullable: false },
        since: { kind: 'primitive', type: 'Edm.Date', nullable: false },
        priority: { kind: 'enum', target: 'Priority', nullable: false },
        customer: { kind: 'entity', target: 'Contact', nullable: true },
      },
      returnType: { kind: 'entity', target: 'Order', collection: true },
    },
    GetHealthSummary: {
      isBound: false,
      parameters: {
        verbose: { kind: 'primitive', type: 'Edm.Boolean', nullable: true },
      },
      returnType: { kind: 'complex', target: 'MoneySummary' },
    },
    LookupOrder: {
      isBound: false,
      parameters: {
        id: { kind: 'primitive', type: 'Edm.Guid', nullable: false },
      },
      returnType: { kind: 'entity', target: 'Order', nullable: true },
    },
  },
});

const CONTACT_ID = '11111111-1111-1111-1111-111111111111';
const ORDER_ID = '22222222-2222-2222-2222-222222222222';

describe('Actions & Functions across all 4 scopes', () => {
  it('executes unbound actions & functions using import names, zero-param shortcuts, unwrapping, and nav params', async () => {
    const transport = new MockTransport([
      jsonResponse({ '@odata.context': '...#Edm.Guid', value: CONTACT_ID }),
      jsonResponse({ '@odata.context': '...#Edm.Guid', value: CONTACT_ID }),
      noContentResponse(),
      jsonResponse({
        '@odata.context': '...#Order/$entity',
        '@odata.etag': 'W/"2"',
        id: ORDER_ID,
        title: 'New Lead',
        priority: 'High',
        orderDate: '2026-05-01',
      }),
      jsonResponse({
        '@odata.context': '...#orders',
        '@odata.nextLink': 'SearchOrders(...)?$skiptoken=2',
        value: [{ id: ORDER_ID, title: "O'Reilly 2026-05-01", priority: 'Normal', orderDate: null }],
      }),
      jsonResponse({
        value: [{ id: ORDER_ID, title: 'Page 2', priority: 'Normal', orderDate: null }],
      }),
      jsonResponse({
        '@odata.context': '...#Sales.Service.MoneySummary',
        value: 250,
        currency: 'EUR',
      }),
      jsonResponse({
        '@odata.context': '...#Order/$entity',
        '@odata.null': true,
      }),
    ]);

    const client = new OdataClient(opsSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });

    // 1. Zero-param unbound function without {} and with options
    const who1 = await client.function('WhoAmI');
    expect(who1.ok).toBe(true);
    if (who1.ok) {
      expect(who1.data).toBe(CONTACT_ID);
    }
    expect(transport.requests[0]?.method).toBe('GET');
    expect(transport.requests[0]?.url).toBe('https://api.example.com/odata/WhoAmI()');

    // 2. Zero-param unbound action with headers + signal
    const abortCtrl = new AbortController();
    const whoAct = await client.action('WhoAmIAction', {
      headers: { 'X-Op': 'whoami' },
      signal: abortCtrl.signal,
    });
    expect(whoAct.ok).toBe(true);
    if (whoAct.ok) {
      expect(whoAct.data).toBe(CONTACT_ID);
    }
    expect(transport.requests[1]?.method).toBe('POST');
    expect(transport.requests[1]?.url).toBe('https://api.example.com/odata/WhoAmIAction');
    expect(transport.requests[1]?.headers['x-op']).toBe('whoami');

    // 3. Void unbound action
    const cleared = await client.action('ClearCache');
    expect(cleared.ok).toBe(true);
    if (cleared.ok) {
      expect(cleared.data).toBeUndefined();
    }

    // 4. Entity-returning unbound action with entity param + enum + date + skipped undefined
    const createdOrder = await client.action('CreateLeadOrder', {
      customer: CONTACT_ID,
      priority: 2,
      title: 'New Lead',
      effectiveDate: undefined,
    });
    expect(createdOrder.ok).toBe(true);
    if (createdOrder.ok) {
      expect(createdOrder.data).toEqual({
        id: ORDER_ID,
        title: 'New Lead',
        priority: 'High',
        orderDate: '2026-05-01',
      });
      expect(createdOrder.meta.etag).toBe('W/"2"');
    }
    expect(JSON.parse(transport.requests[3]!.body)).toEqual({
      customer: { '@odata.id': `https://api.example.com/odata/contacts(${CONTACT_ID})` },
      priority: 'High',
      title: 'New Lead',
    });

    // 5. Collection-of-entity unbound function with nav param + single quote escaping + YYYY-MM-DD Edm.String + nextLink
    const found = await client.function('SearchOrders', {
      queryText: "O'Reilly",
      since: '2026-01-15',
      priority: 'Normal',
      customer: ['contacts', CONTACT_ID],
    }, {
      headers: { 'X-Fn': 'search' },
    });
    expect(found.ok).toBe(true);
    if (found.ok) {
      expect(found.data).toHaveLength(1);
      expect(found.next).toBeDefined();
      const page2 = await found.next!();
      expect(page2.ok).toBe(true);
      if (page2.ok) {
        expect(page2.data[0]?.title).toBe('Page 2');
      }
    }
    expect(transport.requests[4]?.headers['x-fn']).toBe('search');
    const fnUrl = decodeURIComponent(transport.requests[4]!.url);
    expect(fnUrl).toContain("SearchOrders(queryText='O''Reilly',since=2026-01-15,priority=Sales.Service.Priority'Normal',customer=@customer)");
    expect(fnUrl).toContain(`@customer={"@odata.id":"contacts(${CONTACT_ID})"}`);

    // 6. Optional-param complex-returning function preserving complex `value` property
    const health = await client.function('GetHealthSummary', {
      headers: { 'X-Health': '1' },
    });
    expect(health.ok).toBe(true);
    if (health.ok) {
      expect(health.data).toEqual({ value: 250, currency: 'EUR' });
    }
    expect(transport.requests[6]?.url).toBe('https://api.example.com/odata/GetHealthSummary()');
    expect(transport.requests[6]?.headers['x-health']).toBe('1');

    // 7. Nullable entity return resolving @odata.null -> null
    const lookup = await client.function('LookupOrder', { id: ORDER_ID });
    expect(lookup.ok).toBe(true);
    if (lookup.ok) {
      expect(lookup.data).toBeNull();
    }
  });

  it('executes collection-bound, entity-bound, singleton-bound, navigated, and inherited baseType actions & functions', async () => {
    const transport = new MockTransport([
      jsonResponse({ value: 5 }), // ResetQueue? Wait: ResetQueue is boolean
      jsonResponse({ value: 3 }), // inherited collection action ArchiveBatch
      jsonResponse({ value: [] }), // collection function FindByPriority
      jsonResponse({ value: 7 }), // inherited collection function CountArchived
      jsonResponse({ id: ORDER_ID, title: 'Approved', priority: 'High', orderDate: null }), // entity action Approve
      jsonResponse({ value: true }), // inherited entity action Archive
      jsonResponse({ value: ['a', 'b'] }), // entity function GetApproverTags
      jsonResponse({ value: ['created', 'archived'] }), // inherited entity function GetAuditTrail
      jsonResponse({ value: true }), // singleton inherited entity action Archive
      jsonResponse({ value: ['singleton-audit'] }), // singleton inherited entity function GetAuditTrail
      jsonResponse({ value: ['t1'] }), // navigated collection -> key -> entity function
      jsonResponse({ value: true }), // navigated single -> entity action VerifyContact
      jsonResponse({ value: 42 }), // navigated collection -> collection action BulkClose
    ]);

    const client = new OdataClient(opsSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });

    // Collection-bound action (own)
    const r1 = await client.entitysets('orders').action('ResetQueue', {
      headers: { 'X-Coll': 'act' },
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.data).toBe(5 as unknown as boolean); // mock returned 5; ensures unwrapping worked
    }
    expect(transport.requests[0]?.method).toBe('POST');
    expect(transport.requests[0]?.url).toBe(
      'https://api.example.com/odata/orders/Sales.Service.ResetQueue',
    );
    expect(transport.requests[0]?.headers['x-coll']).toBe('act');

    // Collection-bound action (inherited from BaseItem, optional param omitted)
    const r2 = await client.entitysets('orders').action('ArchiveBatch', { dryRun: true });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.data).toBe(3);
    }
    expect(transport.requests[1]?.url).toBe(
      'https://api.example.com/odata/orders/Sales.Service.ArchiveBatch',
    );
    expect(JSON.parse(transport.requests[1]!.body)).toEqual({ dryRun: true });

    // Collection-bound function (own, with enum, nav param, and YYYY-MM-DD-shaped Edm.String!)
    await client.entitysets('orders').function('FindByPriority', {
      priority: 'High',
      customer: CONTACT_ID,
      tag: '2026-11-23',
    });
    expect(transport.requests[2]?.method).toBe('GET');
    const collFnUrl = decodeURIComponent(transport.requests[2]!.url);
    expect(collFnUrl).toContain(
      "https://api.example.com/odata/orders/Sales.Service.FindByPriority(priority=Sales.Service.Priority'High',customer=@customer,tag='2026-11-23')",
    );
    expect(collFnUrl).toContain(`@customer={"@odata.id":"contacts(${CONTACT_ID})"}`);

    // Collection-bound function (inherited from BaseItem)
    const r4 = await client.entitysets('orders').function('CountArchived');
    expect(r4.ok).toBe(true);
    if (r4.ok) {
      expect(r4.data).toBe(7);
    }
    expect(transport.requests[3]?.url).toBe(
      'https://api.example.com/odata/orders/Sales.Service.CountArchived()',
    );

    // Entity-bound action (own, with entity param + optional string omitted)
    const orderEntity = client.entitysets('orders').key(ORDER_ID);
    const r5 = await orderEntity.action('Approve', { approver: CONTACT_ID });
    expect(r5.ok).toBe(true);
    if (r5.ok) {
      expect(r5.data.title).toBe('Approved');
    }
    expect(transport.requests[4]?.url).toBe(
      `https://api.example.com/odata/orders(${ORDER_ID})/Sales.Service.Approve`,
    );
    expect(JSON.parse(transport.requests[4]!.body)).toEqual({
      approver: { '@odata.id': `https://api.example.com/odata/contacts(${CONTACT_ID})` },
    });

    // Entity-bound action (inherited from BaseItem, optional param omitted, options passed)
    const r6 = await orderEntity.action('Archive', { headers: { 'If-Match': '*' } });
    expect(r6.ok).toBe(true);
    if (r6.ok) {
      expect(r6.data).toBe(true);
    }
    expect(transport.requests[5]?.url).toBe(
      `https://api.example.com/odata/orders(${ORDER_ID})/Sales.Service.Archive`,
    );
    expect(transport.requests[5]?.headers['if-match']).toBe('*');

    // Entity-bound function (own, with single-quote escape)
    const r7 = await orderEntity.function('GetApproverTags', { prefix: "team'A" });
    expect(r7.ok).toBe(true);
    if (r7.ok) {
      expect(r7.data).toEqual(['a', 'b']);
    }
    expect(decodeURIComponent(transport.requests[6]!.url)).toBe(
      `https://api.example.com/odata/orders(${ORDER_ID})/Sales.Service.GetApproverTags(prefix='team''A')`,
    );

    // Entity-bound function (inherited from BaseItem)
    const r8 = await orderEntity.function('GetAuditTrail');
    expect(r8.ok).toBe(true);
    if (r8.ok) {
      expect(r8.data).toEqual(['created', 'archived']);
    }
    expect(transport.requests[7]?.url).toBe(
      `https://api.example.com/odata/orders(${ORDER_ID})/Sales.Service.GetAuditTrail()`,
    );

    // Singleton-bound inherited action & function
    const featured = client.singletons('featuredOrder');
    await featured.action('Archive', { reason: 'stale' });
    expect(transport.requests[8]?.url).toBe(
      'https://api.example.com/odata/featuredOrder/Sales.Service.Archive',
    );
    await featured.function('GetAuditTrail');
    expect(transport.requests[9]?.url).toBe(
      'https://api.example.com/odata/featuredOrder/Sales.Service.GetAuditTrail()',
    );

    // Navigated collection -> key -> entity function
    const contactOrders = client.entitysets('contacts').key(CONTACT_ID).navigate('contact_orders');
    await contactOrders.key(ORDER_ID).function('GetApproverTags', { prefix: 'vip' });
    expect(decodeURIComponent(transport.requests[10]!.url)).toBe(
      `https://api.example.com/odata/contacts(${CONTACT_ID})/contact_orders(${ORDER_ID})/Sales.Service.GetApproverTags(prefix='vip')`,
    );

    // Navigated single -> entity action
    const orderContact = featured.navigate('order_contact');
    await orderContact.action('MergeNote', { note: 'verified' });
    expect(transport.requests[11]?.url).toBe(
      'https://api.example.com/odata/featuredOrder/order_contact/Sales.Service.MergeNote',
    );
    expect(JSON.parse(transport.requests[11]!.body)).toEqual({ note: 'verified' });

    // Navigated collection -> collection action
    await contactOrders.action('ArchiveBatch', { dryRun: false });
    expect(transport.requests[12]?.url).toBe(
      `https://api.example.com/odata/contacts(${CONTACT_ID})/contact_orders/Sales.Service.ArchiveBatch`,
    );
  });

  it('preserves entityTypeName on entity-returning actions/functions for batch b.ref(op)', () => {
    const captured: Operation<any, any, any>[] = [];
    const context: OperationContext = {
      baseUrl: 'https://api.example.com/odata',
      dialect: resolveDialect(),
      index: getSchemaIndex(opsSchema.runtime),
      defaultHeaders: {},
      transport: async () => noContentResponse(),
    };
    const fakeBatchExecutor: Executor<'batch'> = {
      mode: 'batch',
      context,
      execute(operation) {
        captured.push(operation);
        return {
          __batchOperation: true,
          id: `op_${captured.length}`,
          ...(operation.entityTypeName !== undefined
            ? { entityTypeName: operation.entityTypeName }
            : {}),
          operation,
        } as any;
      },
    };

    const root = createResourceRoot(opsSchema, fakeBatchExecutor);
    const op1 = root.action('CreateLeadOrder', {
      customer: CONTACT_ID,
      priority: 'High',
      title: 'From action',
    });
    const op2 = root.entitysets('orders').key(ORDER_ID).action('Approve', {
      approver: CONTACT_ID,
    });
    const op3 = root.function('WhoAmI');
    const op4 = root.entitysets('orders').function('FindByPriority', {
      priority: 'Low',
      tag: 't',
    });

    expect(op1.entityTypeName).toBe('Order');
    expect(op2.entityTypeName).toBe('Order');
    expect(op3.entityTypeName).toBeUndefined();
    expect(op4.entityTypeName).toBeUndefined();
    expect(captured[0]?.responseSpec).toBe('operation-entity');
    expect(captured[1]?.responseSpec).toBe('operation-entity');
    expect(captured[2]?.responseSpec).toBe('operation-value');
    expect(captured[3]?.responseSpec).toBe('collection');
  });

  it('disambiguates overloaded functions by parameter names and propagates AbortSignal on actions & functions', async () => {
    const overloadedSchema = defineSchema({
      namespace: 'Overload.Service',
      entityTypes: {
        Item: {
          keys: ['id'],
          properties: {
            id: { kind: 'primitive', type: 'Edm.String' },
            name: { kind: 'primitive', type: 'Edm.String' },
          },
        },
      },
      entitySets: {
        items: { entityType: 'Item' },
      },
    });
    // Add overloaded unbound + bound functions via createSchema + RuntimeSchema
    const runtimeWithOverloads: RuntimeSchema = {
      ...overloadedSchema.runtime,
      functions: [
        {
          kind: 'function',
          name: 'FindItem',
          isBound: false,
          parameters: {},
          returnType: { kind: 'entity', target: 'Item', collection: true },
        },
        {
          kind: 'function',
          name: 'FindItem',
          isBound: false,
          parameters: { code: { kind: 'primitive', type: 'Edm.String', nullable: false } },
          returnType: { kind: 'entity', target: 'Item' },
        },
        {
          kind: 'function',
          name: 'Check',
          isBound: true,
          bindingEntityType: 'Item',
          bindingCollection: false,
          parameters: { mode: { kind: 'primitive', type: 'Edm.String', nullable: false } },
          returnType: { kind: 'primitive', type: 'Edm.Boolean' },
        },
        {
          kind: 'function',
          name: 'Check',
          isBound: true,
          bindingEntityType: 'Item',
          bindingCollection: false,
          parameters: { count: { kind: 'primitive', type: 'Edm.Int32', nullable: false } },
          returnType: { kind: 'primitive', type: 'Edm.Int32' },
        },
      ],
      functionImports: {
        FindItem: 'Overload.Service.FindItem',
      },
    };
    type OverloadModel = {
      readonly entities: {
        readonly Item: {
          readonly properties: { readonly id: string; readonly name: string };
          readonly inputProperties: { readonly id: string; readonly name: string };
          readonly filterProps: Record<never, never>;
          readonly keys: { readonly id: string };
          readonly singleKey: string;
          readonly navigations: Record<never, never>;
          readonly entityActions: Record<never, never>;
          readonly collectionActions: Record<never, never>;
          readonly entityFunctions: {
            readonly Check:
              | { readonly params: { readonly mode: string }; readonly returnType: boolean }
              | { readonly params: { readonly count: number }; readonly returnType: number };
          };
          readonly collectionFunctions: Record<never, never>;
        };
      };
      readonly entitySets: { readonly items: 'Item' };
      readonly singletons: Record<never, never>;
      readonly unboundActions: Record<never, never>;
      readonly unboundFunctions: {
        readonly FindItem:
          | {
              readonly params: Record<never, never>;
              readonly returnType: readonly { readonly id: string; readonly name: string }[];
            }
          | {
              readonly params: { readonly code: string };
              readonly returnType: { readonly id: string; readonly name: string };
            };
      };
      readonly enums: Record<never, never>;
      readonly complexTypes: Record<never, never>;
    };
    const typedOverloadSchema = createSchema<OverloadModel>(runtimeWithOverloads);

    const transport = new MockTransport([
      jsonResponse({ value: [{ id: '1', name: 'One' }] }),
      jsonResponse({ id: '2', name: 'Two' }),
      jsonResponse({ value: true }),
      jsonResponse({ value: 9 }),
    ]);

    const client = new OdataClient(typedOverloadSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });

    const allItems = await client.function('FindItem');
    expect(allItems.ok).toBe(true);
    if (allItems.ok) {
      expect(allItems.data).toEqual([{ id: '1', name: 'One' }]);
    }
    expect(transport.requests[0]?.url).toBe('https://api.example.com/odata/FindItem()');

    const byCode = await client.function('FindItem', { code: "A'1" });
    expect(byCode.ok).toBe(true);
    if (byCode.ok) {
      expect(byCode.data).toEqual({ id: '2', name: 'Two' });
    }
    expect(decodeURIComponent(transport.requests[1]!.url)).toBe(
      "https://api.example.com/odata/FindItem(code='A''1')",
    );

    const checkBool = await client.entitysets('items').key('1').function('Check', { mode: 'fast' });
    expect(checkBool.ok).toBe(true);
    if (checkBool.ok) {
      expect(checkBool.data).toBe(true);
    }

    const checkInt = await client.entitysets('items').key('1').function('Check', { count: 3 });
    expect(checkInt.ok).toBe(true);
    if (checkInt.ok) {
      expect(checkInt.data).toBe(9);
    }

    // AbortSignal propagation on action and function
    const aborted = new AbortController();
    aborted.abort(new DOMException('Op aborted', 'AbortError'));
    const directClient = new OdataClient(opsSchema, {
      baseUrl: 'https://api.example.com/odata',
      transport: transport.fetch,
    });
    await expect(
      directClient.action('WhoAmIAction', { signal: aborted.signal }),
    ).rejects.toThrow('Op aborted');
    await expect(
      directClient.function('WhoAmI', { signal: aborted.signal }),
    ).rejects.toThrow('Op aborted');
  });
});
