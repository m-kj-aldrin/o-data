import { describe, test } from 'bun:test';
import { OdataClient } from '../../src/core/client.js';
import type { ResolveBatchOutput } from '../../src/core/batch.js';
import type { BatchOperation } from '../../src/core/operation.js';
import type { BatchRef } from '../../src/core/payload.js';
import type { CollectionResult, ODataResult } from '../../src/core/response.js';
import {
  createSchema,
  type EdmGuid,
  type FilterPropDescriptor,
  type OperationModel,
} from '../../src/schema.js';
import { MockTransport } from '../helpers/mock-transport.js';
import {
  expectType,
  type AssertEqual,
  type Expect,
} from '../helpers/type-assert.js';

export interface BatchBaseNode {
  readonly label: string | null;
}

export interface BatchContact {
  readonly contactid: EdmGuid;
  readonly fullname: string;
  readonly email: string | null;
}

export interface BatchIncident {
  readonly incidentid: EdmGuid;
  readonly title: string;
  readonly priority: number | null;
}

export interface BatchTestModel {
  readonly entities: {
    readonly BaseNode: {
      readonly properties: BatchBaseNode;
      readonly inputProperties: BatchBaseNode;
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
      readonly properties: BatchContact;
      readonly inputProperties: BatchContact;
      readonly filterProps: {
        readonly contactid: FilterPropDescriptor<'guid', EdmGuid, false>;
        readonly fullname: FilterPropDescriptor<'string', string, false>;
        readonly email: FilterPropDescriptor<'string', string, true>;
      };
      readonly keys: { readonly contactid: EdmGuid };
      readonly singleKey: EdmGuid;
      readonly navigations: {
        readonly contact_incidents: {
          readonly target: 'Incident';
          readonly collection: true;
          readonly nullable: false;
        };
      };
      readonly entityActions: Record<never, never>;
      readonly collectionActions: Record<never, never>;
      readonly entityFunctions: Record<never, never>;
      readonly collectionFunctions: Record<never, never>;
    };
    readonly Incident: {
      readonly properties: BatchIncident;
      readonly inputProperties: BatchIncident;
      readonly filterProps: {
        readonly incidentid: FilterPropDescriptor<'guid', EdmGuid, false>;
        readonly title: FilterPropDescriptor<'string', string, false>;
        readonly priority: FilterPropDescriptor<'number', number, true>;
      };
      readonly keys: { readonly incidentid: EdmGuid };
      readonly singleKey: EdmGuid;
      readonly navigations: {
        readonly incident_contact: {
          readonly target: 'Contact';
          readonly collection: false;
          readonly nullable: true;
        };
        readonly regarding_node: {
          readonly target: 'BaseNode';
          readonly collection: false;
          readonly nullable: true;
        };
      };
      readonly entityActions: {
        readonly Resolve: OperationModel<{ readonly note: string }, boolean>;
      };
      readonly collectionActions: Record<never, never>;
      readonly entityFunctions: Record<never, never>;
      readonly collectionFunctions: Record<never, never>;
    };
  };
  readonly entitySets: {
    readonly contacts: 'Contact';
    readonly incidents: 'Incident';
  };
  readonly singletons: Record<never, never>;
  readonly unboundActions: {
    readonly CreateContactAction: OperationModel<{ readonly fullname: string }, BatchContact>;
  };
  readonly unboundFunctions: {
    readonly WhoAmI: OperationModel<Record<never, never>, EdmGuid>;
  };
  readonly enums: Record<never, never>;
  readonly complexTypes: Record<never, never>;
}

const batchSchema = createSchema<BatchTestModel>({
  namespace: 'Batch.Model',
  enums: {},
  complexTypes: {},
  entityTypes: {
    BaseNode: {
      abstract: true,
      keys: [],
      properties: {
        label: { kind: 'primitive', type: 'Edm.String', nullable: true },
      },
      navigations: {},
    },
    Contact: {
      baseType: 'BaseNode',
      keys: [{ name: 'contactid', type: { kind: 'primitive', type: 'Edm.Guid' } }],
      properties: {
        contactid: { kind: 'primitive', type: 'Edm.Guid' },
        fullname: { kind: 'primitive', type: 'Edm.String' },
        email: { kind: 'primitive', type: 'Edm.String', nullable: true },
      },
      navigations: {
        contact_incidents: { target: 'Incident', collection: true },
      },
    },
    Incident: {
      baseType: 'BaseNode',
      keys: [{ name: 'incidentid', type: { kind: 'primitive', type: 'Edm.Guid' } }],
      properties: {
        incidentid: { kind: 'primitive', type: 'Edm.Guid' },
        title: { kind: 'primitive', type: 'Edm.String' },
        priority: { kind: 'primitive', type: 'Edm.Int32', nullable: true },
      },
      navigations: {
        incident_contact: { target: 'Contact', collection: false, nullable: true },
        regarding_node: { target: 'BaseNode', collection: false, nullable: true },
      },
    },
  },
  entitySets: {
    contacts: { entityType: 'Contact' },
    incidents: { entityType: 'Incident' },
  },
  singletons: {},
  actions: [
    {
      kind: 'action',
      name: 'CreateContactAction',
      isBound: false,
      parameters: { fullname: { kind: 'primitive', type: 'Edm.String' } },
      returnType: { kind: 'entity', target: 'Contact' },
    },
  ],
  functions: [
    {
      kind: 'function',
      name: 'WhoAmI',
      isBound: false,
      parameters: {},
      returnType: { kind: 'primitive', type: 'Edm.Guid' },
    },
  ],
  actionImports: { CreateContactAction: 'CreateContactAction' },
  functionImports: { WhoAmI: 'WhoAmI' },
});

const client = new OdataClient(batchSchema, {
  baseUrl: 'https://api.example.com/odata',
  transport: new MockTransport().fetch,
});

describe('$batch type-level contracts (Decision 3)', () => {
  test('infers named record, tuple, dynamic array, single op, and mixed literal shapes', () => {
    async function checkNamedRecord() {
      const res = await client.batch((b) => {
        const contact = b.entitysets('contacts').create(
          { fullname: 'Ada' },
          { select: ['fullname'], prefer: { return_representation: true } },
        );
        return {
          list: b.entitysets('incidents').query({ select: ['title'], top: 5 }),
          contact,
          incident: b.entitysets('incidents').create({
            title: 'Onboard Ada',
            incident_contact: b.ref(contact),
            regarding_node: b.ref(contact),
          }),
        };
      });

      if (res.ok) {
        expectType<
          Expect<AssertEqual<typeof res.data.list, CollectionResult<{ readonly title: string }>>>
        >(true);
        expectType<
          Expect<AssertEqual<typeof res.data.contact, ODataResult<{ readonly fullname: string }>>>
        >(true);
        expectType<
          Expect<AssertEqual<typeof res.data.incident, ODataResult<undefined>>>
        >(true);
      }
    }

    async function checkTuple() {
      const res = await client.batch((b) => [
        b.function('WhoAmI'),
        b.entitysets('contacts').create({ fullname: 'Tuple User' }),
        b.entitysets('incidents').query(),
      ] as const);

      if (res.ok) {
        expectType<
          Expect<
            AssertEqual<
              typeof res.data,
              [
                ODataResult<EdmGuid>,
                ODataResult<undefined>,
                CollectionResult<BatchIncident>,
              ]
            >
          >
        >(true);
      }
    }

    async function checkDynamicArray(titles: string[]) {
      const res = await client.batch((b) =>
        titles.map((title) => b.entitysets('incidents').create({ title })),
      );
      if (res.ok) {
        expectType<Expect<AssertEqual<typeof res.data, ODataResult<undefined>[]>>>(true);
      }
    }

    async function checkSingleOpAndMixed() {
      const single = await client.batch((b) => b.entitysets('contacts').query());
      if (single.ok) {
        expectType<Expect<AssertEqual<typeof single.data, CollectionResult<BatchContact>>>>(true);
      }

      const mixed = await client.batch((b) => ({
        label: 'batch-id' as const,
        createdAt: new Date(),
        who: b.function('WhoAmI'),
      }));
      if (mixed.ok) {
        expectType<
          Expect<
            AssertEqual<
              typeof mixed.data,
              {
                label: 'batch-id';
                createdAt: Date;
                who: ODataResult<EdmGuid>;
              }
            >
          >
        >(true);
      }
    }

    async function checkChangesetAndRecordErrors() {
      const res = await client.batch((b) =>
        b.changeset(() => ({
          contact: b.entitysets('contacts').create({ fullname: 'CS' }),
          incident: b.entitysets('incidents').create(
            { title: 'CS Inc' },
            { select: ['title'], prefer: { return_representation: true } },
          ),
        })),
      );
      if (res.ok) {
        expectType<Expect<AssertEqual<typeof res.data.contact, ODataResult<undefined>>>>(true);
        expectType<
          Expect<AssertEqual<typeof res.data.incident, ODataResult<{ readonly title: string }>>>
        >(true);
        // @ts-expect-error non-existent property on resolved batch record
        void res.data.doesNotExist;
      }
    }

    const req = client.buildBatchRequest((b) => ({
      c: b.entitysets('contacts').query(),
    }));
    expectType<Expect<AssertEqual<typeof req, Request>>>(true);

    // Direct ResolveBatchOutput checks
    type OpA = BatchOperation<string, never, ODataResult<string>>;
    type OpB = BatchOperation<number, never, ODataResult<number>>;
    type ResolvedTuple = ResolveBatchOutput<readonly [OpA, OpB]>;
    expectType<Expect<AssertEqual<ResolvedTuple, [ODataResult<string>, ODataResult<number>]>>>(true);

    void checkNamedRecord;
    void checkTuple;
    void checkDynamicArray;
    void checkSingleOpAndMixed;
    void checkChangesetAndRecordErrors;
  });

  test('enforces typed BatchRef<TEntityName> on navigations and rejects invalid refs/entity sets', () => {
    function checkBatchRefTypes() {
      client.buildBatchRequest((b) => {
        const contactCreate = b.entitysets('contacts').create({ fullname: 'Ada' });
        const contactFromAction = b.action('CreateContactAction', { fullname: 'Grace' });
        const incidentCreate = b.entitysets('incidents').create({ title: 'Ticket' });
        const queryOp = b.entitysets('contacts').query();

        const contactRef = b.ref(contactCreate);
        const actionContactRef = b.ref(contactFromAction);
        const incidentRef = b.ref(incidentCreate);

        expectType<Expect<AssertEqual<typeof contactRef, BatchRef<'Contact'>>>>(true);
        expectType<Expect<AssertEqual<typeof actionContactRef, BatchRef<'Contact'>>>>(true);
        expectType<Expect<AssertEqual<typeof incidentRef, BatchRef<'Incident'>>>>(true);

        // Valid usages
        b.entitysets('incidents').create({
          title: 'Valid bind',
          incident_contact: contactRef,
        });
        b.entitysets('incidents').create({
          title: 'Valid action bind',
          incident_contact: actionContactRef,
        });

        b.entitysets('incidents').create({
          title: 'Invalid bind',
          // @ts-expect-error wrong entity BatchRef<'Incident'> cannot bind to Contact navigation
          incident_contact: incidentRef,
        });

        // @ts-expect-error wrong entity BatchRef<'Contact'> cannot be added to Incident collection $ref
        b.entitysets('contacts').key('11111111-1111-1111-1111-111111111111').navigate('contact_incidents').ref.add(contactRef);

        // @ts-expect-error cannot pass GET query BatchOperation to b.ref()
        b.ref(queryOp);

        // @ts-expect-error unknown entitySet inside batch builder
        b.entitysets('nonexistent');

        return { contactCreate, incidentCreate };
      });
    }

    void checkBatchRefTypes;
  });
});
