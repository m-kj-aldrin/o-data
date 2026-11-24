import { describe, expect, test } from 'bun:test';
import {
  createFilterBuilder,
  extractFilterNode,
  isFilterExpr,
  serializeFilter,
  type FilterNode,
} from '../../src/core/filter.js';
import { defineSchema, getSchemaIndex } from '../../src/schema.js';

const testSchema = defineSchema({
  namespace: 'Example.Crm',
  alias: 'crm',
  enums: {
    Status: {
      members: { Active: 0, Inactive: 1 },
    },
    OrderState: {
      members: { Draft: 0, Confirmed: 1, Cancelled: 2 },
    },
    Flags: {
      isFlags: true,
      members: { None: 0, Read: 1, Write: 2, Admin: 4 },
      namespace: 'Example.Auth',
    },
  },
  complexTypes: {
    Address: {
      properties: {
        city: { kind: 'primitive', type: 'Edm.String' },
      },
    },
  },
  entityTypes: {
    BaseRecord: {
      abstract: true,
      properties: {
        id: { kind: 'primitive', type: 'Edm.Guid' },
        createdAt: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
      },
    },
    Account: {
      baseType: 'BaseRecord',
      properties: {
        name: { kind: 'primitive', type: 'Edm.String' },
        revenue: { kind: 'primitive', type: 'Edm.Decimal', nullable: true },
        isVerified: { kind: 'primitive', type: 'Edm.Boolean' },
        foundedOn: { kind: 'primitive', type: 'Edm.Date', nullable: true },
        supportWindow: { kind: 'primitive', type: 'Edm.Duration' },
        cutoffTime: { kind: 'primitive', type: 'Edm.TimeOfDay' },
        avatar: { kind: 'primitive', type: 'Edm.Binary', nullable: true },
        // Same property name as Contact.tag ('Edm.String') but typed differently ('Edm.Int32')
        code: { kind: 'primitive', type: 'Edm.Int32' },
      },
      navigations: {
        contacts: { target: 'Contact', collection: true },
        parentAccount: { target: 'Account', collection: false, nullable: true },
      },
    },
    Contact: {
      baseType: 'BaseRecord',
      properties: {
        fullName: { kind: 'primitive', type: 'Edm.String' },
        nickname: { kind: 'primitive', type: 'Edm.String', nullable: true },
        // Same property name as Account.code, intentionally typed as Edm.String here
        code: { kind: 'primitive', type: 'Edm.String' },
        status: { kind: 'enum', target: 'Status' },
        access: { kind: 'enum', target: 'Flags', nullable: true },
        address: { kind: 'complex', target: 'Address', nullable: true },
      },
      navigations: {
        primaryAccount: { target: 'Account', collection: false, nullable: true },
        manager: { target: 'Contact', collection: false, nullable: true },
        orders: { target: 'Order', collection: true },
      },
    },
    Order: {
      baseType: 'BaseRecord',
      properties: {
        orderNumber: { kind: 'primitive', type: 'Edm.String' },
        orderDate: { kind: 'primitive', type: 'Edm.Date' },
        priority: { kind: 'primitive', type: 'Edm.Int32' },
        state: { kind: 'enum', target: 'OrderState' },
      },
      navigations: {
        customer: { target: 'Contact', collection: false, nullable: false },
        lines: { target: 'OrderLine', collection: true },
      },
    },
    OrderLine: {
      keys: ['orderId', 'lineNo'],
      properties: {
        orderId: { kind: 'primitive', type: 'Edm.Guid' },
        lineNo: { kind: 'primitive', type: 'Edm.Int32' },
        sku: { kind: 'primitive', type: 'Edm.String' },
      },
    },
  },
  entitySets: {
    accounts: { entityType: 'Account' },
    contacts: { entityType: 'Contact' },
    orders: { entityType: 'Order' },
    order_lines: { entityType: 'OrderLine' },
  },
});

type TestModel = NonNullable<typeof testSchema._model>;
const index = getSchemaIndex(testSchema.runtime);

describe('FilterBuilder AST & serializeFilter', () => {
  test('builds immutable FilterNode AST and clones array/Date values', () => {
    const f = createFilterBuilder<TestModel, 'Contact'>('Contact', index);
    const statuses: Array<'Active' | 'Inactive'> = ['Active'];
    const expr1 = f.in('status', statuses);
    statuses.push('Inactive');

    const dateVal = new Date('2025-01-15T10:30:00Z');
    const expr2 = f.ge('createdAt', dateVal);
    dateVal.setUTCFullYear(2030);

    const combined = f.and(expr1, expr2);
    const node = extractFilterNode(combined);

    expect(isFilterExpr(combined)).toBe(true);
    expect(isFilterExpr({})).toBe(false);
    expect(() => extractFilterNode({} as never)).toThrow(/FilterExpr/);

    expect(Object.isFrozen(node)).toBe(true);
    expect(node.kind).toBe('logical');
    if (node.kind === 'logical') {
      expect(Object.isFrozen(node.nodes)).toBe(true);
      expect(node.nodes[0]?.kind).toBe('clause');
      if (node.nodes[0]?.kind === 'clause') {
        expect(Object.isFrozen(node.nodes[0].path)).toBe(true);
        expect(node.nodes[0].value).toEqual(['Active']);
      }
    }

    expect(serializeFilter(node, index)).toBe(
      "status in (Example.Crm.Status'Active') and createdAt ge 2025-01-15T10:30:00.000Z",
    );
  });

  test('serializes all scalar, date, guid, enum, string, and null clauses using schema TypeRef', () => {
    const fAccount = createFilterBuilder<TestModel, 'Account'>('Account', index);
    const id = '123e4567-e89b-12d3-a456-426614174000';

    const expr = fAccount.and(
      fAccount.eq('id', id),
      fAccount.eq('name', "O'Brien"),
      fAccount.contains('name', '2025-01-15'),
      fAccount.startswith('name', '$100'),
      fAccount.endswith('name', "Corp's"),
      fAccount.ne('revenue', null),
      fAccount.gt('revenue', 100.5),
      fAccount.eq('isVerified', true),
      fAccount.lt('foundedOn', '2025-06-01'),
      fAccount.le('supportWindow', 'PT2H'),
      fAccount.ge('cutoffTime', '17:30:00'),
      fAccount.eq('avatar', 'AQID'),
    );

    expect(serializeFilter(extractFilterNode(expr), index)).toBe(
      [
        `id eq ${id}`,
        "name eq 'O''Brien'",
        "contains(name,'2025-01-15')",
        "startswith(name,'$100')",
        "endswith(name,'Corp''s')",
        'revenue ne null',
        'revenue gt 100.5',
        'isVerified eq true',
        'foundedOn lt 2025-06-01',
        "supportWindow le duration'PT2H'",
        'cutoffTime ge 17:30:00',
        "avatar eq binary'AQID'",
      ].join(' and '),
    );
  });

  test('handles Edm.String containing YYYY-MM-DD vs Edm.Date without type guessing', () => {
    const fOrder = createFilterBuilder<TestModel, 'Order'>('Order', index);
    const expr = fOrder.and(
      fOrder.eq('orderNumber', '2025-01-15'),
      fOrder.eq('orderDate', '2025-01-15'),
    );
    expect(serializeFilter(extractFilterNode(expr), index)).toBe(
      "orderNumber eq '2025-01-15' and orderDate eq 2025-01-15",
    );
  });

  test('normalizes empty and single-item and/or/not expressions and parenthesizes mixed logical ops', () => {
    const f = createFilterBuilder<TestModel, 'Contact'>('Contact', index);

    expect(serializeFilter(extractFilterNode(f.and()), index)).toBe('');
    expect(serializeFilter(extractFilterNode(f.or([])), index)).toBe('');
    expect(serializeFilter(extractFilterNode(f.not(f.and())), index)).toBe('');

    // Single item and empty children collapse cleanly without dangling 'and' or '()'
    const dynamic: ReturnType<typeof f.eq>[] = [];
    const single = f.and(f.eq('fullName', 'Ada'), f.and(dynamic), f.or(...dynamic));
    expect(serializeFilter(extractFilterNode(single), index)).toBe("fullName eq 'Ada'");

    // Nested or inside and gets parenthesized; same-op and inside and does not add noisy parens
    const complex = f.and(
      f.eq('status', 'Active'),
      f.or(f.eq('code', 'A'), f.eq('code', 'B')),
      f.not(f.eq('nickname', null)),
      f.and(f.contains('fullName', 'Lovelace'), f.ne('access', 3)),
    );
    expect(serializeFilter(extractFilterNode(complex), index)).toBe(
      "status eq Example.Crm.Status'Active' and (code eq 'A' or code eq 'B') and not (nickname eq null) and contains(fullName,'Lovelace') and access ne Example.Auth.Flags'Read,Write'",
    );

    // Nested and inside or gets parenthesized
    const orWithAnd = f.or(
      f.eq('status', 'Inactive'),
      f.and(f.eq('code', 'X'), f.not(f.eq('code', 'Y'))),
    );
    expect(serializeFilter(extractFilterNode(orWithAnd), index)).toBe(
      "status eq Example.Crm.Status'Inactive' or (code eq 'X' and not (code eq 'Y'))",
    );
  });

  test('nav() captures target propType against target entity and supports chained single navs', () => {
    const fContact = createFilterBuilder<TestModel, 'Contact'>('Contact', index);

    // Contact.code is Edm.String while Account.code is Edm.Int32
    const expr = fContact.and(
      fContact.eq('code', '2025-01-15'),
      fContact.nav('primaryAccount', (a) =>
        a.and(
          a.eq('code', 42),
          a.nav('parentAccount', (p) => p.eq('foundedOn', '2020-05-01')),
        ),
      ),
      fContact.nav('manager', (m) => m.eq('status', 1)),
    );

    expect(serializeFilter(extractFilterNode(expr), index)).toBe(
      "code eq '2025-01-15' and primaryAccount/code eq 42 and primaryAccount/parentAccount/foundedOn eq 2020-05-01 and manager/status eq Example.Crm.Status'Inactive'",
    );
  });

  test('any() and all() allocate fresh lambda vars (p0, p1, ...) and prefix nested nav/lambda paths', () => {
    const fAccount = createFilterBuilder<TestModel, 'Account'>('Account', index);

    const nested = fAccount.any('contacts', (c) =>
      c.and(
        c.eq('status', 'Active'),
        c.nav('manager', (m) =>
          m.all('orders', (o) =>
            o.and(
              o.eq('state', 'Confirmed'),
              o.eq('orderDate', '2025-03-01'),
              o.any('lines', (l) => l.eq('sku', 'SKU-1')),
            ),
          ),
        ),
      ),
    );

    expect(serializeFilter(extractFilterNode(nested), index)).toBe(
      "contacts/any(p0:p0/status eq Example.Crm.Status'Active' and p0/manager/orders/all(p1:p1/state eq Example.Crm.OrderState'Confirmed' and p1/orderDate eq 2025-03-01 and p1/lines/any(p2:p2/sku eq 'SKU-1')))",
    );
  });

  test('supports nav() followed by any() and sibling lambdas with distinct variables', () => {
    const fOrder = createFilterBuilder<TestModel, 'Order'>('Order', index);
    const expr = fOrder.and(
      fOrder.nav('customer', (c) =>
        c.nav('primaryAccount', (a) =>
          a.any('contacts', (other) => other.eq('fullName', 'Ada')),
        ),
      ),
      fOrder.all('lines', (l) => l.gt('lineNo', 0)),
    );

    expect(serializeFilter(extractFilterNode(expr), index)).toBe(
      "customer/primaryAccount/contacts/any(p0:p0/fullName eq 'Ada') and lines/all(p1:p1/lineNo gt 0)",
    );
  });

  test('handles empty predicate in any() and rejects empty predicate in all()', () => {
    const fAccount = createFilterBuilder<TestModel, 'Account'>('Account', index);
    const anyEmpty = fAccount.any('contacts', (c) => c.and());
    expect(serializeFilter(extractFilterNode(anyEmpty), index)).toBe('contacts/any()');

    const allEmpty = fAccount.all('contacts', (c) => c.and());
    expect(() => serializeFilter(extractFilterNode(allEmpty), index)).toThrow(/all/);
  });

  test('validates runtime errors on invalid entity/property/nav/operator inputs', () => {
    expect(() => createFilterBuilder<TestModel, 'Contact'>('MissingEntity', index)).toThrow(
      /Unknown entity type/,
    );

    const fContact = createFilterBuilder<TestModel, 'Contact'>('Contact', index);
    expect(() => (fContact as unknown as { eq: (p: string, v: unknown) => unknown }).eq('missingProp', 1)).toThrow(
      /Unknown property/,
    );
    expect(() =>
      (fContact as unknown as { eq: (p: string, v: unknown) => unknown }).eq('address', {}),
    ).toThrow(/complex/);
    expect(() =>
      (fContact as unknown as { contains: (p: string, v: unknown) => unknown }).contains('status', 'A'),
    ).toThrow(/Edm\.String/);
    expect(() =>
      (fContact as unknown as { gt: (p: string, v: unknown) => unknown }).gt('status', 1),
    ).toThrow(/not supported/);
    expect(() =>
      (fContact as unknown as { gt: (p: string, v: unknown) => unknown }).gt('createdAt', null),
    ).toThrow(/non-null/);
    expect(() =>
      (fContact as unknown as { nav: (p: string, cb: (b: unknown) => unknown) => unknown }).nav(
        'orders',
        () => fContact.and(),
      ),
    ).toThrow(/collection/);
    expect(() =>
      (fContact as unknown as { any: (p: string, cb: (b: unknown) => unknown) => unknown }).any(
        'primaryAccount',
        () => fContact.and(),
      ),
    ).toThrow(/single-valued/);

    const manualInBad: FilterNode = {
      kind: 'clause',
      path: ['status'],
      propType: { kind: 'enum', target: 'Status' },
      op: 'in',
      value: 'not-array',
    };
    expect(() => serializeFilter(manualInBad, index)).toThrow(/array/);
  });
});
