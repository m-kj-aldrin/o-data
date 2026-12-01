import { describe, expect, test } from 'bun:test';
import { defineConfig } from '../../src/parser/config.js';
import { filterCsdlModel } from '../../src/parser/filter.js';
import { finalizeCsdlModel } from '../../src/parser/finalize.js';
import { parseCsdl, type CsdlModel } from '../../src/parser/parse.js';

const INHERITANCE_AND_PRUNING_XML = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Shop.Api" Alias="shop" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EnumType Name="UsedEnum">
        <Member Name="One" Value="1" />
      </EnumType>
      <EnumType Name="OrphanEnum">
        <Member Name="Zero" Value="0" />
      </EnumType>
      <EnumType Name="OpPrunedEnum">
        <Member Name="Nope" Value="0" />
      </EnumType>
      <ComplexType Name="BaseAddress">
        <Property Name="line1" Type="Edm.String" Nullable="false" />
        <Property Name="code" Type="Edm.Int32" Nullable="false" />
        <NavigationProperty Name="excludedNav" Type="shop.ExcludedTarget" />
      </ComplexType>
      <ComplexType Name="Address" BaseType="shop.BaseAddress">
        <Property Name="code" Type="Edm.String" Nullable="false" />
        <Property Name="tag" Type="shop.UsedEnum" Nullable="false" />
      </ComplexType>
      <ComplexType Name="OrphanComplex">
        <Property Name="orphanEnum" Type="shop.OrphanEnum" />
      </ComplexType>
      <ComplexType Name="OpPrunedComplex">
        <Property Name="hidden" Type="shop.OpPrunedEnum" />
      </ComplexType>
      <EntityType Name="RootEntity" Abstract="true">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Guid" Nullable="false" />
        <Property Name="rootCode" Type="Edm.Int32" Nullable="false" />
        <Action Name="RootPing" />
      </EntityType>
      <EntityType Name="MidMaskedEntity" BaseType="shop.RootEntity" Abstract="true">
        <Property Name="midLabel" Type="Edm.String" Nullable="false" />
        <Property Name="rootCode" Type="Edm.String" Nullable="false" />
        <NavigationProperty Name="midExcludedNav" Type="shop.ExcludedTarget" />
        <NavigationProperty Name="midLiveNav" Type="shop.Category" />
      </EntityType>
      <EntityType Name="Product" BaseType="shop.MidMaskedEntity">
        <Property Name="title" Type="Edm.String" Nullable="false" />
        <Property Name="shippingAddress" Type="shop.Address" />
        <NavigationProperty Name="category" Type="shop.Category" />
        <NavigationProperty Name="excludedTarget" Type="shop.ExcludedTarget" />
      </EntityType>
      <EntityType Name="Category">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Int32" Nullable="false" />
        <Property Name="name" Type="Edm.String" Nullable="false" />
      </EntityType>
      <EntityType Name="ExcludedTarget">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Int32" Nullable="false" />
      </EntityType>
      <Action Name="MidKeepAction" IsBound="true">
        <Parameter Name="entity" Type="shop.MidMaskedEntity" Nullable="false" />
        <ReturnType Type="Edm.Boolean" Nullable="false" />
      </Action>
      <Action Name="MidMaskedAction" IsBound="true">
        <Parameter Name="entity" Type="shop.MidMaskedEntity" Nullable="false" />
      </Action>
      <Action Name="NeedsExcludedParam" IsBound="true">
        <Parameter Name="entity" Type="shop.Product" Nullable="false" />
        <Parameter Name="target" Type="shop.ExcludedTarget" Nullable="false" />
      </Action>
      <Action Name="ReturnsOpPrunedComplex" IsBound="true">
        <Parameter Name="entity" Type="shop.Product" Nullable="false" />
        <Parameter Name="target" Type="shop.ExcludedTarget" Nullable="false" />
        <ReturnType Type="shop.OpPrunedComplex" />
      </Action>
      <Action Name="BoundShadowTarget" IsBound="true">
        <Parameter Name="entity" Type="shop.Product" Nullable="false" />
      </Action>
      <Action Name="GlobalOk">
        <ReturnType Type="Edm.String" Nullable="false" />
      </Action>
      <Function Name="BoundFuncShadowTarget" IsBound="true">
        <Parameter Name="entity" Type="shop.Product" Nullable="false" />
        <ReturnType Type="Edm.String" Nullable="false" />
      </Function>
      <Function Name="GlobalFuncOk">
        <ReturnType Type="Edm.Int32" Nullable="false" />
      </Function>
      <EntityContainer Name="Container">
        <EntitySet Name="products" EntityType="shop.Product">
          <NavigationPropertyBinding Path="category" Target="categories" />
          <NavigationPropertyBinding Path="excludedTarget" Target="excluded_targets" />
        </EntitySet>
        <EntitySet Name="categories" EntityType="shop.Category" />
        <EntitySet Name="excluded_targets" EntityType="shop.ExcludedTarget" />
        <ActionImport Name="GlobalOk" Action="shop.GlobalOk" />
        <ActionImport Name="ShadowedByBound" Action="shop.BoundShadowTarget" />
        <ActionImport Name="MissingAction" Action="shop.DoesNotExist" />
        <FunctionImport Name="GlobalFuncOk" Function="shop.GlobalFuncOk" />
        <FunctionImport Name="ShadowedFuncByBound" Function="shop.BoundFuncShadowTarget" />
        <FunctionImport Name="MissingFunc" Function="shop.MissingFn" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

describe('Pass 3: finalizeCsdlModel', () => {
  test('closes masked baseType chains, updates nearest surviving baseType, and does not leak masked ancestor ops', () => {
    const raw = parseCsdl(INHERITANCE_AND_PRUNING_XML);
    const filtered = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['products', 'categories'],
        wantedUnboundActions: ['GlobalOk'],
        excludeFilters: {
          complexTypes: ['BaseAddress'],
        },
        mask: {
          entities: ['MidMaskedEntity'],
          boundActionsByEntity: {
            MidMaskedEntity: ['MidMaskedAction'],
          },
        },
      }),
    );

    const finalized = finalizeCsdlModel(filtered);
    const { runtime } = finalized;

    // MidMaskedEntity is gone, Product points directly to nearest surviving RootEntity
    expect(runtime.entityTypes['MidMaskedEntity']).toBeUndefined();
    expect(runtime.entityTypes['RootEntity']).toBeDefined();
    expect(runtime.entityTypes['Product']?.baseType).toBe('RootEntity');

    // MidMaskedEntity's properties and surviving navigations were inlined onto Product
    expect(runtime.entityTypes['Product']?.properties['midLabel']).toBeDefined();
    expect(runtime.entityTypes['Product']?.properties['rootCode']).toEqual({
      kind: 'primitive',
      type: 'Edm.String',
    });
    expect(runtime.entityTypes['Product']?.navigations['midLiveNav']).toEqual({
      target: 'Category',
      collection: false,
      nullable: true,
    });
    // Dangling navigations to ExcludedTarget were pruned!
    expect(runtime.entityTypes['Product']?.navigations['midExcludedNav']).toBeUndefined();
    expect(runtime.entityTypes['Product']?.navigations['excludedTarget']).toBeUndefined();

    // Non-masked bound action MidKeepAction inlined onto Product (alongside Product's own BoundShadowTarget); masked MidMaskedAction did NOT leak
    const productBoundActions = runtime.actions.filter(
      (a) => a.isBound && a.bindingEntityType === 'Product',
    );
    expect(productBoundActions.map((a) => a.name).sort()).toEqual([
      'BoundShadowTarget',
      'MidKeepAction',
    ]);

    // ComplexType BaseAddress excluded -> Address closed with inlined line1 & code override preserved, dangling nav pruned
    expect(runtime.complexTypes['BaseAddress']).toBeUndefined();
    const addr = runtime.complexTypes['Address'];
    expect(addr?.baseType).toBeUndefined();
    expect(addr?.properties['line1']).toEqual({ kind: 'primitive', type: 'Edm.String' });
    expect(addr?.properties['code']).toEqual({ kind: 'primitive', type: 'Edm.String' });
    expect(addr?.navigations).toBeUndefined();
  });

  test('inlines keys from skipped root ancestor when all baseTypes are masked', () => {
    const raw = parseCsdl(INHERITANCE_AND_PRUNING_XML);
    const filtered = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['products', 'categories'],
        mask: {
          entities: ['RootEntity', 'MidMaskedEntity'],
        },
      }),
    );

    const finalized = finalizeCsdlModel(filtered);
    const product = finalized.runtime.entityTypes['Product']!;
    expect(product.baseType).toBeUndefined();
    expect(product.keys).toEqual([{ name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } }]);
    expect(product.properties['id']).toBeDefined();
    expect(product.properties['midLabel']).toBeDefined();
  });

  test('cascade prunes dangling navigationBindings, ops, and imports, and sweeps unreachable enums/complexTypes', () => {
    const raw = parseCsdl(INHERITANCE_AND_PRUNING_XML);
    const filtered = filterCsdlModel(
      raw,
      defineConfig({
        inputPath: 'csdl.xml',
        outputPath: '.',
        wantedEntities: ['products', 'categories'],
        wantedUnboundActions: 'ALL',
        wantedUnboundFunctions: 'ALL',
      }),
    );

    const finalized = finalizeCsdlModel(filtered);
    const { runtime } = finalized;

    // NavigationPropertyBinding to excluded_targets pruned; category -> categories kept
    expect(runtime.entitySets['products']?.navigationBindings).toEqual({
      category: 'categories',
    });

    // Operations referencing ExcludedTarget pruned
    expect(runtime.actions.some((a) => a.name === 'NeedsExcludedParam')).toBe(false);
    expect(runtime.actions.some((a) => a.name === 'ReturnsOpPrunedComplex')).toBe(false);

    // ShadowedByBound and Missing removed from actionImports & functionImports; valid imports kept
    expect(runtime.actionImports).toEqual({ GlobalOk: 'Shop.Api.GlobalOk' });
    expect(runtime.functionImports).toEqual({ GlobalFuncOk: 'Shop.Api.GlobalFuncOk' });

    // Mark-and-sweep GC swept OrphanComplex, OrphanEnum, OpPrunedComplex, OpPrunedEnum while keeping Address & UsedEnum
    expect(Object.keys(runtime.complexTypes).sort()).toEqual(['Address', 'BaseAddress']);
    expect(Object.keys(runtime.enums)).toEqual(['UsedEnum']);
  });

  test('handles circular baseType chains cleanly without infinite recursion', () => {
    const cyclicModel: CsdlModel = {
      namespace: 'Cyclic.Ns',
      schemas: [{ namespace: 'Cyclic.Ns' }],
      enums: {},
      complexTypes: {
        'Cyclic.Ns.C1': {
          name: 'C1',
          namespace: 'Cyclic.Ns',
          fqn: 'Cyclic.Ns.C1',
          baseType: 'Cyclic.Ns.C2',
          properties: { a: { kind: 'primitive', type: 'Edm.String' } },
          navigations: {},
        },
        'Cyclic.Ns.C2': {
          name: 'C2',
          namespace: 'Cyclic.Ns',
          fqn: 'Cyclic.Ns.C2',
          baseType: 'Cyclic.Ns.C1',
          properties: { b: { kind: 'primitive', type: 'Edm.Int32' } },
          navigations: {},
        },
      },
      entityTypes: {
        'Cyclic.Ns.Self': {
          name: 'Self',
          namespace: 'Cyclic.Ns',
          fqn: 'Cyclic.Ns.Self',
          baseType: 'Cyclic.Ns.Self',
          abstract: false,
          keys: [{ name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } }],
          properties: {
            id: { kind: 'primitive', type: 'Edm.Guid' },
            c: { kind: 'complex', target: 'Cyclic.Ns.C1' },
          },
          navigations: {},
        },
      },
      entitySets: {
        selves: { name: 'selves', entityType: 'Cyclic.Ns.Self', navigationBindings: {} },
      },
      singletons: {},
      actions: [],
      functions: [],
      actionImports: {},
      functionImports: {},
    };

    const finalized = finalizeCsdlModel(cyclicModel);
    expect(finalized.runtime.entityTypes['Self']).toBeDefined();
    expect(finalized.runtime.complexTypes['C1']).toBeDefined();
    expect(finalized.runtime.complexTypes['C2']).toBeDefined();
  });

  test('disambiguates colliding short names across multiple schemas deterministically', () => {
    const multiNsModel: CsdlModel = {
      namespace: 'Primary.Ns',
      schemas: [{ namespace: 'Primary.Ns' }, { namespace: 'Secondary.Ns' }],
      enums: {
        'Primary.Ns.Status': {
          name: 'Status',
          namespace: 'Primary.Ns',
          fqn: 'Primary.Ns.Status',
          isFlags: false,
          members: { Ok: 0 },
        },
        'Secondary.Ns.Status': {
          name: 'Status',
          namespace: 'Secondary.Ns',
          fqn: 'Secondary.Ns.Status',
          isFlags: false,
          members: { Warn: 1 },
        },
      },
      complexTypes: {},
      entityTypes: {
        'Primary.Ns.Item': {
          name: 'Item',
          namespace: 'Primary.Ns',
          fqn: 'Primary.Ns.Item',
          abstract: false,
          keys: [{ name: 'id', type: { kind: 'primitive', type: 'Edm.String' } }],
          properties: {
            id: { kind: 'primitive', type: 'Edm.String' },
            pStatus: { kind: 'enum', target: 'Primary.Ns.Status' },
            sStatus: { kind: 'enum', target: 'Secondary.Ns.Status' },
          },
          navigations: {},
        },
      },
      entitySets: {
        items: { name: 'items', entityType: 'Primary.Ns.Item', navigationBindings: {} },
      },
      singletons: {},
      actions: [],
      functions: [],
      actionImports: {},
      functionImports: {},
    };

    const finalized = finalizeCsdlModel(multiNsModel);
    expect(Object.keys(finalized.runtime.enums).sort()).toEqual(['Secondary.Ns.Status', 'Status']);
    expect(finalized.runtime.enums['Status']?.namespace).toBeUndefined();
    expect(finalized.runtime.enums['Secondary.Ns.Status']?.namespace).toBe('Secondary.Ns');
    expect(finalized.runtime.entityTypes['Item']?.properties['pStatus']).toEqual({
      kind: 'enum',
      target: 'Status',
    });
    expect(finalized.runtime.entityTypes['Item']?.properties['sStatus']).toEqual({
      kind: 'enum',
      target: 'Secondary.Ns.Status',
    });
  });

  test('referential-integrity check throws clear errors for dangling baseTypes, entitySet targets, and property targets', () => {
    const baseValid: CsdlModel = {
      namespace: 'Broken.Ns',
      schemas: [{ namespace: 'Broken.Ns' }],
      enums: {},
      complexTypes: {},
      entityTypes: {
        'Broken.Ns.Item': {
          name: 'Item',
          namespace: 'Broken.Ns',
          fqn: 'Broken.Ns.Item',
          abstract: false,
          keys: [],
          properties: {},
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

    expect(() =>
      finalizeCsdlModel({
        ...baseValid,
        entityTypes: {
          'Broken.Ns.Item': {
            ...baseValid.entityTypes['Broken.Ns.Item']!,
            baseType: 'Broken.Ns.MissingBase',
          },
        },
      }),
    ).toThrow(/dangling baseType "Broken\.Ns\.MissingBase"/i);

    expect(() =>
      finalizeCsdlModel({
        ...baseValid,
        entityTypes: {
          'Broken.Ns.Item': {
            ...baseValid.entityTypes['Broken.Ns.Item']!,
            properties: {
              brokenEnum: { kind: 'enum', target: 'Broken.Ns.MissingEnum' },
            },
          },
        },
      }),
    ).toThrow(/missing enum type "Broken\.Ns\.MissingEnum"/i);

    expect(() =>
      finalizeCsdlModel({
        ...baseValid,
        entityTypes: {
          'Broken.Ns.Item': {
            ...baseValid.entityTypes['Broken.Ns.Item']!,
            properties: {
              brokenComplex: { kind: 'complex', target: 'Broken.Ns.MissingComplex' },
            },
          },
        },
      }),
    ).toThrow(/missing complex type "Broken\.Ns\.MissingComplex"/i);
  });

  test('preserves CSDL parameter declaration order on finalized actions and functions', () => {
    const model: CsdlModel = {
      namespace: 'Order.Ns',
      schemas: [{ namespace: 'Order.Ns' }],
      enums: {},
      complexTypes: {},
      entityTypes: {
        'Order.Ns.Person': {
          name: 'Person',
          namespace: 'Order.Ns',
          fqn: 'Order.Ns.Person',
          abstract: false,
          keys: [{ name: 'UserName', type: { kind: 'primitive', type: 'Edm.String' } }],
          properties: {
            UserName: { kind: 'primitive', type: 'Edm.String' },
          },
          navigations: {},
        },
      },
      entitySets: {
        People: { name: 'People', entityType: 'Order.Ns.Person', navigationBindings: {} },
      },
      singletons: {},
      actions: [
        {
          kind: 'action',
          name: 'ShareTrip',
          namespace: 'Order.Ns',
          fqn: 'Order.Ns.ShareTrip',
          isBound: true,
          bindingParameterName: 'person',
          bindingEntityType: 'Order.Ns.Person',
          bindingCollection: false,
          parameters: {
            userName: { kind: 'primitive', type: 'Edm.String' },
            tripId: { kind: 'primitive', type: 'Edm.Int32' },
          },
        },
      ],
      functions: [
        {
          kind: 'function',
          name: 'Lookup',
          namespace: 'Order.Ns',
          fqn: 'Order.Ns.Lookup',
          isBound: false,
          bindingCollection: false,
          parameters: {
            zeta: { kind: 'primitive', type: 'Edm.String' },
            alpha: { kind: 'primitive', type: 'Edm.Int32' },
          },
          returnType: { kind: 'primitive', type: 'Edm.Boolean' },
        },
      ],
      actionImports: {},
      functionImports: { Lookup: 'Order.Ns.Lookup' },
    };

    const finalized = finalizeCsdlModel(model);
    expect(Object.keys(finalized.runtime.actions[0]!.parameters)).toEqual(['userName', 'tripId']);
    expect(Object.keys(finalized.runtime.functions[0]!.parameters)).toEqual(['zeta', 'alpha']);
  });
});
