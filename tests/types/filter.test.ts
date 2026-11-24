import { describe, expect, test } from 'bun:test';
import {
  createFilterBuilder,
  extractFilterNode,
  serializeFilter,
  type FilterBuilder,
  type FilterExpr,
} from '../../src/core/filter.js';
import {
  createSchema,
  defineSchema,
  getSchemaIndex,
  type EdmBinary,
  type EdmDate,
  type EdmDateTimeOffset,
  type EdmDuration,
  type EdmGuid,
  type EdmTimeOfDay,
  type FilterPropDescriptor,
  type RuntimeSchema,
} from '../../src/schema.js';
import { expectType } from '../helpers/type-assert.js';

// ============================================================================
// 1. Typed FilterBuilder over defineSchema Model
// ============================================================================

const handwrittenSchema = defineSchema({
  namespace: 'App.Sales',
  enums: {
    Status: {
      members: { Active: 0, Inactive: 1 },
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
    BaseItem: {
      abstract: true,
      properties: {
        id: { kind: 'primitive', type: 'Edm.Guid' },
        createdAt: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
      },
    },
    Contact: {
      baseType: 'BaseItem',
      properties: {
        email: { kind: 'primitive', type: 'Edm.String' },
        nickname: { kind: 'primitive', type: 'Edm.String', nullable: true },
        age: { kind: 'primitive', type: 'Edm.Int32', nullable: true },
        score: { kind: 'primitive', type: 'Edm.Double' },
        isVip: { kind: 'primitive', type: 'Edm.Boolean' },
        isDeleted: { kind: 'primitive', type: 'Edm.Boolean', nullable: true },
        birthDate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
        dueDate: { kind: 'primitive', type: 'Edm.Date' },
        preferredTime: { kind: 'primitive', type: 'Edm.TimeOfDay' },
        sla: { kind: 'primitive', type: 'Edm.Duration' },
        avatar: { kind: 'primitive', type: 'Edm.Binary' },
        status: { kind: 'enum', target: 'Status' },
        optStatus: { kind: 'enum', target: 'Status', nullable: true },
        address: { kind: 'complex', target: 'Address', nullable: true },
        extra: { kind: 'primitive', type: 'Edm.Untyped', nullable: true },
      },
      navigations: {
        manager: { target: 'Contact', collection: false, nullable: true },
        orders: { target: 'Order', collection: true },
      },
    },
    Order: {
      baseType: 'BaseItem',
      properties: {
        title: { kind: 'primitive', type: 'Edm.String' },
        priority: { kind: 'primitive', type: 'Edm.Int32' },
      },
      navigations: {
        customer: { target: 'Contact', collection: false, nullable: false },
      },
    },
  },
  entitySets: {
    contacts: { entityType: 'Contact' },
    orders: { entityType: 'Order' },
  },
});

type HandwrittenModel = NonNullable<typeof handwrittenSchema._model>;

function checkHandwrittenFilterTypes(f: FilterBuilder<HandwrittenModel, 'Contact'>): void {
  // Valid eq / ne (including null ONLY on nullable props)
  expectType<FilterExpr>(f.eq('email', 'ada@example.com'));
  expectType<FilterExpr>(f.eq('nickname', null));
  expectType<FilterExpr>(f.ne('age', null));
  expectType<FilterExpr>(f.eq('isDeleted', null));
  expectType<FilterExpr>(f.eq('birthDate', null));
  expectType<FilterExpr>(f.eq('optStatus', null));
  expectType<FilterExpr>(f.eq('status', 'Active'));
  expectType<FilterExpr>(f.eq('status', 1));
  expectType<FilterExpr>(f.eq('id', '123e4567-e89b-12d3-a456-426614174000'));
  expectType<FilterExpr>(f.eq('createdAt', new Date()));
  expectType<FilterExpr>(f.eq('createdAt', '2025-01-01T00:00:00Z'));

  // Valid gt / ge / lt / le on orderable kinds
  expectType<FilterExpr>(f.gt('score', 10));
  expectType<FilterExpr>(f.ge('age', 18));
  expectType<FilterExpr>(f.lt('dueDate', '2025-12-31'));
  expectType<FilterExpr>(f.le('createdAt', new Date()));
  expectType<FilterExpr>(f.gt('preferredTime', '08:00:00'));
  expectType<FilterExpr>(f.le('sla', 'PT4H'));
  expectType<FilterExpr>(f.gt('email', 'a'));

  // Valid in
  expectType<FilterExpr>(f.in('status', ['Active', 1]));
  expectType<FilterExpr>(f.in('nickname', ['Ada', null]));

  // Valid string predicates
  expectType<FilterExpr>(f.contains('email', '@example.com'));
  expectType<FilterExpr>(f.startswith('nickname', 'A'));
  expectType<FilterExpr>(f.endswith('email', '.org'));

  // Valid logical combinators (variadic, single, array, spread)
  const dynamicList: FilterExpr[] = [f.eq('isVip', true)];
  expectType<FilterExpr>(f.and(f.eq('email', 'a'), f.or(f.eq('score', 1), f.not(f.eq('age', null)))));
  expectType<FilterExpr>(f.and(dynamicList));
  expectType<FilterExpr>(f.or(...dynamicList));

  // Valid nav / any / all including self-referential recursive nav
  expectType<FilterExpr>(
    f.nav('manager', (m) =>
      m.nav('manager', (m2) => m2.any('orders', (o) => o.gt('priority', 2))),
    ),
  );
  expectType<FilterExpr>(
    f.all('orders', (o) => o.nav('customer', (c) => c.contains('email', 'example'))),
  );

  // @ts-expect-error non-nullable string must reject null
  f.eq('email', null);
  // @ts-expect-error non-nullable boolean must reject null
  f.ne('isVip', null);
  // @ts-expect-error non-nullable guid must reject null
  f.eq('id', null);
  // @ts-expect-error non-nullable enum must reject null
  f.eq('status', null);
  // @ts-expect-error non-nullable prop in() must reject null element
  f.in('email', ['a', null]);

  // @ts-expect-error complex property cannot be used in eq
  f.eq('address', null);
  // @ts-expect-error untyped property cannot be used in eq
  f.eq('extra', null);

  // @ts-expect-error gt must reject boolean properties
  f.gt('isVip', true);
  // @ts-expect-error ge must reject guid properties
  f.ge('id', '123e4567-e89b-12d3-a456-426614174000');
  // @ts-expect-error lt must reject binary properties
  f.lt('avatar', 'AQID');
  // @ts-expect-error le must reject enum properties
  f.le('status', 'Active');
  // @ts-expect-error gt must reject complex properties
  f.gt('address', { city: 'NY' });
  // @ts-expect-error gt must reject untyped properties
  f.gt('extra', 1);
  // @ts-expect-error gt must reject null even on nullable properties
  f.gt('age', null);
  // @ts-expect-error Edm.Date must reject Date instances
  f.gt('dueDate', new Date());

  // @ts-expect-error contains must reject numeric properties
  f.contains('score', '10');
  // @ts-expect-error startswith must reject boolean properties
  f.startswith('isVip', 'true');
  // @ts-expect-error endswith must reject enum properties
  f.endswith('status', 'Active');
  // @ts-expect-error contains must reject guid properties
  f.contains('id', '123');
  // @ts-expect-error contains must reject date properties
  f.contains('dueDate', '2025');
  // @ts-expect-error contains must reject non-string values
  f.contains('email', 123);

  // @ts-expect-error invalid enum member name must be rejected
  f.eq('status', 'Pending');

  // @ts-expect-error collection nav must be rejected by nav()
  f.nav('orders', (o) => o.gt('priority', 1));
  // @ts-expect-error unknown nav must be rejected by nav()
  f.nav('nonExistent', (x) => x.and());
  // @ts-expect-error single nav must be rejected by any()
  f.any('manager', (m) => m.eq('isVip', true));
  // @ts-expect-error single nav must be rejected by all()
  f.all('manager', (m) => m.eq('isVip', true));

  // @ts-expect-error inner lambda builder is narrowed to Order (does not have Contact.email)
  f.any('orders', (o) => o.eq('email', 'a'));
  // @ts-expect-error inner nav builder on Order.customer is narrowed to Contact (does not have Order.priority)
  f.all('orders', (o) => o.nav('customer', (c) => c.eq('priority', 1)));
}

// ============================================================================
// 2. Typed FilterBuilder over createSchema<FlatInterfaceModel>
// ============================================================================

interface FlatTicket {
  readonly ticketId: EdmGuid;
  readonly title: string;
  readonly openedOn: EdmDate;
  readonly updatedAt: EdmDateTimeOffset;
  readonly windowStart: EdmTimeOfDay;
  readonly responseSla: EdmDuration;
  readonly attachment: EdmBinary | null;
  readonly closed: boolean;
}

interface FlatServiceModel {
  readonly entities: {
    readonly Ticket: {
      readonly properties: FlatTicket;
      readonly inputProperties: FlatTicket;
      readonly filterProps: {
        readonly ticketId: FilterPropDescriptor<'guid', EdmGuid, false>;
        readonly title: FilterPropDescriptor<'string', string, false>;
        readonly openedOn: FilterPropDescriptor<'date', EdmDate, false>;
        readonly updatedAt: FilterPropDescriptor<'datetimeoffset', Date | EdmDateTimeOffset, false>;
        readonly windowStart: FilterPropDescriptor<'timeofday', EdmTimeOfDay, false>;
        readonly responseSla: FilterPropDescriptor<'duration', EdmDuration, false>;
        readonly attachment: FilterPropDescriptor<'binary', EdmBinary, true>;
        readonly closed: FilterPropDescriptor<'boolean', boolean, false>;
      };
      readonly keys: { readonly ticketId: EdmGuid };
      readonly singleKey: EdmGuid;
      readonly navigations: {};
      readonly entityActions: {};
      readonly collectionActions: {};
      readonly entityFunctions: {};
      readonly collectionFunctions: {};
    };
  };
  readonly entitySets: { readonly tickets: 'Ticket' };
  readonly singletons: {};
  readonly unboundActions: {};
  readonly unboundFunctions: {};
  readonly enums: {};
  readonly complexTypes: {};
}

const flatRuntime: RuntimeSchema = {
  namespace: 'Flat.Service',
  enums: {},
  complexTypes: {},
  entityTypes: {
    Ticket: {
      keys: [{ name: 'ticketId', type: { kind: 'primitive', type: 'Edm.Guid' } }],
      properties: {
        ticketId: { kind: 'primitive', type: 'Edm.Guid' },
        title: { kind: 'primitive', type: 'Edm.String' },
        openedOn: { kind: 'primitive', type: 'Edm.Date' },
        updatedAt: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
        windowStart: { kind: 'primitive', type: 'Edm.TimeOfDay' },
        responseSla: { kind: 'primitive', type: 'Edm.Duration' },
        attachment: { kind: 'primitive', type: 'Edm.Binary', nullable: true },
        closed: { kind: 'primitive', type: 'Edm.Boolean' },
      },
      navigations: {},
    },
  },
  entitySets: { tickets: { entityType: 'Ticket' } },
  singletons: {},
  actions: [],
  functions: [],
  actionImports: {},
  functionImports: {},
};

const flatSchema = createSchema<FlatServiceModel>(flatRuntime);
type FlatModel = NonNullable<typeof flatSchema._model>;

function checkFlatErrorCases(f: FilterBuilder<FlatModel, 'Ticket'>): void {
  // @ts-expect-error Ticket has no navigations
  f.nav('anything', (x) => x.and());
  // @ts-expect-error non-nullable openedOn rejects null
  f.eq('openedOn', null);
  // @ts-expect-error gt rejects closed (boolean)
  f.gt('closed', false);
}

describe('filter type tests runtime witness', () => {
  test('createFilterBuilder works cleanly with both defineSchema and createSchema models', () => {
    const hwIndex = getSchemaIndex(handwrittenSchema.runtime);
    const fHw = createFilterBuilder<HandwrittenModel, 'Contact'>('Contact', hwIndex);
    // Reference check functions without invoking error lines
    expect(typeof checkHandwrittenFilterTypes).toBe('function');
    expect(typeof checkFlatErrorCases).toBe('function');

    const expr = fHw.and(fHw.eq('email', 'ada@example.com'), fHw.eq('nickname', null));
    expect(serializeFilter(extractFilterNode(expr), hwIndex)).toBe(
      "email eq 'ada@example.com' and nickname eq null",
    );

    const fIndex = getSchemaIndex(flatSchema.runtime);
    const fFlat = createFilterBuilder<FlatModel, 'Ticket'>('Ticket', fIndex);
    const flatExpr = fFlat.and(
      fFlat.eq('openedOn', '2025-01-15'),
      fFlat.eq('attachment', null),
      fFlat.ge('updatedAt', new Date('2025-01-15T12:00:00Z')),
    );
    expect(serializeFilter(extractFilterNode(flatExpr), fIndex)).toBe(
      'openedOn eq 2025-01-15 and attachment eq null and updatedAt ge 2025-01-15T12:00:00.000Z',
    );
  });
});
