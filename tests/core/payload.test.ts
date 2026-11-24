import { describe, expect, it } from 'bun:test';
import {
  BATCH_REF_SYMBOL,
  createBatchRef,
  isBatchRef,
  resolveBatchRefsInPayload,
  resolveEntityRefToODataId,
  serializeActionBody,
  serializeEntityPayload,
  serializeFunctionCallSegment,
  serializeRefPayload,
} from '../../src/core/payload.js';
import { resolveDialect } from '../../src/core/dialect.js';
import type { BatchOperation } from '../../src/core/operation.js';
import type { ODataResult } from '../../src/core/response.js';
import { defineSchema, getSchemaIndex } from '../../src/schema.js';

const testSchema = defineSchema({
  namespace: 'Sales.Model',
  enums: {
    Priority: {
      members: { Low: 0, Normal: 1, High: 2 },
    },
  },
  complexTypes: {
    Address: {
      properties: {
        street: { kind: 'primitive', type: 'Edm.String' },
        city: { kind: 'primitive', type: 'Edm.String' },
      },
    },
  },
  entityTypes: {
    AbstractNode: {
      abstract: true,
      properties: {
        label: { kind: 'primitive', type: 'Edm.String', nullable: true },
      },
    },
    Contact: {
      baseType: 'AbstractNode',
      keys: ['contactid'],
      properties: {
        contactid: { kind: 'primitive', type: 'Edm.Guid' },
        fullname: { kind: 'primitive', type: 'Edm.String' },
        birthdate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
        modifiedon: { kind: 'primitive', type: 'Edm.DateTimeOffset', nullable: true },
        address: { kind: 'complex', target: 'Address', nullable: true },
      },
      navigations: {
        contact_orders: { target: 'Order', collection: true },
      },
    },
    Account: {
      baseType: 'AbstractNode',
      keys: ['accountid'],
      properties: {
        accountid: { kind: 'primitive', type: 'Edm.String' },
        name: { kind: 'primitive', type: 'Edm.String' },
      },
    },
    Order: {
      keys: ['orderid'],
      properties: {
        orderid: { kind: 'primitive', type: 'Edm.Guid' },
        title: { kind: 'primitive', type: 'Edm.String' },
        priority: { kind: 'enum', target: 'Priority' },
        duedate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
      },
      navigations: {
        customer_contact: { target: 'Contact', collection: false, nullable: true },
        regarding_node: { target: 'AbstractNode', collection: false, nullable: true },
        order_lines: { target: 'OrderLine', collection: true },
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
    Referral: {
      keys: ['id'],
      properties: {
        id: { kind: 'primitive', type: 'Edm.Int32' },
      },
      navigations: {
        primary_partner: { target: 'Partner', collection: false, nullable: true },
        unmapped_partner: { target: 'Partner', collection: false, nullable: true },
      },
    },
  },
  entitySets: {
    contacts: { entityType: 'Contact' },
    accounts: { entityType: 'Account' },
    orders: { entityType: 'Order' },
    order_lines: { entityType: 'OrderLine' },
    partners_a: { entityType: 'Partner' },
    partners_b: { entityType: 'Partner' },
    referrals: {
      entityType: 'Referral',
      navigationBindings: {
        primary_partner: 'partners_a',
      },
    },
  },
  actions: {
    AssignOrder: {
      isBound: false,
      parameters: {
        order: { kind: 'entity', target: 'Order', nullable: false },
        assignee: { kind: 'entity', target: 'Contact', nullable: true },
        priority: { kind: 'enum', target: 'Priority', nullable: false },
        effectiveDate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
        note: { kind: 'primitive', type: 'Edm.String', nullable: true },
      },
    },
  },
  functions: {
    WhoAmI: {
      isBound: false,
      parameters: {},
      returnType: { kind: 'primitive', type: 'Edm.Guid' },
    },
    FindOrders: {
      isBound: false,
      parameters: {
        queryText: { kind: 'primitive', type: 'Edm.String', nullable: false },
        contactId: { kind: 'primitive', type: 'Edm.Guid', nullable: false },
        since: { kind: 'primitive', type: 'Edm.Date', nullable: false },
        priority: { kind: 'enum', target: 'Priority', nullable: false },
        customer: { kind: 'entity', target: 'Contact', nullable: true },
      },
      returnType: { kind: 'entity', target: 'Order', collection: true },
    },
  },
});

const index = getSchemaIndex(testSchema.runtime);

const makeFakeBatchOp = <TEntityName extends string>(
  id: string,
  entityTypeName: TEntityName,
): BatchOperation<unknown, TEntityName, ODataResult<unknown>> => ({
  __batchOperation: true,
  id,
  entityTypeName,
  operation: {
    method: 'POST',
    path: 'contacts',
    responseSpec: 'single',
    requiresChangeset: true,
    entityTypeName,
  },
});

describe('BatchRef tokens & non-inspection of $-prefixed strings', () => {
  it('creates branded BatchRefs via unique Symbol and never treats strings as BatchRefs', () => {
    const contactOp = makeFakeBatchOp('op-1', 'Contact');
    const ref = createBatchRef(contactOp, 'Contact');

    expect(isBatchRef(ref)).toBe(true);
    expect(ref.__odataBatchRef).toBe('Contact');
    expect(ref[BATCH_REF_SYMBOL]).toBe(true);
    expect(ref.operation).toBe(contactOp);

    // Regression: strings starting with '$' and plain objects without Symbol are never BatchRefs
    expect(isBatchRef('$100 refund')).toBe(false);
    expect(isBatchRef('$1')).toBe(false);
    expect(isBatchRef('$select')).toBe(false);
    expect(isBatchRef({ __odataBatchRef: 'Contact' })).toBe(false);
    expect(isBatchRef(null)).toBe(false);
  });

  it('replaces BatchRefs recursively without touching "$100 refund" strings or mutating input', () => {
    const contactRef = createBatchRef(makeFakeBatchOp('c1', 'Contact'), 'Contact');
    const lineRef = createBatchRef(makeFakeBatchOp('l1', 'OrderLine'), 'OrderLine');

    const payload = {
      title: '$100 refund',
      code: '$1',
      'customer_contact@odata.bind': contactRef,
      'order_lines@odata.bind': [lineRef, "order_lines(orderId='o1',lineNo=1)"],
      nested: {
        comment: '$250 credit',
        target: { '@odata.id': contactRef },
      },
    };

    const resolved = resolveBatchRefsInPayload(payload, (r) =>
      r === contactRef ? '$1' : '$2',
    );

    expect(resolved).toEqual({
      title: '$100 refund',
      code: '$1',
      'customer_contact@odata.bind': '$1',
      'order_lines@odata.bind': ['$2', "order_lines(orderId='o1',lineNo=1)"],
      nested: {
        comment: '$250 credit',
        target: { '@odata.id': '$1' },
      },
    });
    // Original object remained unmodified
    expect(isBatchRef(payload['customer_contact@odata.bind'])).toBe(true);
  });
});

describe('serializeEntityPayload', () => {
  const v401 = resolveDialect('odata-4.01');
  const v40 = resolveDialect('odata-4.0');
  const dynamics = resolveDialect('dynamics');

  it('serializes scalars, dates, enums, complex types, single/collection binds, and deep inserts', () => {
    const contactGuid = '11111111-1111-1111-1111-111111111111';
    const contactBatchRef = createBatchRef(makeFakeBatchOp('c1', 'Contact'), 'Contact');

    const res = serializeEntityPayload({
      mode: 'create',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: {
        title: '$100 refund',
        priority: 2, // enum number -> 'High'
        duedate: '2026-05-01',
        customer_contact: contactGuid,
        order_lines: [
          { orderId: 'o-1', lineNo: 1, sku: 'SKU-1' },
          { orderId: 'o-1', lineNo: 2, sku: 'SKU-2' },
        ],
      },
      index,
      dialect: v401,
    });

    expect(res.hasBodyFields).toBe(true);
    expect(res.hasBatchRefs).toBe(false);
    expect(res.nullNavDeletes).toEqual([]);
    expect(res.body).toEqual({
      title: '$100 refund',
      priority: 'High',
      duedate: '2026-05-01',
      'customer_contact@odata.bind': `contacts(${contactGuid})`,
      order_lines: [
        { orderId: 'o-1', lineNo: 1, sku: 'SKU-1' },
        { orderId: 'o-1', lineNo: 2, sku: 'SKU-2' },
      ],
    });

    // Collection bind with BatchRef + NavBindTuple
    const res2 = serializeEntityPayload({
      mode: 'create',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: {
        title: 'Batch Order',
        customer_contact: contactBatchRef,
        order_lines: [['order_lines', { orderId: 'o-2', lineNo: 3 }]],
      },
      index,
      dialect: v401,
    });

    expect(res2.hasBatchRefs).toBe(true);
    expect(res2.body['customer_contact@odata.bind']).toBe(contactBatchRef);
    expect(res2.body['order_lines@odata.bind']).toEqual([
      "order_lines(orderId='o-2',lineNo=3)",
    ]);
  });

  it('handles abstract navigation targets via tuple, BatchRef, or deep insert, and rejects bare key', () => {
    const contactBatchRef = createBatchRef(makeFakeBatchOp('c1', 'Contact'), 'Contact');

    expect(() =>
      serializeEntityPayload({
        mode: 'create',
        entityTypeName: 'Order',
        containerName: 'orders',
        data: {
          title: 'Bad bare abstract bind',
          regarding_node: 'acc-1',
        },
        index,
        dialect: v401,
      }),
    ).toThrow('abstract or has no unique entity set');

    const withTuple = serializeEntityPayload({
      mode: 'create',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: {
        regarding_node: ['accounts', "O'1"],
      },
      index,
      dialect: v401,
    });
    expect(withTuple.body).toEqual({
      'regarding_node@odata.bind': "accounts('O''1')",
    });

    const withRef = serializeEntityPayload({
      mode: 'create',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: {
        regarding_node: contactBatchRef,
      },
      index,
      dialect: v401,
    });
    expect(withRef.hasBatchRefs).toBe(true);
    expect(withRef.body['regarding_node@odata.bind']).toBe(contactBatchRef);

    const withDeep = serializeEntityPayload({
      mode: 'create',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: {
        regarding_node: {
          '@odata.type': '#Sales.Model.Contact',
          fullname: 'Ada Lovelace',
          modifiedon: new Date('2026-01-15T12:00:00.000Z'),
        },
      },
      index,
      dialect: v401,
    });
    expect(withDeep.body).toEqual({
      regarding_node: {
        '@odata.type': '#Sales.Model.Contact',
        fullname: 'Ada Lovelace',
        modifiedon: '2026-01-15T12:00:00.000Z',
      },
    });
  });

  it('respects NavigationPropertyBinding for ambiguous multi-set targets', () => {
    const mapped = serializeEntityPayload({
      mode: 'create',
      entityTypeName: 'Referral',
      containerName: 'referrals',
      data: { primary_partner: 7 },
      index,
      dialect: v401,
    });
    expect(mapped.body).toEqual({ 'primary_partner@odata.bind': 'partners_a(7)' });

    expect(() =>
      serializeEntityPayload({
        mode: 'create',
        entityTypeName: 'Referral',
        containerName: 'referrals',
        data: { unmapped_partner: 7 },
        index,
        dialect: v401,
      }),
    ).toThrow('abstract or has no unique entity set');
  });

  it('handles null single navigation updates per dialect.nullNavMode', () => {
    const patchNull = serializeEntityPayload({
      mode: 'update',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: { title: 'Cleared', customer_contact: null },
      index,
      dialect: dynamics,
    });
    expect(patchNull.body).toEqual({
      title: 'Cleared',
      'customer_contact@odata.bind': null,
    });
    expect(patchNull.nullNavDeletes).toEqual([]);

    const deleteRefOnly = serializeEntityPayload({
      mode: 'update',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: { customer_contact: null },
      index,
      dialect: v40,
    });
    expect(deleteRefOnly.body).toEqual({});
    expect(deleteRefOnly.hasBodyFields).toBe(false);
    expect(deleteRefOnly.nullNavDeletes).toEqual(['customer_contact']);

    // Collection pure-replace objects and empty array on update
    const replaceLines = serializeEntityPayload({
      mode: 'update',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: {
        order_lines: [{ orderId: 'o-1', lineNo: 1, sku: 'REPLACED' }],
      },
      index,
      dialect: v401,
    });
    expect(replaceLines.body).toEqual({
      order_lines: [{ orderId: 'o-1', lineNo: 1, sku: 'REPLACED' }],
    });

    const clearLines = serializeEntityPayload({
      mode: 'update',
      entityTypeName: 'Order',
      containerName: 'orders',
      data: { order_lines: [] },
      index,
      dialect: v401,
    });
    expect(clearLines.body).toEqual({ order_lines: [] });
  });
});

describe('$ref payload, serializeActionBody & serializeFunctionCallSegment', () => {
  it('serializes $ref payloads for single and composite keys', () => {
    expect(
      serializeRefPayload(
        'contacts',
        '11111111-1111-1111-1111-111111111111',
        'https://api.example.com/odata/',
        index,
      ),
    ).toEqual({
      '@odata.id':
        'https://api.example.com/odata/contacts(11111111-1111-1111-1111-111111111111)',
    });

    expect(
      serializeRefPayload(
        'order_lines',
        { orderId: "O'1", lineNo: 3 },
        undefined,
        index,
      ),
    ).toEqual({
      '@odata.id': "order_lines(orderId='O''1',lineNo=3)",
    });

    // resolveEntityRefToODataId extracts key from entity payload
    expect(
      resolveEntityRefToODataId(
        { orderId: 'o1', lineNo: 2, sku: 'ABC' },
        'OrderLine',
        undefined,
        'https://api.example.com/odata',
        index,
      ),
    ).toBe("https://api.example.com/odata/order_lines(orderId='o1',lineNo=2)");
  });

  it('serializes Action body with navigation params, BatchRef, enums, dates, and skipped undefined params', () => {
    const opDef = index.resolveUnboundAction('AssignOrder')!;
    const contactRef = createBatchRef(makeFakeBatchOp('c1', 'Contact'), 'Contact');

    const res = serializeActionBody(
      {
        order: '22222222-2222-2222-2222-222222222222',
        assignee: contactRef,
        priority: 'High',
        effectiveDate: '2026-07-04',
        note: undefined,
      },
      opDef,
      'https://api.example.com/odata',
      index,
    );

    expect(res.hasBatchRefs).toBe(true);
    expect(res.body).toEqual({
      order: {
        '@odata.id':
          'https://api.example.com/odata/orders(22222222-2222-2222-2222-222222222222)',
      },
      assignee: {
        '@odata.id': contactRef,
      },
      priority: 'High',
      effectiveDate: '2026-07-04',
    });
    expect('note' in res.body).toBe(false);
  });

  it('serializes Function call segments for 0-param calls, quotes, GUIDs, dates, enums, and nav params', () => {
    const whoAmI = index.resolveUnboundFunction('WhoAmI')!;
    expect(serializeFunctionCallSegment('WhoAmI', undefined, whoAmI, index)).toBe('WhoAmI()');
    expect(serializeFunctionCallSegment('WhoAmI', {}, whoAmI, index)).toBe('WhoAmI()');

    const findOrders = index.resolveUnboundFunction('FindOrders')!;
    const contactGuid = '33333333-3333-3333-3333-333333333333';
    const segment = serializeFunctionCallSegment(
      'FindOrders',
      {
        queryText: "O'Reilly",
        contactId: contactGuid,
        since: '2026-03-10',
        priority: 2,
        customer: ['contacts', contactGuid],
      },
      findOrders,
      index,
    );

    expect(segment).toBe(
      `FindOrders(queryText='O''Reilly',contactId=${contactGuid},since=2026-03-10,priority=Sales.Model.Priority'High',customer=@customer)?@customer=${encodeURIComponent(
        JSON.stringify({ '@odata.id': `contacts(${contactGuid})` }),
      )}`,
    );

    // Optional customer omitted (undefined)
    const withoutCustomer = serializeFunctionCallSegment(
      'FindOrders',
      {
        queryText: '2026-03-10', // Edm.String looking like YYYY-MM-DD stays quoted!
        contactId: contactGuid,
        since: '2026-03-10',
        priority: 'Normal',
        customer: undefined,
      },
      findOrders,
      index,
    );

    expect(withoutCustomer).toBe(
      `FindOrders(queryText='2026-03-10',contactId=${contactGuid},since=2026-03-10,priority=Sales.Model.Priority'Normal')`,
    );
  });
});
