import { describe, expect, test } from 'bun:test';
import {
  createSchema,
  defineSchema,
  getSchemaIndex,
  type RuntimeSchema,
  type ServiceModel,
} from '../../src/schema.js';

describe('createSchema & defineSchema builders', () => {
  test('createSchema wraps RuntimeSchema without mutating or copying unnecessarily', () => {
    const runtime: RuntimeSchema = {
      namespace: 'Test',
      enums: {},
      complexTypes: {},
      entityTypes: {
        Item: {
          keys: [{ name: 'id', type: { kind: 'primitive', type: 'Edm.String' } }],
          properties: { id: { kind: 'primitive', type: 'Edm.String' } },
          navigations: {},
        },
      },
      entitySets: { items: { entityType: 'Item' } },
      singletons: {},
      actions: [],
      functions: [],
      actionImports: {},
      functionImports: {},
    };

    const typed = createSchema<ServiceModel>(runtime);
    expect(typed.runtime).toBe(runtime);
  });

  test('defineSchema supports optional alias, key inference from id, composite keys, inheritance, and bound/unbound ops', () => {
    const schema = defineSchema({
      namespace: 'Acme.Sales',
      enums: {
        OrderState: {
          members: { Draft: 0, Confirmed: 1 },
        },
      },
      complexTypes: {
        BaseMoney: {
          properties: {
            currency: { kind: 'primitive', type: 'Edm.String' },
            amount: { kind: 'primitive', type: 'Edm.Int32' },
          },
        },
        Money: {
          baseType: 'BaseMoney',
          properties: {
            amount: { kind: 'primitive', type: 'Edm.Decimal' },
          },
        },
      },
      entityTypes: {
        BaseEntity: {
          abstract: true,
          properties: {
            id: { kind: 'primitive', type: 'Edm.Guid' },
            createdAt: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
          },
          entityActions: {
            Touch: {
              returnType: { kind: 'primitive', type: 'Edm.Boolean' },
            },
          },
        },
        Order: {
          baseType: 'BaseEntity',
          properties: {
            orderNumber: { kind: 'primitive', type: 'Edm.String' },
            orderDate: { kind: 'primitive', type: 'Edm.Date' },
            state: { kind: 'enum', target: 'OrderState' },
            total: { kind: 'complex', target: 'Money' },
          },
          navigations: {
            lines: { target: 'OrderLine', collection: true },
          },
          collectionFunctions: {
            ByDate: {
              parameters: { onDate: { kind: 'primitive', type: 'Edm.Date' } },
              returnType: { kind: 'entity', target: 'Order', collection: true },
            },
          },
        },
        OrderLine: {
          keys: ['orderId', 'lineNo'],
          properties: {
            orderId: { kind: 'primitive', type: 'Edm.Guid' },
            lineNo: { kind: 'primitive', type: 'Edm.Int32' },
            sku: { kind: 'primitive', type: 'Edm.String' },
          },
          navigations: {
            order: { target: 'Order', nullable: false },
          },
        },
      },
      entitySets: {
        orders: {
          entityType: 'Order',
          navigationBindings: { lines: 'order_lines' },
        },
        order_lines: {
          entityType: 'OrderLine',
        },
      },
      singletons: {
        featured_order: {
          entityType: 'Order',
        },
      },
      actions: {
        Order_Confirm: {
          name: 'Confirm',
          isBound: true,
          bindingEntityType: 'Order',
          bindingCollection: false,
          parameters: {
            note: { kind: 'primitive', type: 'Edm.String', nullable: true },
          },
        },
        RebuildIndex: {
          isBound: false,
          parameters: {},
          returnType: { kind: 'primitive', type: 'Edm.Int32' },
        },
      },
      functions: {
        ServerTime: {
          isBound: false,
          returnType: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
        },
      },
    });

    expect(schema.runtime.namespace).toBe('Acme.Sales');
    expect(schema.runtime.alias).toBeUndefined();
    expect('alias' in schema.runtime).toBe(false);

    // Key inference on BaseEntity, inherited on Order, composite on OrderLine
    expect(schema.runtime.entityTypes.BaseEntity?.keys).toEqual([
      { name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } },
    ]);
    expect(schema.runtime.entityTypes.Order?.keys).toEqual([]);
    expect(schema.runtime.entityTypes.OrderLine?.keys).toEqual([
      { name: 'orderId', type: { kind: 'primitive', type: 'Edm.Guid' } },
      { name: 'lineNo', type: { kind: 'primitive', type: 'Edm.Int32' } },
    ]);

    // Auto-generated actionImports / functionImports for unbound ops
    expect(schema.runtime.actionImports).toEqual({ RebuildIndex: 'RebuildIndex' });
    expect(schema.runtime.functionImports).toEqual({ ServerTime: 'ServerTime' });

    const index = getSchemaIndex(schema.runtime);
    expect(index.getEntityType('Order')?.keys).toEqual([
      { name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } },
    ]);
    expect(index.resolveBoundAction('Order', 'Touch', false)?.name).toBe('Touch');
    expect(index.resolveBoundAction('Order', 'Confirm', false)?.name).toBe('Confirm');
    expect(index.resolveBoundFunction('Order', 'ByDate', true)?.name).toBe('ByDate');
    expect(index.resolveUnboundAction('RebuildIndex')?.name).toBe('RebuildIndex');
    expect(index.resolveUnboundFunction('ServerTime')?.name).toBe('ServerTime');
    expect(index.resolveNavigationTargetEntitySet('orders', 'lines')).toBe('order_lines');
  });

  test('defineSchema preserves explicit alias, actionImports, functionImports, and throws on unknown explicit key property', () => {
    const withAlias = defineSchema({
      namespace: 'Org.Service',
      alias: 'svc',
      entityTypes: {
        User: {
          properties: {
            id: { kind: 'primitive', type: 'Edm.Int32' },
          },
        },
      },
      entitySets: {
        users: { entityType: 'svc.User' },
      },
      actions: {
        PingInternal: {
          isBound: false,
          parameters: {},
        },
      },
      actionImports: {
        Ping: 'PingInternal',
      },
    });

    expect(withAlias.runtime.alias).toBe('svc');
    expect(withAlias.runtime.entitySets.users?.entityType).toBe('User');
    expect(withAlias.runtime.actionImports).toEqual({ Ping: 'PingInternal' });

    expect(() =>
      defineSchema({
        namespace: 'Broken',
        entityTypes: {
          Thing: {
            keys: ['missingKey'],
            properties: { id: { kind: 'primitive', type: 'Edm.String' } },
          },
        },
      }),
    ).toThrow(/missingKey/);
  });
});
