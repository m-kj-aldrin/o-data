import { describe, expect, test } from 'bun:test';
import { OdataClient } from '../../src/core/client.js';
import type { BatchOperation, Executor } from '../../src/core/operation.js';
import { createBatchRef, type BatchRef } from '../../src/core/payload.js';
import {
  createResourceRoot,
  type CollectionResource,
  type EntityResource,
  type NavigationCollectionResource,
  type NavigationSingleResource,
  type SingletonResource,
} from '../../src/core/resources.js';
import type { CollectionResult, ODataResult } from '../../src/core/response.js';
import {
  createSchema,
  defineSchema,
  type EdmDate,
  type EdmGuid,
  type FilterPropDescriptor,
  type OperationModel,
  type RuntimeSchema,
} from '../../src/schema.js';
import {
  expectType,
  type AssertEqual,
  type AssertExtends,
  type Expect,
  type ExpectFalse,
} from '../helpers/type-assert.js';

// ============================================================================
// 1. Flat Pre-Resolved Schema Fixture (Zero Deep Conditional Recursion)
// ============================================================================

export interface ResContact {
  readonly contactid: EdmGuid;
  readonly fullname: string;
  readonly birthdate: EdmDate | null;
}

export interface ResTicket {
  readonly ticketid: EdmGuid;
  readonly title: string;
  readonly priority: number;
}

export interface ResOrderLine {
  readonly orderId: string;
  readonly lineNo: number;
  readonly sku: string;
}

export interface ResSummary {
  readonly count: number;
  readonly label: string;
}

export interface FlatResServiceModel {
  readonly entities: {
    readonly Contact: {
      readonly properties: ResContact;
      readonly inputProperties: ResContact;
      readonly filterProps: {
        readonly contactid: FilterPropDescriptor<'guid', EdmGuid, false>;
        readonly fullname: FilterPropDescriptor<'string', string, false>;
        readonly birthdate: FilterPropDescriptor<'date', EdmDate, true>;
      };
      readonly keys: { readonly contactid: EdmGuid };
      readonly singleKey: EdmGuid;
      readonly navigations: {
        readonly parent_contact: {
          readonly target: 'Contact';
          readonly collection: false;
          readonly nullable: true;
        };
        readonly contact_tickets: {
          readonly target: 'Ticket';
          readonly collection: true;
          readonly nullable: false;
        };
      };
      readonly entityActions: {
        readonly Ping: OperationModel<{ readonly note?: string | null }, boolean>;
      };
      readonly collectionActions: {
        readonly ImportBatch: OperationModel<{ readonly source: string }, number>;
      };
      readonly entityFunctions: {
        readonly GetSummary: OperationModel<Record<never, never>, ResSummary>;
      };
      readonly collectionFunctions: {
        readonly ActiveContacts: OperationModel<Record<never, never>, readonly ResContact[]>;
      };
    };
    readonly Ticket: {
      readonly properties: ResTicket;
      readonly inputProperties: ResTicket;
      readonly filterProps: {
        readonly ticketid: FilterPropDescriptor<'guid', EdmGuid, false>;
        readonly title: FilterPropDescriptor<'string', string, false>;
        readonly priority: FilterPropDescriptor<'number', number, false>;
      };
      readonly keys: { readonly ticketid: EdmGuid };
      readonly singleKey: EdmGuid;
      readonly navigations: {
        readonly ticket_contact: {
          readonly target: 'Contact';
          readonly collection: false;
          readonly nullable: true;
        };
        readonly ticket_lines: {
          readonly target: 'OrderLine';
          readonly collection: true;
          readonly nullable: false;
        };
      };
      readonly entityActions: {
        readonly Close: OperationModel<Record<never, never>, void>;
        readonly Escalate: OperationModel<{ readonly level: number }, ResTicket>;
      };
      readonly collectionActions: Record<never, never>;
      readonly entityFunctions: Record<never, never>;
      readonly collectionFunctions: {
        readonly OpenTickets: OperationModel<Record<never, never>, readonly ResTicket[]>;
      };
    };
    readonly OrderLine: {
      readonly properties: ResOrderLine;
      readonly inputProperties: ResOrderLine;
      readonly filterProps: {
        readonly orderId: FilterPropDescriptor<'string', string, false>;
        readonly lineNo: FilterPropDescriptor<'number', number, false>;
        readonly sku: FilterPropDescriptor<'string', string, false>;
      };
      readonly keys: { readonly orderId: string; readonly lineNo: number };
      readonly singleKey: never;
      readonly navigations: Record<never, never>;
      readonly entityActions: Record<never, never>;
      readonly collectionActions: Record<never, never>;
      readonly entityFunctions: Record<never, never>;
      readonly collectionFunctions: Record<never, never>;
    };
  };
  readonly entitySets: {
    readonly contacts: 'Contact';
    readonly tickets: 'Ticket';
    readonly order_lines: 'OrderLine';
  };
  readonly singletons: {
    readonly me: 'Contact';
  };
  readonly unboundActions: {
    readonly SpawnTicket: OperationModel<{ readonly title: string }, ResTicket>;
    readonly ResetAll: OperationModel<Record<never, never>, void>;
  };
  readonly unboundFunctions: {
    readonly WhoAmI: OperationModel<Record<never, never>, EdmGuid>;
    readonly FindContact: OperationModel<{ readonly id: EdmGuid }, ResContact | null>;
  };
  readonly enums: Record<never, never>;
  readonly complexTypes: {
    readonly Summary: ResSummary;
  };
}

const dummyRuntime: RuntimeSchema = {
  namespace: 'Flat.Res',
  enums: {},
  complexTypes: {},
  entityTypes: {},
  entitySets: {},
  singletons: {},
  actions: [],
  functions: [],
  actionImports: {},
  functionImports: {},
};

const flatSchema = createSchema<FlatResServiceModel>(dummyRuntime);

// Also verify defineSchema inheritance + inherited bound operation typing
const inheritedSchema = defineSchema({
  namespace: 'Inherited.Res',
  entityTypes: {
    BaseEntity: {
      abstract: true,
      keys: ['id'],
      properties: {
        id: { kind: 'primitive', type: 'Edm.Guid' },
        name: { kind: 'primitive', type: 'Edm.String' },
      },
      entityActions: {
        Touch: {
          returnType: { kind: 'primitive', type: 'Edm.Boolean' },
        },
      },
      entityFunctions: {
        Describe: {
          returnType: { kind: 'primitive', type: 'Edm.String' },
        },
      },
    },
    Account: {
      baseType: 'BaseEntity',
      properties: {
        tier: { kind: 'primitive', type: 'Edm.Int32' },
      },
      navigations: {
        primary_contact: { target: 'BaseEntity', collection: false, nullable: true },
      },
    },
  },
  entitySets: {
    accounts: { entityType: 'Account' },
  },
});

function _typeAssertions(
  client: OdataClient<FlatResServiceModel>,
  batchExec: Executor<'batch'>,
  inheritedClient: OdataClient<NonNullable<typeof inheritedSchema._model>>,
): void {
  const contacts = client.entitysets('contacts');
  expectType<CollectionResource<FlatResServiceModel, 'Contact', 'direct'>>(contacts);

  const me = client.singletons('me');
  expectType<SingletonResource<FlatResServiceModel, 'Contact', 'direct'>>(me);

  // Query narrowing + optional CollectionResult.next?
  const q1 = contacts.query({
    select: ['contactid', 'fullname'],
    expand: { parent_contact: { select: ['fullname'] } },
  });
  type Q1Data = Extract<Awaited<typeof q1>, { readonly ok: true }>['data'];
  type _CheckQ1 = Expect<
    AssertEqual<
      Q1Data,
      Array<
        Pick<ResContact, 'contactid' | 'fullname'> & {
          readonly parent_contact: Pick<ResContact, 'fullname'> | null;
        }
      >
    >
  >;
  type Q1Success = Extract<Awaited<typeof q1>, { readonly ok: true }>;
  type _CheckQ1NextOpt = ExpectFalse<
    AssertExtends<Q1Success['next'], NonNullable<Q1Success['next']>>
  >;

  // Widened & optional query arguments plus nested filter contextual typing
  const maybeQuery = undefined as
    | { readonly select?: readonly ('contactid' | 'fullname')[] }
    | undefined;
  const qMaybe = contacts.query(maybeQuery);
  expectType<Promise<CollectionResult<ResContact>>>(qMaybe);

  const qNested = contacts.query({
    select: ['contactid'],
    filter: (f) => f.eq('fullname', 'Ada'),
    expand: {
      contact_tickets: {
        select: ['title'],
        filter: (tf) => tf.gt('priority', 2),
        skip: 5,
      },
    },
  });
  type QNestedData = Extract<Awaited<typeof qNested>, { readonly ok: true }>['data'];
  type _CheckQNested = Expect<
    AssertEqual<
      QNestedData,
      Array<
        Pick<ResContact, 'contactid'> & {
          readonly contact_tickets: Pick<ResTicket, 'title'>[];
        }
      >
    >
  >;

  // Paginate returns AsyncIterable in direct mode
  const paged = contacts.paginate({ select: ['fullname'] });
  expectType<AsyncIterable<CollectionResult<Pick<ResContact, 'fullname'>>>>(paged);

  // Create overloads: void, select, return_representation, select + return_representation
  const cVoid = contacts.create({ fullname: 'Ada' });
  expectType<Promise<ODataResult<undefined>>>(cVoid);

  const cSelect = contacts.create({ fullname: 'Ada' }, { select: ['fullname'] });
  expectType<Promise<ODataResult<Pick<ResContact, 'fullname'>>>>(cSelect);

  const cRep = contacts.create(
    { fullname: 'Ada' },
    { prefer: { return_representation: true } },
  );
  expectType<Promise<ODataResult<ResContact>>>(cRep);

  const cBoth2 = contacts.create(
    { fullname: 'Ada' },
    { select: ['contactid'], prefer: { return_representation: true } },
  );
  expectType<Promise<ODataResult<Pick<ResContact, 'contactid'>>>>(cBoth2);

  const cBoth3 = contacts.create(
    { fullname: 'Ada' },
    { select: ['contactid'] },
    { prefer: { return_representation: true }, headers: { 'X-A': '1' } },
  );
  expectType<Promise<ODataResult<Pick<ResContact, 'contactid'>>>>(cBoth3);

  const cMinimal = contacts.create(
    { fullname: 'Ada' },
    { select: ['contactid'] },
    { prefer: { return_representation: false } },
  );
  expectType<Promise<ODataResult<undefined>>>(cMinimal);

  // Update overloads
  const contact = contacts.key('11111111-1111-1111-1111-111111111111');
  expectType<EntityResource<FlatResServiceModel, 'Contact', 'direct'>>(contact);
  const uBoth = contact.update(
    { fullname: 'Ada 2' },
    { select: ['fullname'] },
    { prefer: { return_representation: true }, headers: { 'If-Match': '*' } },
  );
  expectType<Promise<ODataResult<Pick<ResContact, 'fullname'>>>>(uBoth);

  // Navigation preserves target entity & scopes chained actions/functions/keys/refs
  const ticketsNav = contact.navigate('contact_tickets');
  expectType<NavigationCollectionResource<FlatResServiceModel, 'Ticket', 'direct'>>(ticketsNav);
  const openTicketsRes = ticketsNav.function('OpenTickets');
  expectType<Promise<CollectionResult<ResTicket>>>(openTicketsRes);

  const navigatedTicket = ticketsNav.key('22222222-2222-2222-2222-222222222222');
  expectType<EntityResource<FlatResServiceModel, 'Ticket', 'direct'>>(navigatedTicket);
  const escalated = navigatedTicket.action('Escalate', { level: 2 });
  expectType<Promise<ODataResult<ResTicket>>>(escalated);

  const backToContact = navigatedTicket.navigate('ticket_contact');
  expectType<NavigationSingleResource<FlatResServiceModel, 'Contact', 'direct'>>(backToContact);
  const summary = backToContact.function('GetSummary');
  expectType<Promise<ODataResult<ResSummary>>>(summary);

  // Operations: zero-param, optional-only, entity-return, void, primitive, nullable entity
  const who = client.function('WhoAmI');
  expectType<Promise<ODataResult<EdmGuid>>>(who);
  const whoWithOpts = client.function('WhoAmI', { headers: { 'X-Id': '1' } });
  expectType<Promise<ODataResult<EdmGuid>>>(whoWithOpts);
  const reset = client.action('ResetAll');
  expectType<Promise<ODataResult<void>>>(reset);
  const ping0 = contact.action('Ping');
  const pingOpts = contact.action('Ping', { headers: { 'X-Ping': '1' } });
  const pingParam = contact.action('Ping', { note: 'hi' });
  expectType<Promise<ODataResult<boolean>>>(ping0);
  expectType<Promise<ODataResult<boolean>>>(pingOpts);
  expectType<Promise<ODataResult<boolean>>>(pingParam);

  const found = client.function('FindContact', { id: '11111111-1111-1111-1111-111111111111' });
  expectType<Promise<ODataResult<ResContact | null>>>(found);

  // Inherited baseType bound ops
  const acc = inheritedClient.entitysets('accounts').key('11111111-1111-1111-1111-111111111111');
  expectType<Promise<ODataResult<boolean>>>(acc.action('Touch'));
  expectType<Promise<ODataResult<string>>>(acc.function('Describe'));

  // Batch mode preserves TEntityName on create & entity-returning actions for BatchRef
  const batchRoot = createResourceRoot(flatSchema, batchExec);
  const bContactOp = batchRoot.entitysets('contacts').create({ fullname: 'Ada' });
  const bTicketOp = batchRoot.action('SpawnTicket', { title: 'From Action' });
  const bEscalateOp = batchRoot
    .entitysets('tickets')
    .key('22222222-2222-2222-2222-222222222222')
    .action('Escalate', { level: 1 });
  const bCloseOp = batchRoot
    .entitysets('tickets')
    .key('22222222-2222-2222-2222-222222222222')
    .action('Close');

  expectType<BatchOperation<undefined, 'Contact', ODataResult<undefined>>>(bContactOp);
  expectType<BatchOperation<ResTicket, 'Ticket', ODataResult<ResTicket>>>(bTicketOp);
  expectType<BatchOperation<ResTicket, 'Ticket', ODataResult<ResTicket>>>(bEscalateOp);
  expectType<BatchOperation<void, never, ODataResult<void>>>(bCloseOp);

  const bContactRef = createBatchRef(bContactOp);
  const bTicketRef = createBatchRef(bTicketOp);
  expectType<BatchRef<'Contact'>>(bContactRef);
  expectType<BatchRef<'Ticket'>>(bTicketRef);

  batchRoot.entitysets('tickets').create({
    title: 'Linked',
    ticket_contact: bContactRef,
  });

  // ============================================================================
  // Negative Compile-Time Tests (@ts-expect-error)
  // ============================================================================

  // @ts-expect-error unknown entityset
  client.entitysets('nonexistent');

  // @ts-expect-error unknown singleton
  client.singletons('nonexistent');

  // @ts-expect-error composite-key entity cannot accept bare string key
  client.entitysets('order_lines').key('only-one');

  // @ts-expect-error composite-key entity missing lineNo
  client.entitysets('order_lines').key({ orderId: 'o1' });

  // @ts-expect-error singletons cannot be deleted
  me.delete();

  // @ts-expect-error paginate() is only supported on direct mode, not batch
  batchRoot.entitysets('contacts').paginate();

  // @ts-expect-error required parameter action cannot omit params
  client.action('SpawnTicket');

  // @ts-expect-error wrong parameter type on entity action
  navigatedTicket.action('Escalate', { level: 'high' });

  // @ts-expect-error action defined on Ticket is not available on Contact
  contact.action('Escalate', { level: 1 });

  // @ts-expect-error collection action cannot be invoked on EntityResource
  contact.action('ImportBatch', { source: 'csv' });

  // @ts-expect-error entity action cannot be invoked on CollectionResource
  contacts.action('Ping');

  // @ts-expect-error single nav ref exposes set/delete, not add
  backToContact.ref.add('1111');

  // @ts-expect-error collection nav ref exposes add/remove, not set
  ticketsNav.ref.set('2222');

  // @ts-expect-error Ticket BatchRef cannot bind to Contact navigation
  batchRoot.entitysets('tickets').create({ title: 'Bad', ticket_contact: bTicketRef });
}

describe('M4 resource tree compile-time type tests', () => {
  test('all static assertions and @ts-expect-error negatives compile cleanly', () => {
    expect(typeof _typeAssertions).toBe('function');
  });
});
