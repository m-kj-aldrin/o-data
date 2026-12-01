import { describe, expect, test } from 'bun:test';
import { parseCsdl } from '../../src/parser/parse.js';

const MULTI_SCHEMA_CSDL = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:Reference Uri="https://example.invalid/vocab.xml">
    <edmx:Include Namespace="External.Vocab" Alias="voc" />
  </edmx:Reference>
  <edmx:DataServices>
    <Schema Namespace="Acme.Core" Alias="core" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EnumType Name="Priority">
        <Member Name="Low" />
        <Member Name="Normal" />
        <Member Name="High" Value="10" />
        <Member Name="Urgent" />
      </EnumType>
      <EnumType Name="AccessFlags" IsFlags="true">
        <Member Name="None" Value="0" />
        <Member Name="Read" Value="1" />
        <Member Name="Write" Value="2" />
      </EnumType>
      <ComplexType Name="BaseAddress">
        <Property Name="street" Type="Edm.String" Nullable="false" />
        <Property Name="regionCode" Type="Edm.Int32" />
        <NavigationProperty Name="country" Type="core.Country" />
      </ComplexType>
      <ComplexType Name="MailingAddress" BaseType="core.BaseAddress">
        <Property Name="regionCode" Type="Edm.String" Nullable="false" />
        <Property Name="postalCode" Type="Edm.String" />
      </ComplexType>
      <EntityType Name="Country">
        <Key>
          <PropertyRef Name="code" />
        </Key>
        <Property Name="code" Type="Edm.String" Nullable="false" />
        <Property Name="label" Type="Edm.String" Nullable="false" />
      </EntityType>
      <EntityType Name="BaseRecord" Abstract="true">
        <Key>
          <PropertyRef Name="id" />
        </Key>
        <Property Name="id" Type="Edm.Guid" Nullable="false" />
        <Property Name="createdOn" Type="Edm.DateTimeOffset" Nullable="false" />
      </EntityType>
      <EntityType Name="Contact" BaseType="Acme.Core.BaseRecord">
        <Property Name="fullName" Type="Edm.String" Nullable="false" />
        <Property Name="_internal_note" Type="Edm.String" />
        <Property Name="priority" Type="core.Priority" />
        <Property Name="address" Type="core.MailingAddress" />
        <NavigationProperty Name="primaryAccount" Type="core.Account" Nullable="false" />
        <NavigationProperty Name="tags" Type="Collection(Acme.Ext.Tag)" />
      </EntityType>
      <EntityType Name="Account" BaseType="core.BaseRecord">
        <Property Name="name" Type="Edm.String" Nullable="false" />
        <NavigationProperty Name="contacts" Type="Collection(core.Contact)" />
      </EntityType>
      <EntityType Name="OrderLine">
        <Key>
          <PropertyRef Name="orderId" />
          <PropertyRef Name="lineNo" />
        </Key>
        <Property Name="orderId" Type="Edm.Guid" Nullable="false" />
        <Property Name="lineNo" Type="Edm.Int32" Nullable="false" />
      </EntityType>
      <Action Name="Notify" IsBound="true">
        <Parameter Name="entity" Type="core.Contact" Nullable="false" />
        <Parameter Name="message" Type="Edm.String" Nullable="false" />
        <Parameter Name="urgent" Type="Edm.Boolean" />
      </Action>
      <Action Name="Notify" IsBound="true">
        <Parameter Name="entity" Type="core.Account" Nullable="false" />
        <Parameter Name="level" Type="Edm.Int32" Nullable="false" />
        <ReturnType Type="Edm.Boolean" Nullable="false" />
      </Action>
      <Action Name="Archive" IsBound="true">
        <Parameter Name="entities" Type="Collection(core.Contact)" Nullable="false" />
        <Parameter Name="reason" Type="Edm.String" />
        <ReturnType Type="Edm.Int32" Nullable="false" />
      </Action>
      <Action Name="Archive" IsBound="true">
        <Parameter Name="entity" Type="core.Contact" Nullable="false" />
        <ReturnType Type="core.Contact" />
      </Action>
      <Function Name="Search" IsBound="true">
        <Parameter Name="entities" Type="Collection(core.Contact)" Nullable="false" />
        <Parameter Name="query" Type="Edm.String" Nullable="false" />
        <ReturnType Type="Collection(core.Contact)" />
      </Function>
      <Function Name="Search" IsBound="true">
        <Parameter Name="entities" Type="Collection(core.Contact)" Nullable="false" />
        <Parameter Name="query" Type="Edm.String" Nullable="false" />
        <Parameter Name="limit" Type="Edm.Int32" Nullable="false" />
        <ReturnType Type="Collection(core.Contact)" />
      </Function>
      <EntityContainer Name="ServiceContainer">
        <EntitySet Name="countries" EntityType="core.Country" />
        <EntitySet Name="contacts" EntityType="core.Contact">
          <NavigationPropertyBinding Path="primaryAccount" Target="accounts" />
          <NavigationPropertyBinding Path="tags" Target="ServiceContainer/tags" />
        </EntitySet>
        <EntitySet Name="vip_contacts" EntityType="Acme.Core.Contact">
          <NavigationPropertyBinding Path="primaryAccount" Target="accounts" />
        </EntitySet>
        <EntitySet Name="accounts" EntityType="core.Account">
          <NavigationPropertyBinding Path="contacts" Target="contacts" />
        </EntitySet>
        <EntitySet Name="tags" EntityType="Acme.Ext.Tag" />
        <Singleton Name="me" Type="core.Contact">
          <NavigationPropertyBinding Path="primaryAccount" Target="accounts" />
        </Singleton>
        <ActionImport Name="PromoteAll" Action="Acme.Ext.PromoteAll" />
        <FunctionImport Name="WhoAmI" Function="Acme.Ext.WhoAmI" />
      </EntityContainer>
    </Schema>
    <Schema Namespace="Acme.Ext" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Tag" BaseType="core.BaseRecord">
        <Property Name="label" Type="Edm.String" Nullable="false" />
      </EntityType>
      <Action Name="PromoteAll">
        <Parameter Name="target" Type="core.Contact" Nullable="false" />
        <ReturnType Type="Edm.Boolean" />
      </Action>
      <Function Name="WhoAmI">
        <ReturnType Type="core.Contact" Nullable="false" />
      </Function>
      <Action Name="TagItem" IsBound="true">
        <Parameter Name="entity" Type="Acme.Ext.Tag" Nullable="false" />
        <Parameter Name="priority" Type="core.Priority" Nullable="false" />
      </Action>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

describe('Pass 1: parseCsdl', () => {
  test('parses all Schema elements, optional Alias, and cross-schema alias references', () => {
    const model = parseCsdl(MULTI_SCHEMA_CSDL);

    expect(model.namespace).toBe('Acme.Core');
    expect(model.alias).toBe('core');
    expect(model.schemas).toEqual([
      { namespace: 'Acme.Core', alias: 'core' },
      { namespace: 'Acme.Ext' },
    ]);

    expect(model.entityTypes['Acme.Ext.Tag']?.baseType).toBe('Acme.Core.BaseRecord');
    expect(model.entitySets['contacts']?.entityType).toBe('Acme.Core.Contact');
    expect(model.entitySets['tags']?.entityType).toBe('Acme.Ext.Tag');
  });

  test('omits alias when primary Schema does not declare Alias attribute', () => {
    const noAliasXml = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Plain.Service" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Item">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.String" Nullable="false" />
      </EntityType>
      <EntityContainer Name="Container">
        <EntitySet Name="items" EntityType="Plain.Service.Item" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

    const model = parseCsdl(noAliasXml);
    expect(model.namespace).toBe('Plain.Service');
    expect(model.alias).toBeUndefined();
    expect('alias' in model).toBe(false);
    expect(model.schemas).toEqual([{ namespace: 'Plain.Service' }]);
  });

  test('parses EnumType IsFlags and auto-increments omitted Member Values from 0 and previous+1', () => {
    const model = parseCsdl(MULTI_SCHEMA_CSDL);

    const priority = model.enums['Acme.Core.Priority'];
    expect(priority).toBeDefined();
    expect(priority?.isFlags).toBe(false);
    expect(priority?.members).toEqual({
      Low: 0,
      Normal: 1,
      High: 10,
      Urgent: 11,
    });

    const flags = model.enums['Acme.Core.AccessFlags'];
    expect(flags?.isFlags).toBe(true);
    expect(flags?.members).toEqual({ None: 0, Read: 1, Write: 2 });
  });

  test('parses ComplexType BaseType, Property Nullable defaults, and ComplexType NavigationProperty', () => {
    const model = parseCsdl(MULTI_SCHEMA_CSDL);

    const baseAddr = model.complexTypes['Acme.Core.BaseAddress'];
    expect(baseAddr?.properties['street']).toEqual({
      kind: 'primitive',
      type: 'Edm.String',
      nullable: false,
    });
    expect(baseAddr?.properties['regionCode']).toEqual({
      kind: 'primitive',
      type: 'Edm.Int32',
      nullable: true,
    });
    expect(baseAddr?.navigations['country']).toEqual({
      target: 'Acme.Core.Country',
      collection: false,
      nullable: true,
    });

    const mailing = model.complexTypes['Acme.Core.MailingAddress'];
    expect(mailing?.baseType).toBe('Acme.Core.BaseAddress');
    expect(mailing?.properties['postalCode']?.nullable).toBe(true);
  });

  test('parses EntityType Abstract, single/composite Key/PropertyRef, Nullable defaults, and preserves _-prefixed props', () => {
    const model = parseCsdl(MULTI_SCHEMA_CSDL);

    const base = model.entityTypes['Acme.Core.BaseRecord'];
    expect(base?.abstract).toBe(true);
    expect(base?.keys).toEqual([
      { name: 'id', type: { kind: 'primitive', type: 'Edm.Guid', nullable: false } },
    ]);

    const contact = model.entityTypes['Acme.Core.Contact'];
    expect(contact?.abstract).toBe(false);
    expect(contact?.properties['_internal_note']).toEqual({
      kind: 'primitive',
      type: 'Edm.String',
      nullable: true,
    });
    expect(contact?.navigations['primaryAccount']).toEqual({
      target: 'Acme.Core.Account',
      collection: false,
      nullable: false,
    });
    expect(contact?.navigations['tags']).toEqual({
      target: 'Acme.Ext.Tag',
      collection: true,
      nullable: false,
    });

    const line = model.entityTypes['Acme.Core.OrderLine'];
    expect(line?.keys).toEqual([
      { name: 'orderId', type: { kind: 'primitive', type: 'Edm.Guid', nullable: false } },
      { name: 'lineNo', type: { kind: 'primitive', type: 'Edm.Int32', nullable: false } },
    ]);
  });

  test('parses multiple EntitySets sharing one EntityType, NavigationPropertyBinding, Singleton, and Imports', () => {
    const model = parseCsdl(MULTI_SCHEMA_CSDL);

    expect(model.entitySets['contacts']).toEqual({
      name: 'contacts',
      entityType: 'Acme.Core.Contact',
      navigationBindings: {
        primaryAccount: 'accounts',
        tags: 'tags',
      },
    });
    expect(model.entitySets['vip_contacts']).toEqual({
      name: 'vip_contacts',
      entityType: 'Acme.Core.Contact',
      navigationBindings: {
        primaryAccount: 'accounts',
      },
    });

    expect(model.singletons['me']).toEqual({
      name: 'me',
      entityType: 'Acme.Core.Contact',
      navigationBindings: {
        primaryAccount: 'accounts',
      },
    });

    expect(model.actionImports).toEqual({ PromoteAll: 'Acme.Ext.PromoteAll' });
    expect(model.functionImports).toEqual({ WhoAmI: 'Acme.Ext.WhoAmI' });
  });

  test('parses Actions and Functions across ALL schemas, preserving all overloads and Nullable attributes', () => {
    const model = parseCsdl(MULTI_SCHEMA_CSDL);

    // 4 bound actions in Acme.Core + 1 unbound PromoteAll + 1 bound TagItem in Acme.Ext = 6 actions
    expect(model.actions).toHaveLength(6);

    const notifyContact = model.actions.find(
      (a) => a.name === 'Notify' && a.bindingEntityType === 'Acme.Core.Contact',
    );
    const notifyAccount = model.actions.find(
      (a) => a.name === 'Notify' && a.bindingEntityType === 'Acme.Core.Account',
    );
    expect(notifyContact?.parameters['message']).toEqual({
      kind: 'primitive',
      type: 'Edm.String',
      nullable: false,
    });
    expect(notifyContact?.parameters['urgent']).toEqual({
      kind: 'primitive',
      type: 'Edm.Boolean',
      nullable: true,
    });
    expect(notifyAccount?.returnType).toEqual({
      kind: 'primitive',
      type: 'Edm.Boolean',
      nullable: false,
    });

    const archiveSingle = model.actions.find(
      (a) => a.name === 'Archive' && !a.bindingCollection,
    );
    const archiveColl = model.actions.find(
      (a) => a.name === 'Archive' && a.bindingCollection,
    );
    expect(archiveSingle?.returnType).toEqual({
      kind: 'entity',
      target: 'Acme.Core.Contact',
      nullable: true,
    });
    expect(archiveColl?.returnType).toEqual({
      kind: 'primitive',
      type: 'Edm.Int32',
      nullable: false,
    });

    const promoteAll = model.actions.find((a) => a.name === 'PromoteAll');
    expect(promoteAll?.isBound).toBe(false);
    expect(promoteAll?.namespace).toBe('Acme.Ext');
    expect(promoteAll?.returnType).toEqual({
      kind: 'primitive',
      type: 'Edm.Boolean',
      nullable: true,
    });

    const tagItem = model.actions.find((a) => a.name === 'TagItem');
    expect(tagItem?.bindingEntityType).toBe('Acme.Ext.Tag');
    expect(tagItem?.parameters['priority']).toEqual({
      kind: 'enum',
      target: 'Acme.Core.Priority',
      nullable: false,
    });

    // 2 overloaded Search functions + 1 unbound WhoAmI = 3 functions
    expect(model.functions).toHaveLength(3);
    const searches = model.functions.filter((f) => f.name === 'Search');
    expect(searches).toHaveLength(2);
    expect(searches.every((f) => f.bindingCollection === true)).toBe(true);
    expect(searches[0]?.returnType).toEqual({
      kind: 'entity',
      target: 'Acme.Core.Contact',
      nullable: false,
      collection: true,
    });
  });

  test('throws clear diagnostic errors on empty or malformed XML', () => {
    expect(() => parseCsdl('')).toThrow(/empty/i);
    expect(() => parseCsdl('   \n\t ')).toThrow(/empty/i);
    expect(() => parseCsdl('<Schema><Broken')).toThrow(/Invalid CSDL XML/);
    expect(() => parseCsdl('<Edmx><DataServices /></Edmx>')).toThrow(/No <Schema>/);
    expect(() => parseCsdl('<Schema Namespace="A"><EntityType Name="B" /></Wrong>')).toThrow(
      /Invalid CSDL XML.*does not match/,
    );
    expect(() => parseCsdl('<Schema Namespace="A" Namespace="B" />')).toThrow(
      /Invalid CSDL XML.*Duplicate attribute/,
    );
    expect(() => parseCsdl('<Schema Namespace="A"><!-- unclosed')).toThrow(
      /Invalid CSDL XML.*Unterminated XML comment/,
    );
    expect(() => parseCsdl('<Schema Namespace="A"><!-- a--b --></Schema>')).toThrow(
      /Invalid CSDL XML.*--/,
    );
    expect(() => parseCsdl('<Schema Namespace="A" /><Schema Namespace="B" />')).toThrow(
      /Invalid CSDL XML.*Multiple root/,
    );
    expect(() => parseCsdl('<Schema Namespace="A"><EntityType Name="B">')).toThrow(
      /Invalid CSDL XML.*Unclosed XML tag/,
    );
  });

  test('handles UTF-8 BOM, bare <Schema> root, comments, CDATA, and XML entities in attributes', () => {
    const bareXml = `\uFEFF<?xml version="1.0" encoding="utf-8"?>
<!-- leading comment -->
<Schema Namespace="Bare.Ns" Alias="b" xmlns="http://docs.oasis-open.org/odata/ns/edm">
  <EntityType Name="Item">
    <Key><PropertyRef Name="id" /></Key>
    <Property Name="id" Type="Edm.String" Nullable="false" />
    <Property Name="quote&amp;apos" Type="Edm.String" />
    <Annotation Term="Org.OData.Core.V1.Description">
      <String><![CDATA[Some <raw> & text]]></String>
    </Annotation>
  </EntityType>
  <EntityContainer Name="C">
    <EntitySet Name="items" EntityType="b.Item" />
  </EntityContainer>
</Schema>`;

    const model = parseCsdl(bareXml);
    expect(model.namespace).toBe('Bare.Ns');
    expect(model.alias).toBe('b');
    expect(model.entityTypes['Bare.Ns.Item']?.properties['quote&apos']).toEqual({
      kind: 'primitive',
      type: 'Edm.String',
      nullable: true,
    });
    expect(model.entitySets['items']?.entityType).toBe('Bare.Ns.Item');
  });
});
