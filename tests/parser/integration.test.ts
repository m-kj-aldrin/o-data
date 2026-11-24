import { describe, expect, test } from 'bun:test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileCsdl, defineConfig, generateSchema } from '../../src/parser.js';
import { getSchemaIndex, type TypedSchema } from '../../src/schema.js';

const REPO_ROOT = path.resolve(import.meta.dir, '../..');
const TSC_BIN = path.join(REPO_ROOT, 'node_modules', '.bin', 'tsc');

const DYNAMICS_STYLE_MULTI_SCHEMA_XML = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Crm.Core" Alias="crm" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EnumType Name="TicketPriority">
        <Member Name="Low" />
        <Member Name="Normal" />
        <Member Name="High" />
      </EnumType>
      <EnumType Name="AccessMask" IsFlags="true">
        <Member Name="None" Value="0" />
        <Member Name="Read" Value="1" />
        <Member Name="Write" Value="2" />
      </EnumType>
      <ComplexType Name="BaseGeo">
        <Property Name="countryCode" Type="Edm.Int32" Nullable="false" />
        <Property Name="lat" Type="Edm.Double" />
      </ComplexType>
      <ComplexType Name="LocationInfo" BaseType="crm.BaseGeo">
        <Property Name="countryCode" Type="Edm.String" Nullable="false" />
        <Property Name="city" Type="Edm.String" />
        <Property Name="parent" Type="crm.LocationInfo" />
        <NavigationProperty Name="region" Type="Crm.Custom.Region" />
      </ComplexType>
      <EntityType Name="BaseEntity" Abstract="true">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Guid" Nullable="false" />
        <Property Name="createdOn" Type="Edm.DateTimeOffset" Nullable="false" />
        <Property Name="tag" Type="Edm.Int32" Nullable="false" />
        <NavigationProperty Name="owner" Type="crm.BaseEntity" />
      </EntityType>
      <EntityType Name="Contact" BaseType="crm.BaseEntity">
        <Property Name="tag" Type="Edm.String" Nullable="false" />
        <Property Name="fullName" Type="Edm.String" Nullable="false" />
        <Property Name="birthDate" Type="Edm.Date" />
        <Property Name="reminderTime" Type="Edm.TimeOfDay" />
        <Property Name="slaDuration" Type="Edm.Duration" />
        <Property Name="avatar" Type="Edm.Binary" />
        <Property Name="_primary_org_value" Type="Edm.Guid" />
        <Property Name="adx_legacy_field" Type="Edm.String" />
        <Property Name="priority" Type="crm.TicketPriority" Nullable="false" />
        <Property Name="perms" Type="crm.AccessMask" Nullable="false" />
        <Property Name="location" Type="crm.LocationInfo" />
        <NavigationProperty Name="primaryAccount" Type="crm.Account" />
        <NavigationProperty Name="manager" Type="crm.Contact" />
      </EntityType>
      <EntityType Name="Account" BaseType="crm.BaseEntity">
        <Property Name="name" Type="Edm.String" Nullable="false" />
        <NavigationProperty Name="contacts" Type="Collection(crm.Contact)" />
      </EntityType>
      <EntityType Name="OrderLine">
        <Key>
          <PropertyRef Name="orderId" />
          <PropertyRef Name="lineNo" />
        </Key>
        <Property Name="orderId" Type="Edm.Guid" Nullable="false" />
        <Property Name="lineNo" Type="Edm.Int32" Nullable="false" />
        <Property Name="sku" Type="Edm.String" Nullable="false" />
      </EntityType>
      <EntityType Name="ExcludedEntity" BaseType="crm.BaseEntity">
        <Property Name="secret" Type="Edm.String" />
      </EntityType>
      <Action Name="Touch" IsBound="true">
        <Parameter Name="entity" Type="crm.BaseEntity" Nullable="false" />
        <ReturnType Type="Edm.Boolean" Nullable="false" />
      </Action>
      <Action Name="MaskedBaseAction" IsBound="true">
        <Parameter Name="entity" Type="crm.BaseEntity" Nullable="false" />
      </Action>
      <Action Name="Assign" IsBound="true">
        <Parameter Name="entity" Type="crm.Contact" Nullable="false" />
        <Parameter Name="account" Type="crm.Account" Nullable="false" />
        <Parameter Name="backupContact" Type="crm.Contact" />
        <Parameter Name="relatedContacts" Type="Collection(crm.Contact)" />
        <Parameter Name="note" Type="Edm.String" />
        <ReturnType Type="crm.Contact" Nullable="false" />
      </Action>
      <Action Name="Assign" IsBound="true">
        <Parameter Name="entities" Type="Collection(crm.Contact)" Nullable="false" />
        <Parameter Name="account" Type="crm.Account" Nullable="false" />
        <ReturnType Type="Edm.Int32" Nullable="false" />
      </Action>
      <Action Name="Assign" IsBound="true">
        <Parameter Name="entity" Type="crm.Account" Nullable="false" />
        <Parameter Name="contact" Type="crm.Contact" Nullable="false" />
      </Action>
      <Function Name="Lookup" IsBound="true">
        <Parameter Name="entities" Type="Collection(crm.Contact)" Nullable="false" />
        <Parameter Name="query" Type="Edm.String" Nullable="false" />
        <ReturnType Type="Collection(crm.Contact)" />
      </Function>
      <Function Name="Lookup" IsBound="true">
        <Parameter Name="entities" Type="Collection(crm.Contact)" Nullable="false" />
        <Parameter Name="query" Type="Edm.String" Nullable="false" />
        <Parameter Name="limit" Type="Edm.Int32" Nullable="false" />
        <ReturnType Type="Collection(crm.Contact)" />
      </Function>
      <Action Name="ResetSystem">
        <ReturnType Type="Edm.Boolean" Nullable="false" />
      </Action>
      <Function Name="WhoAmI">
        <ReturnType Type="crm.Contact" Nullable="false" />
      </Function>
      <EntityContainer Name="ServiceContainer">
        <EntitySet Name="contacts" EntityType="crm.Contact">
          <NavigationPropertyBinding Path="primaryAccount" Target="accounts" />
        </EntitySet>
        <EntitySet Name="vip_contacts" EntityType="crm.Contact">
          <NavigationPropertyBinding Path="primaryAccount" Target="accounts" />
        </EntitySet>
        <EntitySet Name="accounts" EntityType="crm.Account">
          <NavigationPropertyBinding Path="contacts" Target="contacts" />
        </EntitySet>
        <EntitySet Name="order_lines" EntityType="crm.OrderLine" />
        <EntitySet Name="regions" EntityType="Crm.Custom.Region" />
        <EntitySet Name="excluded_entities" EntityType="crm.ExcludedEntity" />
        <Singleton Name="current_user" Type="crm.Contact">
          <NavigationPropertyBinding Path="primaryAccount" Target="accounts" />
        </Singleton>
        <ActionImport Name="ResetSystem" Action="crm.ResetSystem" />
        <FunctionImport Name="WhoAmI" Function="crm.WhoAmI" />
      </EntityContainer>
    </Schema>
    <Schema Namespace="Crm.Custom" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Region">
        <Key><PropertyRef Name="code" /></Key>
        <Property Name="code" Type="Edm.String" Nullable="false" />
        <Property Name="name" Type="Edm.String" Nullable="false" />
      </EntityType>
      <Function Name="Summary" IsBound="true">
        <Parameter Name="entity" Type="Crm.Custom.Region" Nullable="false" />
        <ReturnType Type="Edm.String" Nullable="false" />
      </Function>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

async function runTscNoEmit(tsconfigPath: string): Promise<{ exitCode: number; output: string }> {
  const proc = Bun.spawn(['bun', TSC_BIN, '--noEmit', '-p', tsconfigPath], {
    cwd: REPO_ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, output: `${stdout}\n${stderr}`.trim() };
}

describe('CSDL Compiler end-to-end integration', () => {
  test('compiles multi-schema CSDL with masked baseType closure, overloads, bindings, and passes tsc --noEmit + runtime checks', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odata-m6-tsc-'));
    try {
      const emitted = compileCsdl(DYNAMICS_STYLE_MULTI_SCHEMA_XML, {
        wantedEntities: ['contacts', 'vip_contacts', 'accounts', 'order_lines', 'regions'],
        wantedUnboundActions: ['ResetSystem'],
        wantedUnboundFunctions: ['WhoAmI'],
        excludeFilters: {
          properties: ['^adx_'],
        },
        mask: {
          // Mask BaseEntity so inheritance closure inlines id/createdOn/tag/Touch onto Contact & Account
          entities: ['BaseEntity'],
          boundActionsByEntity: {
            BaseEntity: ['MaskedBaseAction'],
          },
        },
      });

      // `_`-prefixed property preserved when not excluded; `adx_` property excluded
      expect(emitted).toContain('_primary_org_value');
      expect(emitted).not.toContain('adx_legacy_field');
      // Masked BaseEntity absent; Touch inlined onto Contact & Account; MaskedBaseAction did not leak
      expect(emitted).not.toContain('MaskedBaseAction');
      expect(emitted).not.toContain('ExcludedEntity');

      const generatedPath = path.join(tmpDir, 'generated-o-data-schema.ts');
      fs.writeFileSync(generatedPath, emitted, 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'package.json'), '{"type":"module"}\n', 'utf8');

      // Consumer verification file testing types, @ts-expect-error constraints, and runtime SchemaIndex
      const consumerCheck = `
import {
  getSchemaIndex,
  type EntityTypeFromEntitySet,
  type ServiceModel,
  type TypedSchema,
} from '@mkja/o-data/schema';
import {
  crm_core_schema,
  schema,
  type Contact,
  type ContactInput,
  type CrmCoreServiceModel,
} from './generated-o-data-schema.js';

type AssertExtends<Sub, Super> = [Sub] extends [Super] ? true : false;
type Expect<T extends true> = T;

type _M1 = Expect<AssertExtends<CrmCoreServiceModel, ServiceModel>>;
type _M2 = Expect<AssertExtends<typeof crm_core_schema, TypedSchema<CrmCoreServiceModel>>>;
type _M3 = Expect<AssertExtends<typeof schema, TypedSchema<CrmCoreServiceModel>>>;
type _Set1 = Expect<AssertExtends<EntityTypeFromEntitySet<CrmCoreServiceModel, 'contacts'>, 'Contact'>>;
type _Set2 = Expect<AssertExtends<EntityTypeFromEntitySet<CrmCoreServiceModel, 'vip_contacts'>, 'Contact'>>;
type _CompositeSingleKeyNever = [CrmCoreServiceModel['entities']['OrderLine']['singleKey']] extends [never] ? true : false;
type _CheckComposite = Expect<_CompositeSingleKeyNever>;

// Decision 2: Edm.Date rejects Date on input; Edm.DateTimeOffset accepts Date | string
const validContact: ContactInput = {
  id: '00000000-0000-0000-0000-000000000001',
  createdOn: new Date(),
  tag: 'vip',
  fullName: 'Ada Lovelace',
  birthDate: '1815-12-10',
  reminderTime: null,
  slaDuration: null,
  avatar: null,
  _primary_org_value: null,
  priority: 'High',
  perms: 'Read',
  location: {
    countryCode: 'GB',
    lat: null,
    city: 'London',
    parent: null,
  },
};

const badContactDate: ContactInput = {
  ...validContact,
  // @ts-expect-error Edm.Date must not accept Date instance
  birthDate: new Date(),
};

// Required non-nullable param vs optional nullable EntityParamRef & collection EntityParamRef on bound Action
type AssignParams = CrmCoreServiceModel['entities']['Contact']['entityActions']['Assign']['params'];
const okAssign: AssignParams = { account: 'acc-1', relatedContacts: [] };
const okAssignFull: AssignParams = {
  account: ['accounts', 'acc-1'],
  backupContact: null,
  relatedContacts: ['c1', ['contacts', 'c2']],
};
// @ts-expect-error missing required non-nullable account parameter
const badAssign: AssignParams = { note: 'hi' };

// Inherited Touch action from masked BaseEntity
type TouchRet = CrmCoreServiceModel['entities']['Contact']['entityActions']['Touch']['returnType'];
type _CheckTouch = Expect<AssertExtends<TouchRet, boolean>>;

// Overloaded collection function Lookup
type LookupOp = CrmCoreServiceModel['entities']['Contact']['collectionFunctions']['Lookup'];
type _CheckLookup = Expect<AssertExtends<LookupOp['returnType'], Contact[]>>;

// Unbound operations
type WhoAmIRet = CrmCoreServiceModel['unboundFunctions']['WhoAmI']['returnType'];
type _CheckWhoAmI = Expect<AssertExtends<WhoAmIRet, Contact>>;

void validContact;
void badContactDate;
void okAssign;
void okAssignFull;
void badAssign;

const idx = getSchemaIndex(schema.runtime);
void idx;
`;
      fs.writeFileSync(path.join(tmpDir, 'check.ts'), consumerCheck, 'utf8');

      const tsconfig = {
        compilerOptions: {
          target: 'ESNext',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          moduleDetection: 'force',
          strict: true,
          noUncheckedIndexedAccess: true,
          verbatimModuleSyntax: true,
          skipLibCheck: true,
          noEmit: true,
          baseUrl: '.',
          paths: {
            '@mkja/o-data/schema': [path.join(REPO_ROOT, 'src', 'schema.ts')],
          },
        },
        include: ['*.ts'],
      };
      const tsconfigPath = path.join(tmpDir, 'tsconfig.json');
      fs.writeFileSync(tsconfigPath, JSON.stringify(tsconfig, null, 2), 'utf8');

      const tscResult = await runTscNoEmit(tsconfigPath);
      expect(tscResult.output).toBe('');
      expect(tscResult.exitCode).toBe(0);

      // Verify runtime instantiation + SchemaIndex resolution using direct src/schema.ts import
      const runtimeCopyPath = path.join(tmpDir, 'runtime-check.ts');
      const schemaFileUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'schema.ts')).href;
      fs.writeFileSync(
        runtimeCopyPath,
        emitted.replace("'@mkja/o-data/schema'", JSON.stringify(schemaFileUrl)),
        'utf8',
      );
      const loaded = (await import(pathToFileURL(runtimeCopyPath).href)) as {
        schema: TypedSchema;
        crm_core_schema: TypedSchema;
      };
      expect(loaded.schema).toBe(loaded.crm_core_schema);
      const index = getSchemaIndex(loaded.schema.runtime);
      expect(index.getEntityType('Contact')?.keys).toEqual([
        { name: 'id', type: { kind: 'primitive', type: 'Edm.Guid' } },
      ]);
      expect(index.resolveNavigationTargetEntitySet('contacts', 'primaryAccount')).toBe('accounts');
      expect(index.resolveNavigationTargetEntitySet('vip_contacts', 'primaryAccount')).toBe('accounts');
      expect(index.resolveNavigationTargetEntitySet('current_user', 'primaryAccount')).toBe('accounts');
      expect(index.resolveBoundAction('Contact', 'Touch', false)?.name).toBe('Touch');
      expect(index.resolveBoundAction('Contact', 'Assign', false)?.name).toBe('Assign');
      expect(index.resolveBoundAction('Contact', 'Assign', true)?.name).toBe('Assign');
      expect(index.resolveBoundFunction('Contact', 'Lookup', true, ['query'])).toBeDefined();
      expect(
        index.resolveBoundFunction('Contact', 'Lookup', true, ['query', 'limit']),
      ).toBeDefined();
      expect(index.resolveUnboundAction('ResetSystem')?.name).toBe('ResetSystem');
      expect(index.resolveUnboundFunction('WhoAmI')?.name).toBe('WhoAmI');
      expect(index.getEnum('TicketPriority')?.members).toEqual({
        High: 2,
        Low: 0,
        Normal: 1,
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('compiles Schema without Alias + empty only* arrays and passes tsc --noEmit', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odata-m6-noalias-'));
    try {
      const noAliasXml = `<?xml version="1.0" encoding="utf-8"?>
<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx">
  <edmx:DataServices>
    <Schema Namespace="Simple.Store" xmlns="http://docs.oasis-open.org/odata/ns/edm">
      <EntityType Name="Item">
        <Key><PropertyRef Name="id" /></Key>
        <Property Name="id" Type="Edm.Int32" Nullable="false" />
        <Property Name="_raw" Type="Edm.String" />
      </EntityType>
      <Action Name="Ping" IsBound="true">
        <Parameter Name="entity" Type="Simple.Store.Item" Nullable="false" />
      </Action>
      <Function Name="Status">
        <ReturnType Type="Edm.String" Nullable="false" />
      </Function>
      <EntityContainer Name="C">
        <EntitySet Name="items" EntityType="Simple.Store.Item" />
        <FunctionImport Name="Status" Function="Simple.Store.Status" />
      </EntityContainer>
    </Schema>
  </edmx:DataServices>
</edmx:Edmx>`;

      const emitted = compileCsdl(noAliasXml, {
        wantedEntities: 'ALL',
        wantedUnboundFunctions: 'ALL',
        selectionMode: 'only',
        onlyEntities: ['items'],
        onlyBoundActions: [],
        onlyUnboundFunctions: [],
      });

      expect(emitted).not.toContain('alias:');
      expect(emitted).toContain('_raw');
      expect(emitted).not.toContain('Ping');
      expect(emitted).not.toContain('Status');

      fs.writeFileSync(path.join(tmpDir, 'generated-o-data-schema.ts'), emitted, 'utf8');
      fs.writeFileSync(path.join(tmpDir, 'package.json'), '{"type":"module"}\n', 'utf8');
      const tsconfigPath = path.join(tmpDir, 'tsconfig.json');
      fs.writeFileSync(
        tsconfigPath,
        JSON.stringify(
          {
            compilerOptions: {
              target: 'ESNext',
              module: 'NodeNext',
              moduleResolution: 'NodeNext',
              moduleDetection: 'force',
              strict: true,
              noUncheckedIndexedAccess: true,
              verbatimModuleSyntax: true,
              skipLibCheck: true,
              noEmit: true,
              baseUrl: '.',
              paths: {
                '@mkja/o-data/schema': [path.join(REPO_ROOT, 'src', 'schema.ts')],
              },
            },
            include: ['*.ts'],
          },
          null,
          2,
        ),
        'utf8',
      );

      const tscResult = await runTscNoEmit(tsconfigPath);
      expect(tscResult.output).toBe('');
      expect(tscResult.exitCode).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('generateSchema and CLI generate <outputPath>/generated-o-data-schema.ts from config file', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'odata-m6-cli-'));
    try {
      const xmlPath = path.join(tmpDir, 'metadata.xml');
      const outDir = path.join(tmpDir, 'out');
      const configPath = path.join(tmpDir, 'odata-parser.config.ts');
      const parserModuleUrl = pathToFileURL(path.join(REPO_ROOT, 'src', 'parser.ts')).href;

      fs.writeFileSync(xmlPath, DYNAMICS_STYLE_MULTI_SCHEMA_XML, 'utf8');
      fs.writeFileSync(
        configPath,
        `import { defineConfig } from ${JSON.stringify(parserModuleUrl)};
export default defineConfig({
  inputPath: './metadata.xml',
  outputPath: './out',
  wantedEntities: ['contacts'],
});
`,
        'utf8',
      );

      const writtenPath = await generateSchema(configPath);
      expect(writtenPath).toBe(path.join(outDir, 'generated-o-data-schema.ts'));
      expect(fs.existsSync(writtenPath)).toBe(true);
      const firstContent = fs.readFileSync(writtenPath, 'utf8');
      expect(firstContent).toContain('export const crm_core_schema');

      // Remove output and test CLI with --config flag
      fs.rmSync(outDir, { recursive: true, force: true });
      const cliPath = path.join(REPO_ROOT, 'src', 'cli.ts');
      const proc = Bun.spawn(['bun', cliPath, '--config', configPath], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const exitCode = await proc.exited;
      expect(exitCode).toBe(0);
      expect(fs.existsSync(writtenPath)).toBe(true);
      expect(fs.readFileSync(writtenPath, 'utf8')).toBe(firstContent);

      // Positional config path + --help check
      fs.rmSync(outDir, { recursive: true, force: true });
      const posProc = Bun.spawn(['bun', cliPath, configPath], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(await posProc.exited).toBe(0);
      expect(fs.existsSync(writtenPath)).toBe(true);

      const helpProc = Bun.spawn(['bun', cliPath, '--help'], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(await helpProc.exited).toBe(0);

      // Missing config exits non-zero cleanly
      const failProc = Bun.spawn(['bun', cliPath, path.join(tmpDir, 'does-not-exist.ts')], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      });
      expect(await failProc.exited).toBe(1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
