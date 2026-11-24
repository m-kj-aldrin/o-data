import { describe, expect, test } from 'bun:test';
import { emitSchemaModule } from '../../src/parser/emit.js';
import { finalizeCsdlModel } from '../../src/parser/finalize.js';
import { parseCsdl } from '../../src/parser/parse.js';

const EMIT_FIXTURE_XML = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Demo.Service" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EnumType Name="Status">
        <Member Name="Draft" />
        <Member Name="Published" />
      </EnumType>
      <EnumType Name="Perms" IsFlags="true">
        <Member Name="Read" Value="1" />
        <Member Name="Write" Value="2" />
      </EnumType>
      <ComplexType Name="TreeNode">
        <Property Name="label" Type="Edm.String" Nullable="false" />
        <Property Name="parent" Type="Demo.Service.TreeNode" />
      </ComplexType>
      <EntityType Name="BaseDoc" Abstract="true">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Guid" Nullable="false" />
        <Property Name="code" Type="Edm.Int32" Nullable="false" />
        <Property Name="createdAt" Type="Edm.DateTimeOffset" Nullable="false" />
      </EntityType>
      <EntityType Name="Article" BaseType="Demo.Service.BaseDoc">
        <Property Name="code" Type="Edm.String" Nullable="false" />
        <Property Name="dueDate" Type="Edm.Date" Nullable="false" />
        <Property Name="status" Type="Demo.Service.Status" Nullable="false" />
        <Property Name="perms" Type="Demo.Service.Perms" />
        <Property Name="tree" Type="Demo.Service.TreeNode" />
        <Property Name="kebab-prop" Type="Edm.String" />
        <NavigationProperty Name="author" Type="Demo.Service.Author" />
      </EntityType>
      <EntityType Name="Author">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Guid" Nullable="false" />
        <Property Name="name" Type="Edm.String" Nullable="false" />
      </EntityType>
      <Action Name="Publish" IsBound="true">
        <Parameter Name="entity" Type="Demo.Service.BaseDoc" Nullable="false" />
        <Parameter Name="note" Type="Edm.String" />
        <ReturnType Type="Edm.Boolean" Nullable="false" />
      </Action>
      <Function Name="Search" IsBound="true">
        <Parameter Name="entities" Type="Collection(Demo.Service.Article)" Nullable="false" />
        <Parameter Name="q" Type="Edm.String" Nullable="false" />
        <ReturnType Type="Collection(Demo.Service.Article)" />
      </Function>
      <Function Name="Search" IsBound="true">
        <Parameter Name="entities" Type="Collection(Demo.Service.Article)" Nullable="false" />
        <Parameter Name="q" Type="Edm.String" Nullable="false" />
        <Parameter Name="limit" Type="Edm.Int32" Nullable="false" />
        <ReturnType Type="Collection(Demo.Service.Article)" />
      </Function>
      <Function Name="Version">
        <ReturnType Type="Edm.String" Nullable="false" />
      </Function>
      <EntityContainer Name="Container">
        <EntitySet Name="articles" EntityType="Demo.Service.Article">
          <NavigationPropertyBinding Path="author" Target="authors" />
        </EntitySet>
        <EntitySet Name="authors" EntityType="Demo.Service.Author" />
        <Singleton Name="featured" Type="Demo.Service.Article" />
        <FunctionImport Name="Version" Function="Demo.Service.Version" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

describe('Pass 4: emitSchemaModule', () => {
  test('emits deterministic flat interfaces, createSchema<Model>, dual exports, and omits absent alias', () => {
    const finalized = finalizeCsdlModel(parseCsdl(EMIT_FIXTURE_XML));
    const code1 = emitSchemaModule(finalized);
    const code2 = emitSchemaModule(finalized);

    expect(code1).toBe(code2);
    expect(code1).toContain("from '@mkja/o-data/schema';");
    expect(code1).toContain('createSchema<DemoServiceServiceModel>');
    expect(code1).toContain('export const demo_service_schema: TypedSchema<DemoServiceServiceModel>');
    expect(code1).toContain('export const schema: TypedSchema<DemoServiceServiceModel> = demo_service_schema;');

    // No alias property emitted when Schema has no Alias
    expect(code1).not.toContain('alias:');

    // Zero recursive conditional types
    expect(code1).not.toContain('Simplify');
    expect(code1).not.toContain('FlattenEntityType');
    expect(code1).not.toContain('EntitySetToQueryableEntity');

    // Flat pre-resolved interfaces with child property override (`code: string`, not `number`)
    expect(code1).toContain('export interface Article {\n');
    expect(code1).toContain('  readonly code: string;\n');
    expect(code1).toContain('  readonly createdAt: EdmDateTimeOffset;\n');
    expect(code1).toContain('export interface ArticleInput {\n');
    expect(code1).toContain('  readonly createdAt: Date | EdmDateTimeOffset;\n');
    expect(code1).toContain('  readonly dueDate: EdmDate;\n');
    expect(code1).toContain('  readonly "kebab-prop": string | null;\n');

    // Inherited & overloaded bound operations emitted on Article
    expect(code1).toContain('readonly Publish: OperationModel<');
    expect(code1).toContain('readonly Search: OperationModel<');
    expect(code1).toContain(' | OperationModel<');

    // Flags vs regular enum types
    expect(code1).toContain('export type Perms = string;');
    expect(code1).toContain('export type PermsInput = keyof typeof Perms | number | (string & {});');
    expect(code1).toContain('export type Status = keyof typeof Status;');
  });

  test('handles identifier collisions between entities, enums, reserved TS words, and special keys', () => {
    const collisionXml = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Collision.Ns" Alias="col" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EnumType Name="Status">
        <Member Name="Open" Value="0" />
      </EnumType>
      <ComplexType Name="Object">
        <Property Name="__proto__" Type="Edm.String" />
      </ComplexType>
      <EntityType Name="Status">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Guid" Nullable="false" />
        <Property Name="state" Type="col.Status" Nullable="false" />
        <Property Name="meta" Type="col.Object" />
      </EntityType>
      <EntityContainer Name="C">
        <EntitySet Name="statuses" EntityType="col.Status" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

    const finalized = finalizeCsdlModel(parseCsdl(collisionXml));
    const code = emitSchemaModule(finalized);

    expect(code).toContain('alias: "col"');
    expect(code).toContain('export const Status = {');
    expect(code).toContain('export interface Status_2 {');
    expect(code).toContain('export interface Object_2 {');
    expect(code).toContain('["__proto__"]:');
  });
});
