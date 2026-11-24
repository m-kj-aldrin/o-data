import { describe, expect, test } from 'bun:test';
import { defineConfig } from '../../src/parser/config.js';
import { filterCsdlModel } from '../../src/parser/filter.js';
import { parseCsdl } from '../../src/parser/parse.js';

const FILTER_FIXTURE_XML = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Test.Svc" Alias="svc" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EnumType Name="StateCode">
        <Member Name="Open" Value="0" />
        <Member Name="Closed" Value="1" />
      </EnumType>
      <EnumType Name="SecretEnum">
        <Member Name="Hidden" Value="0" />
      </EnumType>
      <ComplexType Name="SecretComplex">
        <Property Name="code" Type="Edm.String" />
      </ComplexType>
      <ComplexType Name="Address">
        <Property Name="street" Type="Edm.String" Nullable="false" />
        <Property Name="state" Type="svc.StateCode" />
      </ComplexType>
      <EntityType Name="BaseEntity" Abstract="true">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Guid" Nullable="false" />
        <Property Name="_base_meta" Type="Edm.String" />
      </EntityType>
      <EntityType Name="Contact" BaseType="svc.BaseEntity">
        <Property Name="fullName" Type="Edm.String" Nullable="false" />
        <Property Name="_internal_tag" Type="Edm.String" />
        <Property Name="adx_portal" Type="Edm.Boolean" />
        <Property Name="address" Type="svc.Address" />
        <Property Name="secretData" Type="svc.SecretComplex" />
        <Property Name="secretEnumProp" Type="svc.SecretEnum" />
        <NavigationProperty Name="primaryAccount" Type="svc.Account" />
        <NavigationProperty Name="tmp_link" Type="svc.Account" />
      </EntityType>
      <EntityType Name="Account" BaseType="svc.BaseEntity">
        <Property Name="name" Type="Edm.String" Nullable="false" />
      </EntityType>
      <EntityType Name="LegacyItem" BaseType="svc.BaseEntity">
        <Property Name="title" Type="Edm.String" />
      </EntityType>
      <Action Name="Touch" IsBound="true">
        <Parameter Name="entity" Type="svc.BaseEntity" Nullable="false" />
      </Action>
      <Action Name="SendInvite" IsBound="true">
        <Parameter Name="entity" Type="svc.Contact" Nullable="false" />
      </Action>
      <Action Name="CloseContact" IsBound="true">
        <Parameter Name="entity" Type="svc.Contact" Nullable="false" />
      </Action>
      <Action Name="AccountAction" IsBound="true">
        <Parameter Name="entity" Type="svc.Account" Nullable="false" />
      </Action>
      <Function Name="GetSummary" IsBound="true">
        <Parameter Name="entity" Type="svc.Contact" Nullable="false" />
        <ReturnType Type="Edm.String" Nullable="false" />
      </Function>
      <Function Name="GetAudit" IsBound="true">
        <Parameter Name="entity" Type="svc.Contact" Nullable="false" />
        <ReturnType Type="Edm.String" Nullable="false" />
      </Function>
      <Action Name="GlobalCleanup">
        <ReturnType Type="Edm.Boolean" Nullable="false" />
      </Action>
      <Action Name="ResolveLegacy">
        <Parameter Name="item" Type="svc.LegacyItem" Nullable="false" />
      </Action>
      <Function Name="WhoAmI">
        <ReturnType Type="Edm.Guid" Nullable="false" />
      </Function>
      <Function Name="ServerStats">
        <ReturnType Type="Edm.Int32" Nullable="false" />
      </Function>
      <EntityContainer Name="Container">
        <EntitySet Name="contacts" EntityType="svc.Contact" />
        <EntitySet Name="vip_contacts" EntityType="svc.Contact" />
        <EntitySet Name="accounts" EntityType="svc.Account" />
        <EntitySet Name="legacy_items" EntityType="svc.LegacyItem" />
        <Singleton Name="me" Type="svc.Contact" />
        <ActionImport Name="GlobalCleanup" Action="svc.GlobalCleanup" />
        <ActionImport Name="ResolveLegacy" Action="svc.ResolveLegacy" />
        <FunctionImport Name="WhoAmI" Function="svc.WhoAmI" />
        <FunctionImport Name="ServerStats" Function="svc.ServerStats" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

describe('Pass 2: filterCsdlModel', () => {
  test('wantedEntities array keeps wanted sets + shared types cleanly and navs never introduce unwanted sets', () => {
    const raw = parseCsdl(FILTER_FIXTURE_XML);
    const filtered = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['contacts'],
      }),
    );

    expect(Object.keys(filtered.entitySets)).toEqual(['contacts']);
    expect(filtered.entitySets['vip_contacts']).toBeUndefined();
    expect(filtered.entitySets['accounts']).toBeUndefined();
    expect(filtered.entityTypes['Test.Svc.Contact']).toBeDefined();
    // BaseEntity kept as inherited baseType (no unwanted EntitySet added)
    expect(filtered.entityTypes['Test.Svc.BaseEntity']).toBeDefined();
    // Account NOT added just because Contact has primaryAccount navigation
    expect(filtered.entityTypes['Test.Svc.Account']).toBeUndefined();
  });

  test('preserves multiple EntitySets sharing one EntityType when wanted', () => {
    const raw = parseCsdl(FILTER_FIXTURE_XML);
    const filtered = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['contacts', 'vip_contacts'],
      }),
    );

    expect(Object.keys(filtered.entitySets).sort()).toEqual(['contacts', 'vip_contacts']);
    expect(filtered.entityTypes['Test.Svc.Contact']).toBeDefined();
  });

  test('preserves _-prefixed properties unless explicitly configured in excludeFilters.properties', () => {
    const raw = parseCsdl(FILTER_FIXTURE_XML);

    const withoutPropExclude = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['contacts'],
      }),
    );
    expect(withoutPropExclude.entityTypes['Test.Svc.Contact']?.properties['_internal_tag']).toBeDefined();
    expect(withoutPropExclude.entityTypes['Test.Svc.BaseEntity']?.properties['_base_meta']).toBeDefined();

    const withPropExclude = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['contacts'],
        excludeFilters: {
          properties: ['^_', '^adx_'],
          navigations: ['^tmp_'],
        },
      }),
    );
    const contact = withPropExclude.entityTypes['Test.Svc.Contact']!;
    expect(contact.properties['_internal_tag']).toBeUndefined();
    expect(contact.properties['adx_portal']).toBeUndefined();
    expect(contact.properties['fullName']).toBeDefined();
    expect(contact.navigations['tmp_link']).toBeUndefined();
    expect(contact.navigations['primaryAccount']).toBeDefined();
    expect(withPropExclude.entityTypes['Test.Svc.BaseEntity']?.properties['_base_meta']).toBeUndefined();
  });

  test('treats excludeFilters.enums separately from excludeFilters.complexTypes', () => {
    const raw = parseCsdl(FILTER_FIXTURE_XML);

    const enumOnlyExcluded = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['contacts'],
        excludeFilters: {
          enums: ['Secret.*'],
        },
      }),
    );
    expect(enumOnlyExcluded.enums['Test.Svc.SecretEnum']).toBeUndefined();
    expect(enumOnlyExcluded.enums['Test.Svc.StateCode']).toBeDefined();
    // SecretComplex is NOT touched when only excludeFilters.enums is configured!
    expect(enumOnlyExcluded.complexTypes['Test.Svc.SecretComplex']).toBeDefined();
    expect(enumOnlyExcluded.entityTypes['Test.Svc.Contact']?.properties['secretEnumProp']).toBeUndefined();
    expect(enumOnlyExcluded.entityTypes['Test.Svc.Contact']?.properties['secretData']).toBeDefined();

    const complexOnlyExcluded = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['contacts'],
        excludeFilters: {
          complexTypes: ['Secret.*'],
        },
      }),
    );
    expect(complexOnlyExcluded.complexTypes['Test.Svc.SecretComplex']).toBeUndefined();
    expect(complexOnlyExcluded.enums['Test.Svc.SecretEnum']).toBeDefined();
    expect(complexOnlyExcluded.entityTypes['Test.Svc.Contact']?.properties['secretData']).toBeUndefined();
  });

  test('selectionMode === "only" strictly honors EMPTY arrays ([] keeps 0 items)', () => {
    const raw = parseCsdl(FILTER_FIXTURE_XML);

    const zeroEntities = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        selectionMode: 'only',
        onlyEntities: [],
      }),
    );
    expect(Object.keys(zeroEntities.entitySets)).toEqual([]);
    expect(Object.keys(zeroEntities.entityTypes)).toEqual([]);
    expect(Object.keys(zeroEntities.singletons)).toEqual([]);

    const zeroOps = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: 'ALL',
        wantedUnboundActions: 'ALL',
        wantedUnboundFunctions: 'ALL',
        selectionMode: 'only',
        onlyEntities: ['contacts', 'BaseEntity'],
        onlyBoundActions: [],
        onlyBoundFunctions: [],
        onlyUnboundActions: [],
        onlyUnboundFunctions: [],
      }),
    );
    expect(Object.keys(zeroOps.entitySets)).toEqual(['contacts']);
    expect(zeroOps.actions).toEqual([]);
    expect(zeroOps.functions).toEqual([]);
    expect(zeroOps.actionImports).toEqual({});
    expect(zeroOps.functionImports).toEqual({});
  });

  test('mask rules override wanted* and only*, support set/short/FQN keys, and support symmetric onlyBoundFunctionsByEntity', () => {
    const raw = parseCsdl(FILTER_FIXTURE_XML);

    const masked = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: 'ALL',
        wantedUnboundActions: ['GlobalCleanup', 'ResolveLegacy'],
        wantedUnboundFunctions: ['WhoAmI', 'ServerStats'],
        selectionMode: 'only',
        onlyEntities: ['contacts', 'vip_contacts', 'accounts', 'BaseEntity'],
        onlyBoundActions: ['SendInvite', 'CloseContact', 'AccountAction', 'Touch'],
        onlyBoundFunctions: ['GetSummary', 'GetAudit'],
        onlyUnboundActions: ['GlobalCleanup'],
        onlyUnboundFunctions: ['WhoAmI', 'ServerStats'],
        mask: {
          // Mask vip_contacts by set name, Account by FQN
          entities: ['vip_contacts', '^Test\\.Svc\\.Account$'],
          // Mask Touch on BaseEntity by short name, keep only SendInvite on contacts, keep only GetSummary on Test.Svc.Contact
          boundActionsByEntity: {
            BaseEntity: 'ALL',
          },
          onlyBoundActionsByEntity: {
            contacts: ['SendInvite'],
          },
          onlyBoundFunctionsByEntity: {
            'Test.Svc.Contact': ['GetSummary'],
          },
          unboundActions: ['GlobalCleanup'],
          unboundFunctions: ['ServerStats'],
        },
      }),
    );

    expect(Object.keys(masked.entitySets)).toEqual(['contacts']);
    expect(masked.entityTypes['Test.Svc.Account']).toBeUndefined();
    expect(masked.entityTypes['Test.Svc.Contact']).toBeDefined();

    // Only SendInvite survives (Touch masked on BaseEntity, CloseContact filtered by onlyBoundActionsByEntity, AccountAction dropped with Account)
    expect(masked.actions.map((a) => a.name)).toEqual(['SendInvite']);
    // Only GetSummary and WhoAmI survive (GetAudit dropped by symmetric onlyBoundFunctionsByEntity, ServerStats masked)
    expect(masked.functions.map((f) => f.name)).toEqual(['GetSummary', 'WhoAmI']);
    expect(Object.keys(masked.actionImports)).toEqual([]);
    expect(Object.keys(masked.functionImports)).toEqual(['WhoAmI']);
  });

  test('mask.boundActionsByEntity overrides mask.onlyBoundActionsByEntity when both match', () => {
    const raw = parseCsdl(FILTER_FIXTURE_XML);

    const masked = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['contacts'],
        mask: {
          onlyBoundActionsByEntity: {
            Contact: ['SendInvite', 'CloseContact'],
          },
          boundActionsByEntity: {
            contacts: ['CloseContact'],
          },
        },
      }),
    );

    const contactBoundActionNames = masked.actions
      .filter((a) => a.bindingEntityType === 'Test.Svc.Contact')
      .map((a) => a.name);
    expect(contactBoundActionNames).toEqual(['SendInvite']);
  });

  test('additive mode explicitly wanted unbound action pulls non-excluded entity dependency', () => {
    const raw = parseCsdl(FILTER_FIXTURE_XML);

    const filtered = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['contacts'],
        wantedUnboundActions: ['ResolveLegacy'],
      }),
    );

    expect(filtered.entityTypes['Test.Svc.LegacyItem']).toBeDefined();
    expect(filtered.actions.some((a) => a.name === 'ResolveLegacy')).toBe(true);
    // Does not force unwanted legacy_items EntitySet into entitySets
    expect(filtered.entitySets['legacy_items']).toBeUndefined();
  });
});
