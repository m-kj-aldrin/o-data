import { describe, expect, test } from 'bun:test';
import {
  getSchemaIndex,
  SchemaIndex,
  type RuntimeSchema,
} from '../../src/schema.js';

function createRichTestRuntimeSchema(): RuntimeSchema {
  return {
    namespace: 'Example.Crm',
    alias: 'crm',
    enums: {
      Status: {
        isFlags: false,
        members: { Active: 0, Inactive: 1 },
      },
      AccessFlags: {
        isFlags: true,
        members: { Read: 1, Write: 2, Delete: 4 },
        namespace: 'Example.Auth',
      },
    },
    complexTypes: {
      BaseAddress: {
        properties: {
          street: { kind: 'primitive', type: 'Edm.String' },
          countryCode: { kind: 'primitive', type: 'Edm.Int32' },
        },
        navigations: {
          region: { target: 'Region', collection: false, nullable: true },
        },
      },
      MailingAddress: {
        baseType: 'BaseAddress',
        properties: {
          // Override countryCode from Int32 to String
          countryCode: { kind: 'primitive', type: 'Edm.String' },
          postalCode: { kind: 'primitive', type: 'Edm.String', nullable: true },
        },
      },
    },
    entityTypes: {
      BaseRecord: {
        abstract: true,
        keys: [{ name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } }],
        properties: {
          id: { kind: 'primitive', type: 'Edm.Guid' },
          createdAt: { kind: 'primitive', type: 'Edm.DateTimeOffset' },
          tag: { kind: 'primitive', type: 'Edm.Int32' },
        },
        navigations: {
          owner: { target: 'BaseRecord', collection: false, nullable: true },
        },
      },
      Region: {
        keys: [{ name: 'code', type: { kind: 'primitive', type: 'Edm.String' } }],
        properties: {
          code: { kind: 'primitive', type: 'Edm.String' },
          label: { kind: 'primitive', type: 'Edm.String' },
        },
        navigations: {},
      },
      Contact: {
        baseType: 'BaseRecord',
        keys: [],
        properties: {
          // Override tag from Int32 to String
          tag: { kind: 'primitive', type: 'Edm.String', nullable: true },
          fullName: { kind: 'primitive', type: 'Edm.String' },
          status: { kind: 'enum', target: 'Status' },
        },
        navigations: {
          primaryAccount: { target: 'Account', collection: false, nullable: true },
          manager: { target: 'Contact', collection: false, nullable: true },
        },
      },
      VipContact: {
        baseType: 'Example.Crm.Contact',
        keys: [],
        properties: {
          tier: { kind: 'primitive', type: 'Edm.Int32' },
        },
        navigations: {},
      },
      Account: {
        baseType: 'crm.BaseRecord',
        keys: [],
        properties: {
          name: { kind: 'primitive', type: 'Edm.String' },
        },
        navigations: {
          primaryContact: { target: 'Contact', collection: false, nullable: true },
          allContacts: { target: 'Contact', collection: true },
        },
      },
    },
    entitySets: {
      regions: { entityType: 'Region' },
      contacts: {
        entityType: 'Contact',
        navigationBindings: {
          primaryAccount: 'accounts',
          owner: 'contacts', // resolves abstract BaseRecord nav via explicit binding!
        },
      },
      vip_contacts: {
        entityType: 'Contact',
      },
      vip_records: {
        entityType: 'VipContact',
      },
      accounts: {
        entityType: 'Account',
        navigationBindings: {
          primaryContact: 'vip_contacts',
        },
      },
    },
    singletons: {
      current_user: {
        entityType: 'Contact',
        navigationBindings: {
          primaryAccount: 'accounts',
        },
      },
    },
    actions: [
      {
        kind: 'action',
        name: 'Archive',
        isBound: true,
        bindingEntityType: 'BaseRecord',
        bindingCollection: false,
        parameters: { reason: { kind: 'primitive', type: 'Edm.String', nullable: true } },
      },
      {
        kind: 'action',
        name: 'Archive',
        isBound: true,
        bindingEntityType: 'BaseRecord',
        bindingCollection: true,
        parameters: { batchNote: { kind: 'primitive', type: 'Edm.String' } },
      },
      {
        kind: 'action',
        name: 'Notify',
        isBound: true,
        bindingEntityType: 'Contact',
        bindingCollection: false,
        parameters: { message: { kind: 'primitive', type: 'Edm.String' } },
      },
      {
        kind: 'action',
        name: 'Notify',
        isBound: true,
        bindingEntityType: 'Account',
        bindingCollection: false,
        parameters: { urgency: { kind: 'primitive', type: 'Edm.Int32' } },
      },
      {
        kind: 'action',
        name: 'Archive',
        isBound: true,
        bindingEntityType: 'VipContact',
        bindingCollection: false,
        parameters: { vipReason: { kind: 'primitive', type: 'Edm.String' } },
      },
      {
        kind: 'action',
        name: 'ResetDemo',
        namespace: 'Example.Admin',
        isBound: false,
        parameters: {},
      },
    ],
    functions: [
      {
        kind: 'function',
        name: 'Search',
        isBound: true,
        bindingEntityType: 'Contact',
        bindingCollection: true,
        parameters: { q: { kind: 'primitive', type: 'Edm.String' } },
        returnType: { kind: 'entity', target: 'Contact', collection: true },
      },
      {
        kind: 'function',
        name: 'Search',
        isBound: true,
        bindingEntityType: 'Contact',
        bindingCollection: true,
        parameters: {
          q: { kind: 'primitive', type: 'Edm.String' },
          limit: { kind: 'primitive', type: 'Edm.Int32' },
        },
        returnType: { kind: 'entity', target: 'Contact', collection: true },
      },
      {
        kind: 'function',
        name: 'Summary',
        isBound: true,
        bindingEntityType: 'BaseRecord',
        bindingCollection: false,
        parameters: {},
        returnType: { kind: 'primitive', type: 'Edm.String' },
      },
      {
        kind: 'function',
        name: 'WhoAmI',
        isBound: false,
        parameters: {},
        returnType: { kind: 'entity', target: 'Contact' },
      },
      {
        kind: 'function',
        name: 'Lookup',
        isBound: false,
        parameters: { code: { kind: 'primitive', type: 'Edm.String' } },
        returnType: { kind: 'primitive', type: 'Edm.String' },
      },
      {
        kind: 'function',
        name: 'Lookup',
        isBound: false,
        parameters: {
          code: { kind: 'primitive', type: 'Edm.String' },
          includeArchived: { kind: 'primitive', type: 'Edm.Boolean' },
        },
        returnType: { kind: 'primitive', type: 'Edm.String' },
      },
    ],
    actionImports: {
      ResetDemoImport: 'Example.Admin.ResetDemo',
      InvalidBoundShadow: 'Notify',
    },
    functionImports: {
      WhoAmI: 'Example.Crm.WhoAmI',
      Lookup: 'crm.Lookup',
    },
  };
}

describe('SchemaIndex & getSchemaIndex', () => {
  test('caches SchemaIndex instances per RuntimeSchema via WeakMap', () => {
    const schemaA = createRichTestRuntimeSchema();
    const schemaB = createRichTestRuntimeSchema();

    const idxA1 = getSchemaIndex(schemaA);
    const idxA2 = getSchemaIndex(schemaA);
    const idxB = getSchemaIndex(schemaB);

    expect(idxA1).toBeInstanceOf(SchemaIndex);
    expect(idxA1).toBe(idxA2);
    expect(idxB).not.toBe(idxA1);
  });

  test('flattens entityTypes across multi-level baseType chains with property overrides and inherited keys', () => {
    const index = getSchemaIndex(createRichTestRuntimeSchema());

    const vip = index.getEntityType('VipContact');
    expect(vip).toBeDefined();
    expect(vip?.abstract).toBe(false);
    expect(vip?.keys).toEqual([{ name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } }]);
    expect(vip?.properties.tag).toEqual({
      kind: 'primitive',
      type: 'Edm.String',
      nullable: true,
    });
    expect(vip?.properties.createdAt).toEqual({
      kind: 'primitive',
      type: 'Edm.DateTimeOffset',
    });
    expect(vip?.properties.tier).toEqual({
      kind: 'primitive',
      type: 'Edm.Int32',
    });
    expect(vip?.navigations.owner).toEqual({
      target: 'BaseRecord',
      collection: false,
      nullable: true,
    });
    expect(vip?.navigations.primaryAccount).toEqual({
      target: 'Account',
      collection: false,
      nullable: true,
    });

    expect(index.isSubTypeOf('VipContact', 'BaseRecord')).toBe(true);
    expect(index.isSubTypeOf('Example.Crm.VipContact', 'crm.Contact')).toBe(true);
    expect(index.isSubTypeOf('Account', 'Contact')).toBe(false);
    expect(index.getEntityType('DoesNotExist')).toBeUndefined();
  });

  test('flattens complexTypes with baseType overrides and navigations', () => {
    const index = getSchemaIndex(createRichTestRuntimeSchema());

    const mailing = index.getComplexType('Example.Crm.MailingAddress');
    expect(mailing).toBeDefined();
    expect(mailing?.properties.street).toEqual({ kind: 'primitive', type: 'Edm.String' });
    expect(mailing?.properties.countryCode).toEqual({ kind: 'primitive', type: 'Edm.String' });
    expect(mailing?.properties.postalCode).toEqual({
      kind: 'primitive',
      type: 'Edm.String',
      nullable: true,
    });
    expect(mailing?.navigations.region).toEqual({
      target: 'Region',
      collection: false,
      nullable: true,
    });
    expect(index.getComplexType('Missing')).toBeUndefined();
  });

  test('looks up enums, entitySets, and singletons', () => {
    const index = getSchemaIndex(createRichTestRuntimeSchema());

    expect(index.getEnum('Status')?.members).toEqual({ Active: 0, Inactive: 1 });
    expect(index.getEnum('crm.AccessFlags')?.isFlags).toBe(true);
    expect(index.getEnum('Missing')).toBeUndefined();

    expect(index.getEntitySet('contacts')?.entityType).toBe('Contact');
    expect(index.getEntitySet('missing')).toBeUndefined();

    expect(index.getSingleton('current_user')?.entityType).toBe('Contact');
    expect(index.getSingleton('missing')).toBeUndefined();
  });

  test('resolves navigation target EntitySet using navigationBindings first, unique concrete fallback, and undefined for abstract or ambiguous targets', () => {
    const index = getSchemaIndex(createRichTestRuntimeSchema());

    // Explicit navigationBindings on EntitySet override ambiguous multi-set target (contacts & vip_contacts)
    expect(index.resolveNavigationTargetEntitySet('accounts', 'primaryContact', 'Contact')).toBe(
      'vip_contacts',
    );
    // Ambiguous multi-set target without binding returns undefined
    expect(index.resolveNavigationTargetEntitySet('accounts', 'allContacts', 'Contact')).toBeUndefined();
    // Unique concrete fallback when binding is omitted
    expect(index.resolveNavigationTargetEntitySet('vip_contacts', 'primaryAccount')).toBe('accounts');
    // Abstract target without binding returns undefined
    expect(index.resolveNavigationTargetEntitySet('vip_contacts', 'owner', 'BaseRecord')).toBeUndefined();
    // Abstract target WITH explicit navigationBinding resolves to bound concrete set
    expect(index.resolveNavigationTargetEntitySet('contacts', 'owner', 'BaseRecord')).toBe('contacts');
    // Singleton navigationBinding resolution
    expect(index.resolveNavigationTargetEntitySet('current_user', 'primaryAccount')).toBe('accounts');
    // Direct unique fallback when container is unknown but targetType is concrete & unique
    expect(index.resolveNavigationTargetEntitySet('unknown_set', 'region', 'Region')).toBe('regions');
  });

  test('resolves bound actions and functions with overloading, collection vs entity scope, and baseType inheritance', () => {
    const index = getSchemaIndex(createRichTestRuntimeSchema());

    // Entity-bound vs collection-bound same name on BaseRecord / Contact
    const contactArchive = index.resolveBoundAction('Contact', 'Archive', false);
    expect(contactArchive?.bindingEntityType).toBe('BaseRecord');
    expect(contactArchive?.bindingCollection).toBe(false);

    const contactsArchive = index.resolveBoundAction('Contact', 'Archive', true);
    expect(contactsArchive?.bindingEntityType).toBe('BaseRecord');
    expect(contactsArchive?.bindingCollection).toBe(true);

    // Derived entity override shadows base action
    const vipArchive = index.resolveBoundAction('VipContact', 'Archive', false);
    expect(vipArchive?.bindingEntityType).toBe('VipContact');
    expect('vipReason' in (vipArchive?.parameters ?? {})).toBe(true);

    // Same operation name overloaded across Contact vs Account
    const contactNotify = index.resolveBoundAction('Contact', 'Notify', false);
    const accountNotify = index.resolveBoundAction('Account', 'Notify', false);
    expect('message' in (contactNotify?.parameters ?? {})).toBe(true);
    expect('urgency' in (accountNotify?.parameters ?? {})).toBe(true);

    // Qualified name lookup & alias lookup
    expect(index.resolveBoundAction('crm.Contact', 'Example.Crm.Notify', false)).toBe(contactNotify);

    // Inherited bound function
    const contactSummary = index.resolveBoundFunction('Contact', 'Summary', false);
    expect(contactSummary?.bindingEntityType).toBe('BaseRecord');

    // Bound function parameter overload resolution
    const search1 = index.resolveBoundFunction('Contact', 'Search', true, ['q']);
    const search2 = index.resolveBoundFunction('Contact', 'Search', true, ['q', 'limit']);
    expect(Object.keys(search1?.parameters ?? {})).toEqual(['q']);
    expect(Object.keys(search2?.parameters ?? {})).toEqual(['q', 'limit']);
    expect(index.resolveBoundFunctionOverloads('Contact', 'Search', true)).toHaveLength(2);
    expect(index.resolveBoundFunction('Contact', 'Search', false)).toBeUndefined();
  });

  test('resolves unbound actions/functions through imports and formats qualified names', () => {
    const index = getSchemaIndex(createRichTestRuntimeSchema());

    const reset = index.resolveUnboundAction('ResetDemoImport');
    expect(reset?.name).toBe('ResetDemo');
    expect(index.getOperationQualifiedName(reset!)).toBe('Example.Admin.ResetDemo');

    // Import referencing a bound action must NOT resolve as an unbound action
    expect(index.resolveUnboundAction('InvalidBoundShadow')).toBeUndefined();
    expect(index.resolveUnboundAction('Missing')).toBeUndefined();

    const whoami = index.resolveUnboundFunction('WhoAmI');
    expect(whoami?.name).toBe('WhoAmI');
    expect(index.getOperationQualifiedName(whoami!)).toBe('Example.Crm.WhoAmI');

    const lookup1 = index.resolveUnboundFunction('Lookup', ['code']);
    const lookup2 = index.resolveUnboundFunction('Lookup', ['code', 'includeArchived']);
    expect(Object.keys(lookup1?.parameters ?? {})).toEqual(['code']);
    expect(Object.keys(lookup2?.parameters ?? {})).toEqual(['code', 'includeArchived']);
  });

  test('protects against circular baseType inheritance in entityTypes, complexTypes, and bound operation lookups', () => {
    const cyclicSchema: RuntimeSchema = {
      namespace: 'Cyclic',
      enums: {},
      complexTypes: {
        LoopC1: {
          baseType: 'LoopC2',
          properties: { a: { kind: 'primitive', type: 'Edm.String' } },
        },
        LoopC2: {
          baseType: 'LoopC1',
          properties: { b: { kind: 'primitive', type: 'Edm.Int32' } },
        },
      },
      entityTypes: {
        SelfLoop: {
          baseType: 'SelfLoop',
          keys: [{ name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } }],
          properties: { id: { kind: 'primitive', type: 'Edm.Guid' } },
          navigations: {},
        },
        LoopA: {
          baseType: 'LoopB',
          keys: [],
          properties: { x: { kind: 'primitive', type: 'Edm.String' } },
          navigations: {},
        },
        LoopB: {
          baseType: 'LoopA',
          keys: [{ name: 'id', type: { kind: 'primitive', type: 'Edm.Int32' } }],
          properties: { id: { kind: 'primitive', type: 'Edm.Int32' } },
          navigations: {},
        },
      },
      entitySets: {},
      singletons: {},
      actions: [],
      functions: [],
      actionImports: {},
      functionImports: {},
    };

    const index = getSchemaIndex(cyclicSchema);

    const selfResolved = index.getEntityType('SelfLoop');
    expect(selfResolved?.keys).toHaveLength(1);

    const loopAResolved = index.getEntityType('LoopA');
    expect(loopAResolved?.properties.x).toBeDefined();
    expect(loopAResolved?.properties.id).toBeDefined();

    const loopC1Resolved = index.getComplexType('LoopC1');
    expect(loopC1Resolved?.properties.a).toBeDefined();
    expect(loopC1Resolved?.properties.b).toBeDefined();

    expect(index.isSubTypeOf('LoopA', 'SelfLoop')).toBe(false);
    expect(index.resolveBoundAction('LoopA', 'NonExistent', false)).toBeUndefined();
    expect(index.resolveBoundFunction('SelfLoop', 'NonExistent', true)).toBeUndefined();
  });
});
