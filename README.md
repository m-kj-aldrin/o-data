# `@mkja/o-data`

A TypeScript-first **OData 4.0 / 4.01** client and 4-pass **CSDL XML schema compiler** designed for large enterprise services (such as Microsoft Dynamics 365 / Dataverse) as well as small handwritten schemas.

## Highlights

- **Instant IDE hover & autocomplete** — The CSDL compiler emits pre-resolved TypeScript `interface`s (`createSchema<ServiceModel>(...)`) instead of evaluating deep recursive conditional types on every keystroke.
- **Schema-driven serialization (`EdmCodec`)** — URL literals, key segments (single and composite), filter expressions, and JSON payloads are formatted strictly from schema metadata—never guessed from runtime strings or `Date` regexes.
- **Strict discriminated-union responses (`ODataResult<T>`)** — Check `res.ok` to narrow cleanly between `res.data` + `res.meta` (with `@odata.*` annotations stripped into `res.meta.raw`) and `res.error` (safe against non-JSON HTTP errors and empty `204`/`201` responses).
- **Method-per-operator typed `$filter` DSL** — `eq`, `ne`, `gt`, `ge`, `lt`, `le`, `in`, `contains`, `startswith`, `endswith`, `and`, `or`, `not`, `nav`, `any`, and `all` with nested lambda variable allocation.
- **Spec-accurate navigation & `$ref` mutations** — `@odata.bind` (bare keys, `[entitySet, key]` tuples for abstract targets, `BatchRef`), deep inserts, collection updates, and explicit `.ref.add()` / `.ref.remove()` / `.ref.set()` / `.ref.delete()`.
- **Unified resource tree shared with typed callback `$batch`** — `client.batch((b) => ...)` supports named maps, `as const` tuples, dynamic arrays, `b.ref(op)`, and `b.changeset(() => ...)` over the exact same builder API.
- **First-class server dialects** — Built-in presets `'odata-4.01'` (default), `'odata-4.0'`, and `'dynamics'`, plus custom overrides.
- **Web Fetch runtime** — Uses standard `Request`, `Response`, and `Headers` (works in Bun, Node 18+, Deno, and browsers).

---

## Installation

```bash
# Bun
bun add @mkja/o-data

# npm
npm install @mkja/o-data

# pnpm
pnpm add @mkja/o-data

# yarn
yarn add @mkja/o-data
```

Package entry points:

- `@mkja/o-data` — `OdataClient`, dialect utilities, response/batch/filter/query/codec types & helpers
- `@mkja/o-data/schema` — `defineSchema`, `createSchema`, `getSchemaIndex`, schema IR & `Edm*` types
- `@mkja/o-data/parser` — `defineConfig`, `compileCsdl`, `generateSchema`, and the 4 compiler passes (`parseCsdl`, `filterCsdlModel`, `finalizeCsdlModel`, `emitSchemaModule`)

---

## 1. Authoring or Generating a Schema

### Option A: Handwritten schema with `defineSchema`

For small or custom services, define a typed schema directly in TypeScript using `defineSchema`:

```ts
// schema.ts
import { defineSchema } from "@mkja/o-data/schema";

export const crmSchema = defineSchema({
  namespace: "My.Service",
  alias: "svc",
  enums: {
    IncidentStatus: {
      isFlags: false,
      members: { Active: 0, Resolved: 1, Cancelled: 2 },
    },
  },
  entityTypes: {
    Contact: {
      keys: ["id"],
      properties: {
        id: { kind: "primitive", type: "Edm.Guid" },
        fullName: { kind: "primitive", type: "Edm.String" },
        email: { kind: "primitive", type: "Edm.String", nullable: true },
      },
    },
    Incident: {
      keys: ["id"],
      properties: {
        id: { kind: "primitive", type: "Edm.Guid" },
        title: { kind: "primitive", type: "Edm.String" },
        priority: { kind: "primitive", type: "Edm.Int32" },
        status: { kind: "enum", target: "IncidentStatus" },
        dueDate: { kind: "primitive", type: "Edm.Date", nullable: true },
        createdAt: { kind: "primitive", type: "Edm.DateTimeOffset" },
      },
      navigations: {
        primaryContact: { target: "Contact", collection: false, nullable: true },
      },
      entityActions: {
        Resolve: {
          parameters: { note: { kind: "primitive", type: "Edm.String", nullable: true } },
          returnType: { kind: "primitive", type: "Edm.Boolean" },
        },
      },
    },
  },
  entitySets: {
    contacts: { entityType: "Contact" },
    incidents: {
      entityType: "Incident",
      navigationBindings: { primaryContact: "contacts" },
    },
  },
});
```

### Option B: Compiled CSDL schema with `createSchema`

For large services (like Dynamics 365 / Dataverse), run the `o-data` CLI to emit a pre-resolved TypeScript module powered by `createSchema<ServiceModel>(runtime)`. See [CSDL Compiler & CLI](#9-csdl-compiler--cli) below.

---

## 2. Creating an `OdataClient` & Dialect Presets

```ts
import { OdataClient } from "@mkja/o-data";
import { crmSchema } from "./schema.js";

const client = new OdataClient(crmSchema, {
  baseUrl: "https://example.crm.dynamics.com/api/data/v9.0/",
  dialect: "dynamics", // 'odata-4.01' (default) | 'odata-4.0' | 'dynamics' | custom config
  headers: {
    Authorization: `Bearer ${token}`,
  },
  transport: fetch, // optional; defaults to globalThis.fetch
});
```

Built-in dialect presets:

| Preset | `OData-Version` / `MaxVersion` | `$batch` Part Paths | `null` on Single Nav `update()` |
| --- | --- | --- | --- |
| `'odata-4.01'` *(default)* | `4.01` / `4.01` | `'service-relative'` (`contacts(...)`) | `'patch-null'` (`@odata.bind: null`) |
| `'odata-4.0'` | `4.0` / `4.0` | `'service-relative'` (`contacts(...)`) | `'delete-ref'` (`DELETE .../nav/$ref`) |
| `'dynamics'` | `4.0` / `4.0` | `'host-relative'` (`/api/data/v9.0/contacts(...)`) | `'patch-null'` (`@odata.bind: null`) |

You can override any preset field:

```ts
const client = new OdataClient(crmSchema, {
  baseUrl: "https://example.com/odata/",
  dialect: {
    preset: "odata-4.0",
    nullNavMode: "patch-null",
    defaultHeaders: { "X-Custom": "1" },
  },
});
```

### Date & Primitive Types

- **Outputs** (`res.data`): `EdmDate`, `EdmDateTimeOffset`, `EdmTimeOfDay`, `EdmDuration`, `EdmGuid`, and `EdmBinary` are string type aliases—never mutated into `Date` instances at runtime.
- **Inputs** (filters, payloads, operation params): `Edm.DateTimeOffset` accepts `Date | string` (`Date` values are serialized via `.toISOString()`), while `Edm.Date` strictly accepts `YYYY-MM-DD` strings.

---

## 3. Response Shape (`ODataResult<T>` & `CollectionResult<T>`)

Every client and batch inner operation returns a discriminated union keyed on `res.ok`:

```ts
const res = await client.entitysets("incidents").query({
  select: ["id", "title", "status"],
  count: true,
});

if (res.ok) {
  // res.data is narrowed to { readonly id: string; readonly title: string; readonly status: "Active" | "Resolved" | "Cancelled" }[]
  console.log(res.data);

  // @odata.* and @* annotations live in res.meta (stripped from domain items)
  console.log(res.meta.count, res.meta.context, res.meta.etag, res.meta.id, res.meta.raw);
} else {
  // Safe even on non-JSON 502 HTML or plain-text 401 responses
  console.error(res.status, res.error.code, res.error.message, res.error.raw);
}
```

---

## 4. Querying Data (`$select`, `$expand`, `$orderby`, `$filter`, Pagination)

### Collection queries

```ts
const res = await client.entitysets("incidents").query(
  {
    select: ["title", "priority", "status"],
    expand: {
      primaryContact: {
        select: ["fullName", "email"],
        // Nested options also support nested expand, filter, orderby, top, skip, count, search
      },
    },
    orderby: [
      ["priority", "desc"],
      ["title", "asc"],
    ],
    top: 25,
    skip: 0,
    count: true,
    search: "printer",
  },
  {
    prefer: {
      maxpagesize: 50,
      include_annotations: "*",
    },
    headers: { "X-Request-Id": "req-42" },
    signal: controller.signal,
  },
);
```

Single-column `orderby` also accepts a single tuple: `orderby: ["title", "asc"]`.

### Typed `$filter` DSL

The `filter` callback receives a strongly typed `FilterBuilder` for the current entity type (including inside `nav()`, `any()`, and `all()`):

```ts
const res = await client.entitysets("incidents").query({
  filter: (f) =>
    f.and(
      f.eq("status", "Active"),
      f.ge("priority", 2),
      f.in("status", ["Active", "Resolved"]),
      f.contains("title", "Support"),
      f.not(f.eq("dueDate", null)),
      f.nav("primaryContact", (c) => c.startswith("email", "ada@")),
    ),
});
```

Supported filter methods:

- `eq`, `ne` — scalar and enum properties (`null` permitted only when property is nullable)
- `gt`, `ge`, `lt`, `le` — numeric, `Edm.Date`, `Edm.DateTimeOffset`, `Edm.TimeOfDay`, `Edm.Duration`, and `Edm.String`
- `in` — scalar and enum properties (`readonly ValueType[]`)
- `contains`, `startswith`, `endswith` — `Edm.String` properties only
- `and`, `or` — variadic (`f.and(a, b)`) or array (`f.and(clauses)`)
- `not` — logical negation
- `nav(singleNav, cb)` — single-valued navigation property traversal
- `any(collectionNav, cb)`, `all(collectionNav, cb)` — collection lambda quantifiers with automatic nested range variables (`p0`, `p1`, ...)

### Single-entity queries, composite keys, singletons & navigation

```ts
// Single entity by GUID/string/number key
const single = await client
  .entitysets("incidents")
  .key("11111111-1111-1111-1111-111111111111")
  .query({ select: ["title", "status"] });

// Composite keys use an object keyed by key property names
// const line = await client.entitysets("orderLines").key({ orderId: "...", lineNo: 1 }).query();

// Chained navigation (preserves target entity type & EntitySet bindings)
const contact = await client
  .entitysets("incidents")
  .key("11111111-1111-1111-1111-111111111111")
  .navigate("primaryContact")
  .query({ select: ["fullName", "email"] });

// Singletons (when defined in the schema)
// const me = await client.singletons("me").query({ select: ["fullName"] });
```

### Pagination (`res.next()` & `.paginate()`)

```ts
// Manual page stepping
let page = await client.entitysets("incidents").query({ select: ["title"] }, { prefer: { maxpagesize: 50 } });
while (page.ok) {
  processItems(page.data);
  if (!page.next) break;
  page = await page.next();
}

// AsyncIterable helper
for await (const nextPage of client.entitysets("incidents").paginate({ select: ["title"] }, { prefer: { maxpagesize: 50 } })) {
  if (!nextPage.ok) {
    console.error(nextPage.error.message);
    break;
  }
  processItems(nextPage.data);
}
```

---

## 5. Creating, Updating & Deleting Entities

### `create` & `update`

Navigation properties in `create()` and `update()` accept:

- A bare key (`"guid"` or `123`) when the target entity set is uniquely known from `navigationBindings` or the schema
- An explicit `[entitySet, key]` tuple (required when targeting an abstract base type such as `crmbaseentity`, or when multiple entity sets share the target type without a binding)
- `{ "@odata.id": "..." }`
- A `b.ref(op)` token inside `client.batch(...)`
- A deep-insert entity object (on `create()`, and inside collection navigation arrays on `update()`)
- `null` on single-valued navigation `update()` (controlled by `dialect.nullNavMode`)

```ts
// Basic create (returns data: undefined unless select / return_representation is requested; captures OData-EntityId in meta.id)
const created = await client.entitysets("incidents").create({
  title: "Onboard Ada",
  priority: 1,
  status: "Active",
  primaryContact: "22222222-2222-2222-2222-222222222222",
});

// Create with projection + Prefer: return=representation (res.data narrows to selected keys!)
const createdProjected = await client.entitysets("incidents").create(
  {
    title: "Deep insert incident",
    priority: 2,
    status: "Active",
    primaryContact: {
      fullName: "Ada Lovelace",
      email: "ada@example.com",
    },
  },
  {
    select: ["id", "title"],
    prefer: { return_representation: true },
  },
);

// Update entity & clear a single navigation
await client
  .entitysets("incidents")
  .key("11111111-1111-1111-1111-111111111111")
  .update(
    {
      title: "Updated title",
      primaryContact: null,
    },
    { headers: { "If-Match": "*" } },
  );
```

### `delete`

```ts
await client
  .entitysets("incidents")
  .key("11111111-1111-1111-1111-111111111111")
  .delete({ headers: { "If-Match": 'W/"1"' } });
```

---

## 6. Explicit `$ref` Navigation Mutations

Use `.ref` on navigated collection or single resources for standard OData `$ref` link operations:

```ts
const emailRef = client.entitysets("emails").key(emailId);

// Single-valued navigation $ref
await emailRef.navigate("regardingobjectid_incident").ref.set(incidentId);
await emailRef.navigate("regardingobjectid_incident").ref.set(["incidents", incidentId]);
await emailRef.navigate("regardingobjectid_incident").ref.delete();

// Collection-valued navigation $ref
await client.entitysets("contacts").key(contactId).navigate("contact_incidents").ref.add(incidentId);
await client.entitysets("contacts").key(contactId).navigate("contact_incidents").ref.remove(incidentId);
```

---

## 7. Actions & Functions

Actions and functions work across all four OData scopes—**unbound**, **collection-bound**, **entity-bound**, and **inherited from `baseType`**—with automatic unwrapping of primitive/collection `{ value }` envelopes and zero-parameter shorthand:

```ts
// Unbound zero-parameter function (no { parameters: {} } wrapper needed)
const whoami = await client.function("WhoAmI");
if (whoami.ok) {
  console.log(whoami.data.UserId);
}

// Unbound action with complex & scalar parameters
await client.action("CloseIncident", {
  IncidentResolution: {
    incidentid: incidentId,
    subject: "Resolved",
    timespent: 15,
  },
  Status: 5,
});

// Entity-bound action (also works after .navigate(...))
const sent = await client.entitysets("emails").key(emailId).action("SendEmail", {
  IssueSend: true,
  TrackingToken: "CRM-001",
});

// Entity-bound action with an abstract entity parameter using [entitySet, id] tuple
await client.entitysets("queues").key(queueId).action("AddToQueue", {
  Target: ["incidents", incidentId],
});

// Collection-bound action
await client.entitysets("incidents").action("BulkResolve", {
  ResolutionSummary: "Batch resolved",
});

// Entity-bound zero-parameter function with optional CallOptions
await client.entitysets("incidents").key(incidentId).function("CalculateTotalTime", {
  headers: { "X-Trace": "1" },
});
```

---

## 8. Typed Callback `$batch`

`client.batch((b) => ...)` exposes the same resource builders (`b.entitysets`, `b.singletons`, `b.action`, `b.function`) alongside `b.ref(op)` and `b.changeset(() => ...)`. Contiguous write operations automatically group into atomic changesets while reads stay outside changesets.

Return a **named map**, an **`as const` tuple**, or a **dynamic array**—`res.data` preserves the exact shape with each entry typed as its `ODataResult<...>`:

```ts
const batchRes = await client.batch((b) => {
  const contact = b.entitysets("contacts").create({
    fullName: "Ada Lovelace",
    email: "ada@example.com",
  });

  return {
    existing: b.entitysets("incidents").query({ select: ["title"], top: 5 }),
    contact,
    incident: b.entitysets("incidents").create({
      title: "Onboard Ada",
      priority: 1,
      status: "Active",
      primaryContact: b.ref(contact), // branded BatchRef<'Contact'>, resolves to exact $Content-ID
    }),
  };
});

if (batchRes.ok) {
  const { existing, contact, incident } = batchRes.data;
  if (existing.ok) console.log(existing.data);
  if (contact.ok) console.log("Created:", contact.meta.id);
  if (incident.ok) console.log("Incident status:", incident.status);
}
```

Use `b.changeset(() => ...)` to split consecutive writes into separate atomic changesets, or `client.buildBatchRequest((b) => ...)` to inspect or sign the multipart `Request` before sending.

---

## 9. CSDL Compiler & CLI

The 4-pass CSDL compiler (`@mkja/o-data/parser`) parses all `<Schema>` elements, filters and masks entities/operations, closes inheritance chains (`baseType` inlining) with mark-and-sweep dead-type GC and referential-integrity validation, and emits deterministic pre-resolved TypeScript interfaces.

### 1. Create `odata-parser.config.ts` (or `.js`)

```ts
import { defineConfig } from "@mkja/o-data/parser";

export default defineConfig({
  inputPath: "./metadata.xml",
  outputPath: "./src/schema",
  wantedEntities: ["contacts", "incidents", "emails", "queues"],
  wantedUnboundActions: ["CloseIncident"],
  wantedUnboundFunctions: ["WhoAmI"],
  excludeFilters: {
    enums: [/^Internal/i],
    properties: [/^adx_/i, /^msdyn_/i, /^_.*_value$/],
    navigations: [/^msdyn_/i],
    actions: [/^adx_/i, /^msdyn_/i],
    functions: ["RetrieveMetadataChanges"],
  },
  // selectionMode: "only", // use strict allowlists (onlyEntities, onlyBoundActions, ...)
  mask: {
    boundActionsByEntity: {
      crmbaseentity: "ALL",
    },
    onlyBoundActionsByEntity: {
      emails: ["SendEmail"],
    },
    onlyBoundFunctionsByEntity: {
      incidents: ["CalculateTotalTime"],
    },
  },
});
```

### 2. Run the CLI

```bash
bun x o-data path/to/odata-parser.config.ts
# or
npx o-data --config path/to/odata-parser.config.js
```

Running without arguments searches the current working directory for `odata-parser.config.{js,mjs,cjs,ts}` and writes `generated-o-data-schema.ts` into `outputPath`.

### Programmatic compiler API

```ts
import { compileCsdl, defineConfig, generateSchema } from "@mkja/o-data/parser";

const tsModuleSource = compileCsdl(
  csdlXmlString,
  defineConfig({
    inputPath: "memory.xml",
    outputPath: ".",
    wantedEntities: "ALL",
  }),
);
```

---

## Development

```bash
bun run typecheck   # tsc --noEmit across src/ and tests/
bun run test        # bun test
bun run build       # tsc -p tsconfig.build.json -> dist/
bun run check       # typecheck + test + build
```
