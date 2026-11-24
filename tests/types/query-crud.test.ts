import { describe, expect, test } from 'bun:test';
import type {
  CollectionQueryObject,
  CreateResult,
  QueryResultItem,
  SingleQueryObject,
  UpdateResult,
} from '../../src/core/query.js';
import type {
  BatchRef,
  CreateInput,
  EntityRefParam,
  NavBindTuple,
  UpdateInput,
} from '../../src/core/payload.js';
import type {
  BatchOperation,
  ExecReturn,
} from '../../src/core/operation.js';
import type { CollectionResult, ODataResult } from '../../src/core/response.js';
import {
  createSchema,
  type EdmDate,
  type EdmDateTimeOffset,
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
// Pre-resolved Flat ServiceModel Fixture (Decision 4)
// ============================================================================

export interface FlatContact {
  readonly contactid: EdmGuid;
  readonly fullname: string;
  readonly birthdate: EdmDate | null;
  readonly modifiedon: EdmDateTimeOffset;
}

export interface FlatContactInput {
  readonly contactid: EdmGuid;
  readonly fullname: string;
  readonly birthdate: EdmDate | null;
  readonly modifiedon: Date | EdmDateTimeOffset;
}

export interface FlatTicket {
  readonly ticketid: EdmGuid;
  readonly title: string;
  readonly priority: number;
}

export interface FlatOrderLine {
  readonly orderId: string;
  readonly lineNo: number;
  readonly sku: string;
}

export interface FlatAbstractNode {
  readonly label: string | null;
}

export interface FlatServiceModel {
  readonly entities: {
    readonly AbstractNode: {
      readonly properties: FlatAbstractNode;
      readonly inputProperties: FlatAbstractNode;
      readonly filterProps: {
        readonly label: FilterPropDescriptor<'string', string, true>;
      };
      readonly keys: Record<never, never>;
      readonly singleKey: never;
      readonly navigations: Record<never, never>;
      readonly entityActions: Record<never, never>;
      readonly collectionActions: Record<never, never>;
      readonly entityFunctions: Record<never, never>;
      readonly collectionFunctions: Record<never, never>;
    };
    readonly Contact: {
      readonly properties: FlatContact;
      readonly inputProperties: FlatContactInput;
      readonly filterProps: {
        readonly contactid: FilterPropDescriptor<'guid', EdmGuid, false>;
        readonly fullname: FilterPropDescriptor<'string', string, false>;
        readonly birthdate: FilterPropDescriptor<'date', EdmDate, true>;
        readonly modifiedon: FilterPropDescriptor<'datetimeoffset', Date | EdmDateTimeOffset, false>;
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
      readonly entityActions: Record<never, never>;
      readonly collectionActions: Record<never, never>;
      readonly entityFunctions: Record<never, never>;
      readonly collectionFunctions: Record<never, never>;
    };
    readonly Ticket: {
      readonly properties: FlatTicket;
      readonly inputProperties: FlatTicket;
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
        readonly primary_contact: {
          readonly target: 'Contact';
          readonly collection: false;
          readonly nullable: false;
        };
        readonly regarding_node: {
          readonly target: 'AbstractNode';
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
        readonly Close: OperationModel<{}, void>;
      };
      readonly collectionActions: Record<never, never>;
      readonly entityFunctions: Record<never, never>;
      readonly collectionFunctions: Record<never, never>;
    };
    readonly OrderLine: {
      readonly properties: FlatOrderLine;
      readonly inputProperties: FlatOrderLine;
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
  readonly unboundActions: Record<never, never>;
  readonly unboundFunctions: Record<never, never>;
  readonly enums: Record<never, never>;
  readonly complexTypes: Record<never, never>;
}

const dummyRuntime: RuntimeSchema = {
  namespace: 'Flat.Service',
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

const schema = createSchema<FlatServiceModel>(dummyRuntime);
type Model = NonNullable<typeof schema._model>;

// ============================================================================
// 1. QueryResultItem Narrowing (select, expand, nested expand, nullability)
// ============================================================================

type _FullTicket = Expect<AssertEqual<QueryResultItem<Model, 'Ticket'>, FlatTicket>>;

type _SelectedTicket = Expect<
  AssertEqual<
    QueryResultItem<Model, 'Ticket', { readonly select: readonly ['ticketid', 'title'] }>,
    Pick<FlatTicket, 'ticketid' | 'title'>
  >
>;

type _ExpandedTicket = Expect<
  AssertEqual<
    QueryResultItem<
      Model,
      'Ticket',
      {
        readonly select: readonly ['title'];
        readonly expand: {
          readonly ticket_contact: {
            readonly select: readonly ['fullname'];
            readonly expand: {
              readonly parent_contact: true;
            };
          };
          readonly primary_contact: {
            readonly select: readonly ['contactid'];
          };
          readonly ticket_lines: {
            readonly select: readonly ['sku'];
            readonly skip: 10;
          };
        };
      }
    >,
    Pick<FlatTicket, 'title'> & {
      readonly ticket_contact:
        | (Pick<FlatContact, 'fullname'> & {
            readonly parent_contact: FlatContact | null;
          })
        | null;
      readonly primary_contact: Pick<FlatContact, 'contactid'>;
      readonly ticket_lines: Pick<FlatOrderLine, 'sku'>[];
    }
  >
>;

// Widened query object must not trigger TS2589 on self-referential Contact -> parent_contact
type _WidenedContactQuery = Expect<
  AssertEqual<
    QueryResultItem<Model, 'Contact', CollectionQueryObject<Model, 'Contact'>>,
    FlatContact
  >
>;

// ============================================================================
// 2. CreateResult & UpdateResult Narrowing (Pitfall: select + return_representation)
// ============================================================================

type _CreateVoid = Expect<AssertEqual<CreateResult<Model, 'Ticket'>, undefined>>;
type _CreateEmptyOpts = Expect<AssertEqual<CreateResult<Model, 'Ticket', {}>, undefined>>;
type _CreateReturnRep = Expect<
  AssertEqual<
    CreateResult<Model, 'Ticket', { readonly prefer: { readonly return_representation: true } }>,
    FlatTicket
  >
>;
type _CreateSelectOnly = Expect<
  AssertEqual<
    CreateResult<Model, 'Ticket', { readonly select: readonly ['title'] }>,
    Pick<FlatTicket, 'title'>
  >
>;
type _CreateSelectAndReturnRep = Expect<
  AssertEqual<
    CreateResult<
      Model,
      'Ticket',
      {
        readonly select: readonly ['ticketid', 'title'];
        readonly prefer: { readonly return_representation: true };
      }
    >,
    Pick<FlatTicket, 'ticketid' | 'title'>
  >
>;
type _UpdateSelectAndReturnRep = Expect<
  AssertEqual<
    UpdateResult<
      Model,
      'Ticket',
      {
        readonly select: readonly ['title'];
        readonly expand: { readonly ticket_contact: { readonly select: readonly ['fullname'] } };
        readonly prefer: { readonly return_representation: true };
      }
    >,
    Pick<FlatTicket, 'title'> & {
      readonly ticket_contact: Pick<FlatContact, 'fullname'> | null;
    }
  >
>;

// ============================================================================
// 3. CollectionResult.next? & ExecReturn Types
// ============================================================================

type SuccessBranch = Extract<CollectionResult<FlatTicket>, { readonly ok: true }>;
type _NextIsOptional = ExpectFalse<
  AssertExtends<SuccessBranch['next'], NonNullable<SuccessBranch['next']>>
>;

type _DirectExec = Expect<
  AssertEqual<ExecReturn<'direct', ODataResult<FlatTicket>, 'Ticket'>, Promise<ODataResult<FlatTicket>>>
>;
type _BatchExec = Expect<
  AssertEqual<
    ExecReturn<'batch', ODataResult<FlatTicket>, 'Ticket'>,
    BatchOperation<FlatTicket, 'Ticket', ODataResult<FlatTicket>>
  >
>;

// ============================================================================
// 4. CreateInput, UpdateInput, EntityRefParam & Negative Tests
// ============================================================================

function _compileTimeAssertions(
  contactRef: BatchRef<'Contact'>,
  ticketRef: BatchRef<'Ticket'>,
  orderLineRef: BatchRef<'OrderLine'>,
): void {
  const validCreate: CreateInput<Model, 'Ticket'> = {
    title: '$100 refund',
    priority: 1,
    ticket_contact: contactRef,
    primary_contact: ['contacts', '00000000-0000-0000-0000-000000000001'],
    regarding_node: contactRef, // abstract base accepts concrete BatchRef
    ticket_lines: [orderLineRef, { orderId: 'o1', lineNo: 1 }, { orderId: 'o1', lineNo: 2, sku: 'S1' }],
  };
  expectType<CreateInput<Model, 'Ticket'>>(validCreate);

  const validDeepContactCreate: CreateInput<Model, 'Contact'> = {
    fullname: 'Ada',
    birthdate: '1815-12-10',
    modifiedon: new Date(),
    parent_contact: {
      fullname: 'Byron',
    },
  };
  expectType<CreateInput<Model, 'Contact'>>(validDeepContactCreate);

  const validUpdate: UpdateInput<Model, 'Ticket'> = {
    title: 'Updated',
    ticket_contact: null,
    ticket_lines: [{ orderId: 'o1', lineNo: 1, sku: 'NEW' }],
  };
  expectType<UpdateInput<Model, 'Ticket'>>(validUpdate);

  const validEntityRef: EntityRefParam<Model, 'OrderLine'> = { orderId: 'o1', lineNo: 1 };
  expectType<EntityRefParam<Model, 'OrderLine'>>(validEntityRef);

  const validTupleRef: NavBindTuple = ['contacts', '123'];
  expectType<NavBindTuple>(validTupleRef);

  // Negative type tests (@ts-expect-error)
  const _badBatchRefTarget: CreateInput<Model, 'Ticket'> = {
    // @ts-expect-error Ticket BatchRef cannot bind to Contact navigation
    ticket_contact: ticketRef,
  };

  const _badEdmDateInCreate: CreateInput<Model, 'Contact'> = {
    // @ts-expect-error Edm.Date must not accept Date instance
    birthdate: new Date(),
  };

  const _badSelectProp: SingleQueryObject<Model, 'Ticket'> = {
    // @ts-expect-error unknown property in select
    select: ['nonexistent'],
  };

  const _badOrderByProp: CollectionQueryObject<Model, 'Ticket'> = {
    // @ts-expect-error unknown property in orderby
    orderby: ['nonexistent', 'asc'],
  };

  const _badExpandNav: CollectionQueryObject<Model, 'Ticket'> = {
    expand: {
      // @ts-expect-error unknown navigation in expand
      nonexistent_nav: true,
    },
  };

  const _badSingleNavFilter: SingleQueryObject<Model, 'Ticket'> = {
    expand: {
      ticket_contact: {
        // @ts-expect-error SingleQueryObject on single nav does not expose filter
        filter: (f) => f.eq('fullname', 'Ada'),
      },
    },
  };

  expectType<CreateInput<Model, 'Ticket'>>(_badBatchRefTarget);
  expectType<CreateInput<Model, 'Contact'>>(_badEdmDateInCreate);
  expectType<SingleQueryObject<Model, 'Ticket'>>(_badSelectProp);
  expectType<CollectionQueryObject<Model, 'Ticket'>>(_badOrderByProp);
  expectType<CollectionQueryObject<Model, 'Ticket'>>(_badExpandNav);
  expectType<SingleQueryObject<Model, 'Ticket'>>(_badSingleNavFilter);
}

describe('M3 compile-time type tests', () => {
  test('all static type assertions compile cleanly', () => {
    expect(typeof _compileTimeAssertions).toBe('function');
  });
});
