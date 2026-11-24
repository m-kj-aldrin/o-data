import { describe, test } from 'bun:test';
import {
  createSchema,
  defineSchema,
  type EdmBinary,
  type EdmDate,
  type EdmDateTimeOffset,
  type EdmDuration,
  type EdmGuid,
  type EdmTimeOfDay,
  type EntityTypeFromEntitySet,
  type FilterPropDescriptor,
  type OperationModel,
  type RuntimeSchema,
  type ServiceModel,
  type TypedSchema,
} from '../../src/schema.js';
import {
  expectType,
  type AssertEqual,
  type AssertExtends,
  type Expect,
  type IsNever,
} from '../helpers/type-assert.js';

// ============================================================================
// 1. Decision 2 & createSchema Flat Interface Contract
// ============================================================================

export interface GeneratedAddress {
  readonly street: string;
  readonly zip: string | null;
}

export interface GeneratedContact {
  readonly contactid: EdmGuid;
  readonly fullname: string;
  readonly birthdate: EdmDate | null;
  readonly modifiedon: EdmDateTimeOffset;
  readonly address: GeneratedAddress | null;
}

export interface GeneratedContactInput {
  readonly contactid: EdmGuid;
  readonly fullname: string;
  readonly birthdate: EdmDate | null;
  readonly modifiedon: Date | EdmDateTimeOffset;
  readonly address: GeneratedAddress | null;
}

export interface SendNoteParams {
  readonly subject: string;
  readonly targetContact?: string | null;
}

export interface GeneratedOrderLine {
  readonly orderId: EdmGuid;
  readonly lineNo: number;
  readonly sku: string;
}

export interface GeneratedServiceModel {
  readonly entities: {
    readonly Contact: {
      readonly properties: GeneratedContact;
      readonly inputProperties: GeneratedContactInput;
      readonly filterProps: {
        readonly contactid: FilterPropDescriptor<'guid', EdmGuid, false>;
        readonly fullname: FilterPropDescriptor<'string', string, false>;
        readonly birthdate: FilterPropDescriptor<'date', EdmDate, true>;
        readonly modifiedon: FilterPropDescriptor<'datetimeoffset', Date | EdmDateTimeOffset, false>;
        readonly address: FilterPropDescriptor<'complex', GeneratedAddress, true>;
      };
      readonly keys: { readonly contactid: EdmGuid };
      readonly singleKey: EdmGuid;
      readonly navigations: {
        readonly parentcontact: {
          readonly target: 'Contact';
          readonly collection: false;
          readonly nullable: true;
        };
      };
      readonly entityActions: {
        readonly SendNote: OperationModel<SendNoteParams, GeneratedContact>;
      };
      readonly collectionActions: {};
      readonly entityFunctions: {};
      readonly collectionFunctions: {};
    };
    readonly OrderLine: {
      readonly properties: GeneratedOrderLine;
      readonly inputProperties: GeneratedOrderLine;
      readonly filterProps: {
        readonly orderId: FilterPropDescriptor<'guid', EdmGuid, false>;
        readonly lineNo: FilterPropDescriptor<'number', number, false>;
        readonly sku: FilterPropDescriptor<'string', string, false>;
      };
      readonly keys: { readonly orderId: EdmGuid; readonly lineNo: number };
      readonly singleKey: never;
      readonly navigations: {};
      readonly entityActions: {};
      readonly collectionActions: {};
      readonly entityFunctions: {};
      readonly collectionFunctions: {};
    };
  };
  readonly entitySets: {
    readonly contacts: 'Contact';
    readonly order_lines: 'OrderLine';
  };
  readonly singletons: {
    readonly me: 'Contact';
  };
  readonly unboundActions: {
    readonly ResetCache: OperationModel<{}, void>;
  };
  readonly unboundFunctions: {};
  readonly enums: {
    readonly StateCode: {
      readonly Active: 0;
      readonly Inactive: 1;
    };
  };
  readonly complexTypes: {
    readonly Address: GeneratedAddress;
  };
}

const dummyRuntime: RuntimeSchema = {
  namespace: 'Generated.Demo',
  enums: { StateCode: { isFlags: false, members: { Active: 0, Inactive: 1 } } },
  complexTypes: {
    Address: {
      properties: {
        street: { kind: 'primitive', type: 'Edm.String' },
        zip: { kind: 'primitive', type: 'Edm.String', nullable: true },
      },
    },
  },
  entityTypes: {
    Contact: {
      keys: [{ name: 'contactid', type: { kind: 'primitive', type: 'Edm.Guid' } }],
      properties: {
        contactid: { kind: 'primitive', type: 'Edm.Guid' },
        fullname: { kind: 'primitive', type: 'Edm.String' },
        birthdate: { kind: 'primitive', type: 'Edm.Date', nullable: true },
        modifiedon: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
        address: { kind: 'complex', target: 'Address', nullable: true },
      },
      navigations: {
        parentcontact: { target: 'Contact', collection: false, nullable: true },
      },
    },
  },
  entitySets: { contacts: { entityType: 'Contact' } },
  singletons: {},
  actions: [],
  functions: [],
  actionImports: {},
  functionImports: {},
};

const generatedSchema = createSchema<GeneratedServiceModel>(dummyRuntime);
type GeneratedModel = NonNullable<typeof generatedSchema._model>;

type _CheckGeneratedExtendsServiceModel = Expect<AssertExtends<GeneratedServiceModel, ServiceModel>>;
type _CheckGeneratedTypedSchema = Expect<
  AssertExtends<typeof generatedSchema, TypedSchema<GeneratedServiceModel>>
>;
type _CheckGeneratedSetLookup = Expect<
  AssertEqual<EntityTypeFromEntitySet<GeneratedModel, 'contacts'>, 'Contact'>
>;
type _CheckGeneratedEntityReturn = Expect<
  AssertEqual<
    GeneratedModel['entities']['Contact']['entityActions']['SendNote']['returnType'],
    GeneratedContact
  >
>;
type _CheckGeneratedCompositeSingleKeyNever = Expect<
  IsNever<GeneratedModel['entities']['OrderLine']['singleKey']>
>;
type _CheckGeneratedSingleton = Expect<
  AssertEqual<GeneratedModel['singletons']['me'], 'Contact'>
>;

// ============================================================================
// 2. defineSchema Type Derivation, Overrides, Overloads & Inheritance
// ============================================================================

const handwrittenSchema = defineSchema({
  namespace: 'App.Model',
  enums: {
    Priority: {
      members: { Low: 0, Normal: 1, High: 2 },
    },
    Perms: {
      isFlags: true,
      members: { Read: 1, Write: 2 },
    },
  },
  complexTypes: {
    TreeNode: {
      properties: {
        label: { kind: 'primitive', type: 'Edm.String' },
        parent: { kind: 'complex', target: 'TreeNode', nullable: true },
      },
    },
    BaseTag: {
      properties: {
        code: { kind: 'primitive', type: 'Edm.Int32' },
        name: { kind: 'primitive', type: 'Edm.String' },
      },
    },
    RichTag: {
      baseType: 'BaseTag',
      properties: {
        // Override Int32 -> String (must NOT become never)
        code: { kind: 'primitive', type: 'Edm.String' },
      },
    },
  },
  entityTypes: {
    BaseItem: {
      abstract: true,
      properties: {
        id: { kind: 'primitive', type: 'Edm.Guid' },
        code: { kind: 'primitive', type: 'Edm.Int32' },
        createdAt: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
      },
      navigations: {
        parentItem: { target: 'BaseItem', nullable: true },
      },
      entityActions: {
        Archive: {
          parameters: {
            reason: { kind: 'primitive', type: 'Edm.String', nullable: true },
          },
          returnType: { kind: 'primitive', type: 'Edm.Boolean' },
        },
      },
      collectionFunctions: {
        CountAll: {
          returnType: { kind: 'primitive', type: 'Edm.Int64' },
        },
      },
    },
    Ticket: {
      baseType: 'BaseItem',
      properties: {
        // Override code from Int32 -> String
        code: { kind: 'primitive', type: 'Edm.String' },
        dueDate: { kind: 'primitive', type: 'Edm.Date' },
        reminderTime: { kind: 'primitive', type: 'Edm.TimeOfDay', nullable: true },
        sla: { kind: 'primitive', type: 'Edm.Duration' },
        attachment: { kind: 'primitive', type: 'Edm.Binary', nullable: true },
        priority: { kind: 'enum', target: 'Priority' },
        perms: { kind: 'enum', target: 'Perms' },
        tag: { kind: 'complex', target: 'RichTag', nullable: true },
      },
      navigations: {
        // Recursive navigation on Ticket
        parentTicket: { target: 'Ticket', nullable: true },
        subTickets: { target: 'Ticket', collection: true },
      },
      entityActions: {
        Assign: {
          parameters: {
            assignee: { kind: 'entity', target: 'Agent' },
            reviewer: { kind: 'entity', target: 'Agent', nullable: true },
          },
          returnType: { kind: 'entity', target: 'Ticket' },
        },
      },
      collectionActions: {
        // Same action name as entity-bound or another entity's action
        Assign: {
          parameters: {
            assignee: { kind: 'entity', target: 'Agent' },
          },
          returnType: { kind: 'primitive', type: 'Edm.Int32' },
        },
      },
    },
    Agent: {
      properties: {
        id: { kind: 'primitive', type: 'Edm.Guid' },
        name: { kind: 'primitive', type: 'Edm.String' },
      },
      entityActions: {
        // Overloaded entity action name across Agent vs Ticket
        Assign: {
          parameters: {
            ticket: { kind: 'entity', target: 'Ticket' },
          },
        },
      },
    },
    TicketLine: {
      keys: ['ticketId', 'lineNo'],
      properties: {
        ticketId: { kind: 'primitive', type: 'Edm.Guid' },
        lineNo: { kind: 'primitive', type: 'Edm.Int32' },
        description: { kind: 'primitive', type: 'Edm.String' },
      },
    },
  },
  entitySets: {
    tickets: { entityType: 'Ticket' },
    agents: { entityType: 'Agent' },
    ticket_lines: { entityType: 'TicketLine' },
  },
  singletons: {
    me: { entityType: 'Agent' },
  },
  actions: {
    Ticket_Escalate: {
      name: 'Escalate',
      isBound: true,
      bindingEntityType: 'Ticket',
      bindingCollection: false,
      parameters: { level: { kind: 'primitive', type: 'Edm.Int32' } },
      returnType: { kind: 'entity', target: 'Ticket' },
    },
    PurgeAll: {
      isBound: false,
      returnType: { kind: 'primitive', type: 'Edm.Boolean' },
    },
  },
  functions: {
    FindByCode: {
      isBound: true,
      bindingEntityType: 'Ticket',
      bindingCollection: true,
      parameters: { code: { kind: 'primitive', type: 'Edm.String' } },
      returnType: { kind: 'entity', target: 'Ticket', collection: true },
    },
    Ping: {
      isBound: false,
      returnType: { kind: 'primitive', type: 'Edm.String' },
    },
  },
});

type M = NonNullable<typeof handwrittenSchema._model>;
type TicketEntity = M['entities']['Ticket'];
type AgentEntity = M['entities']['Agent'];
type TicketLineEntity = M['entities']['TicketLine'];

// ServiceModel & EntityTypeFromEntitySet
type _CheckHandwrittenServiceModel = Expect<AssertExtends<M, ServiceModel>>;
type _CheckTicketSet = Expect<AssertEqual<EntityTypeFromEntitySet<M, 'tickets'>, 'Ticket'>>;

// Inheritance property override must be `string`, NOT `never`
type _CheckTicketCodeNotNever = Expect<IsNever<TicketEntity['properties']['code']> extends false ? true : false>;
type _CheckTicketCodeIsString = Expect<AssertEqual<TicketEntity['properties']['code'], string>>;
type _CheckTicketFilterCode = Expect<
  AssertEqual<TicketEntity['filterProps']['code'], FilterPropDescriptor<'string', string, false>>
>;

// ComplexType inheritance override must be `string`, NOT `never`
type _CheckRichTagCode = Expect<AssertEqual<M['complexTypes']['RichTag']['code'], string>>;
type _CheckRichTagName = Expect<AssertEqual<M['complexTypes']['RichTag']['name'], string>>;

// Recursive ComplexType resolves cleanly without TS2589
type TreeNodeShape = M['complexTypes']['TreeNode'];
type _CheckTreeLabel = Expect<AssertEqual<TreeNodeShape['label'], string>>;

// Decision 2 output vs input Date/DateTimeOffset & primitive aliases
type _CheckOutDate = Expect<AssertEqual<TicketEntity['properties']['dueDate'], EdmDate>>;
type _CheckInDate = Expect<AssertEqual<TicketEntity['inputProperties']['dueDate'], EdmDate>>;
type _CheckOutDateTimeOffset = Expect<
  AssertEqual<TicketEntity['properties']['createdAt'], EdmDateTimeOffset>
>;
type _CheckInDateTimeOffset = Expect<
  AssertEqual<TicketEntity['inputProperties']['createdAt'], Date | EdmDateTimeOffset>
>;
type _CheckOtherAliases = Expect<
  AssertEqual<
    [
      TicketEntity['properties']['reminderTime'],
      TicketEntity['properties']['sla'],
      TicketEntity['properties']['attachment'],
    ],
    [EdmTimeOfDay | null, EdmDuration, EdmBinary | null]
  >
>;

// Enum output & input types
type _CheckEnumOutput = Expect<
  AssertEqual<TicketEntity['properties']['priority'], 'Low' | 'Normal' | 'High'>
>;
type _CheckFlagsOutput = Expect<AssertEqual<TicketEntity['properties']['perms'], string>>;

// Key inference & composite keys (`singleKey: never`)
type _CheckTicketKeys = Expect<AssertEqual<TicketEntity['keys'], { readonly id: EdmGuid }>>;
type _CheckTicketSingleKey = Expect<AssertEqual<TicketEntity['singleKey'], EdmGuid>>;
type _CheckCompositeKeys = Expect<
  AssertEqual<
    TicketLineEntity['keys'],
    { readonly ticketId: EdmGuid; readonly lineNo: number }
  >
>;
type _CheckCompositeSingleKeyNever = Expect<IsNever<TicketLineEntity['singleKey']>>;

// Recursive navigations
type _CheckRecursiveNavSingle = Expect<
  AssertEqual<
    TicketEntity['navigations']['parentTicket'],
    { readonly target: 'Ticket'; readonly collection: false; readonly nullable: true }
  >
>;
type _CheckRecursiveNavCollection = Expect<
  AssertEqual<
    TicketEntity['navigations']['subTickets'],
    { readonly target: 'Ticket'; readonly collection: true; readonly nullable: false }
  >
>;

// Inherited & overloaded bound actions/functions
type _CheckInheritedAction = Expect<
  AssertExtends<'Archive', keyof TicketEntity['entityActions']>
>;
type _CheckTopLevelAction = Expect<
  AssertExtends<'Escalate', keyof TicketEntity['entityActions']>
>;
type _CheckInheritedCollectionFunc = Expect<
  AssertExtends<'CountAll', keyof TicketEntity['collectionFunctions']>
>;
type _CheckTopLevelCollectionFunc = Expect<
  AssertExtends<'FindByCode', keyof TicketEntity['collectionFunctions']>
>;

// Entity-returning action resolves to Ticket properties (not never)
type EscalateReturn = TicketEntity['entityActions']['Escalate']['returnType'];
type _CheckEscalateReturnNotNever = Expect<IsNever<EscalateReturn> extends false ? true : false>;
type _CheckEscalateReturnOrderDate = Expect<
  AssertEqual<EscalateReturn['dueDate'], EdmDate>
>;

// Entity vs collection scope separation for overloaded `Assign`
type _CheckTicketEntityAssignReturn = Expect<
  AssertEqual<TicketEntity['entityActions']['Assign']['returnType']['dueDate'], EdmDate>
>;
type _CheckTicketCollAssignReturn = Expect<
  AssertEqual<TicketEntity['collectionActions']['Assign']['returnType'], number>
>;
type _CheckAgentEntityAssignReturn = Expect<
  AssertEqual<AgentEntity['entityActions']['Assign']['returnType'], void>
>;

// Nullable entity parameter is optional & allows null
type TicketAssignParams = TicketEntity['entityActions']['Assign']['params'];
const _assignValidRequiredOnly: TicketAssignParams = { assignee: 'agent-1' };
const _assignValidWithNullReviewer: TicketAssignParams = {
  assignee: ['agents', 'agent-1'],
  reviewer: null,
};
// @ts-expect-error missing required non-nullable `assignee` parameter
const _assignMissingRequired: TicketAssignParams = { reviewer: null };

// Unbound operations
type _CheckUnboundActionReturn = Expect<
  AssertEqual<M['unboundActions']['PurgeAll']['returnType'], boolean>
>;
type _CheckUnboundFuncReturn = Expect<
  AssertEqual<M['unboundFunctions']['Ping']['returnType'], string>
>;

// Decision 2: Edm.Date input rejects Date, Edm.DateTimeOffset accepts Date | string
type TicketInput = TicketEntity['inputProperties'];
const _validDateInput: TicketInput['dueDate'] = '2026-11-23';
// @ts-expect-error Edm.Date must remain string and never accept Date
const _invalidDateInput: TicketInput['dueDate'] = new Date();
const _validDtoDateInput: TicketInput['createdAt'] = new Date();
const _validDtoStrInput: TicketInput['createdAt'] = '2026-11-23T00:00:00Z';

// Keyless entity & alias + explicit actionImports check
const aliasedSchema = defineSchema({
  namespace: 'Org.Api',
  alias: 'api',
  entityTypes: {
    Marker: {
      abstract: true,
      properties: { tag: { kind: 'primitive', type: 'Edm.String' } },
    },
    Node: {
      keys: [
        { name: 'tenantId', type: { kind: 'primitive', type: 'Edm.Guid' } },
        { name: 'seq', type: { kind: 'primitive', type: 'Edm.Int32' } },
      ],
      properties: {
        tenantId: { kind: 'primitive', type: 'Edm.Guid' },
        seq: { kind: 'primitive', type: 'Edm.Int32' },
      },
    },
  },
  entitySets: {
    nodes: { entityType: 'api.Node' },
  },
  actions: {
    InternalFlush: {
      isBound: false,
      returnType: { kind: 'primitive', type: 'Edm.Boolean' },
    },
  },
  actionImports: {
    Flush: 'api.InternalFlush',
  },
});

type AliasedModel = NonNullable<typeof aliasedSchema._model>;
type _CheckKeylessSingleKeyNever = Expect<IsNever<AliasedModel['entities']['Marker']['singleKey']>>;
type _CheckExplicitRuntimeKeyRefComposite = Expect<
  AssertEqual<
    AliasedModel['entities']['Node']['keys'],
    { readonly tenantId: EdmGuid; readonly seq: number }
  >
>;
type _CheckExplicitActionImport = Expect<
  AssertEqual<AliasedModel['unboundActions']['Flush']['returnType'], boolean>
>;
type _CheckAliasEntitySetResolution = Expect<
  AssertEqual<EntityTypeFromEntitySet<AliasedModel, 'nodes'>, 'Node'>
>;

describe('schema compile-time type model', () => {
  test('compile-time assertions and runtime witnesses validate cleanly', () => {
    expectType<GeneratedServiceModel>(generatedSchema._model!);
    expectType<TicketAssignParams>(_assignValidRequiredOnly);
    expectType<TicketAssignParams>(_assignValidWithNullReviewer);
    expectType<TicketAssignParams>(_assignMissingRequired);
    expectType<TicketInput['dueDate']>(_validDateInput);
    expectType<TicketInput['dueDate']>(_invalidDateInput);
    expectType<TicketInput['createdAt']>(_validDtoDateInput);
    expectType<TicketInput['createdAt']>(_validDtoStrInput);
  });
});
