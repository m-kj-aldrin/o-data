# `@mkja/o-data` — Clean-Slate Rewrite Architecture & Milestone Plan

> **Status:** Complete (`0.2.0`) — all milestones and release verification passed
> **Target Version:** `0.2.0` (clean-slate rewrite; **zero backward compatibility with `0.1.x` required**)
> **Tooling & Runtime:** Bun for development & tests (`bun test`, `bun run check`); Web Fetch-standard runtime (`Request`, `Response`, `Headers`) compatible with Node, Bun, and modern browsers.

This document is the authoritative cross-session blueprint for the clean-slate rewrite of `@mkja/o-data`. When starting a new session, read this document and check the [Milestone Status](#milestone-status) table and [Session Handoff Log](#session-handoff-log) before modifying any code.

---

## Milestone Status

| Milestone | Title | Status |
| --- | --- | --- |
| **M0** | Project Foundation, Tooling & Test Harness | Done |
| **M1** | Schema IR, Runtime Index & Type Model (`src/schema/`) | Done |
| **M2** | `EdmCodec`, Key/Path Formatting & Filter AST (`src/core/`) | Done |
| **M3** | Query Serialization, CRUD, `$ref` & Unified Operation Execution (`src/core/`) | Done |
| **M4** | Actions, Functions & Unified Resource Tree (`src/core/`) | Done |
| **M5** | Typed `$batch` Engine (`src/core/batch.ts`) | Done |
| **M6** | 4-Pass CSDL Compiler & CLI (`src/parser/`, `src/cli.ts`) | Done |
| **M7** | Public Exports, Demo Playground, Docs & Release Verification | Done |

---

## Core Intent & Non-Negotiable Principles

1. **TypeScript-first OData 4.0 / 4.01 client + selective CSDL compiler** designed for large enterprise services (e.g., Microsoft Dynamics 365 / Dataverse).
2. **Instant IDE hover & autocomplete** — generated schemas emit pre-resolved TS interfaces so the TypeScript language server never grinds through deep recursive conditional types (`FlattenEntityType`, `EntitySetToQueryableEntity`, `Simplify`) on every keystroke.
3. **Single operation pipeline shared by client & `$batch`** — one resource builder and `Operation<TData>` descriptor layer executed by either an immediate transport executor or a `$batch` collector. Zero duplicated builder classes or feature drift.
4. **Schema-driven serialization (`EdmCodec`)** — never guess OData types from JS runtime values (no heuristic regexes for dates, no `startsWith('$')` on arbitrary strings, no quoting GUIDs as strings).
5. **Compiler output guaranteed to type-check under `tsc --noEmit`** — multi-pass CSDL compiler with inheritance closure, cascade pruning, mark-and-sweep dead-type GC, and a referential-integrity check before emitting code.

---

## Locked Architectural Decisions (1–7)

All 7 architectural decisions below are final for the rewrite. Do not re-open them unless an explicit bug or blocker arises during implementation.

### Decision 1 — Response Shape & Auto-Unwrap

Drop `{ result }` and drop intersecting domain data with `ODataMetadata` (`[key: string]: any`). Return a strict discriminated union where `@`-annotations are extracted into `meta` and `data` contains strictly typed domain shapes:

```ts
export type ODataMeta = {
  context?: string;
  count?: number;
  nextLink?: string;
  etag?: string;
  id?: string;                 // @odata.id or OData-EntityId header (e.g. on 204 create)
  raw: Record<string, unknown>; // all @odata.* and @OData.Community.Display.V1.FormattedValue keys
};

export type ODataSuccess<TData> = {
  readonly ok: true;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly data: TData;
  readonly meta: ODataMeta;
};

export type ODataFailure = {
  readonly ok: false;
  readonly status: number;
  readonly statusText: string;
  readonly headers: Headers;
  readonly error: {
    code?: string;
    message: string;
    target?: string;
    details?: unknown[];
    innererror?: unknown;
    raw: unknown; // parsed JSON or raw text on HTML/plain-text 4xx/5xx
  };
};

export type ODataResult<TData> = ODataSuccess<TData> | ODataFailure;

export type CollectionResult<TItem> =
  | (ODataSuccess<TItem[]> & {
      readonly next?: (options?: QueryOperationOptions) => Promise<CollectionResult<TItem>>;
    })
  | ODataFailure;
```

Rules for `parseODataResponse`:
* **Check `response.ok` first** on every operation (`query`, `create`, `update`, `delete`, `action`, `function`, `ref`, `next`, `$batch` inner parts).
* **Error parsing:** Parse JSON safely; extract standard OData `{ error: { code, message, target, details, innererror } }` without double-wrapping `{ error: { error } }`. On non-JSON 4xx/5xx responses (e.g., 502 HTML or 401 text), populate `error.message` from text/statusText and store raw text in `error.raw` without throwing `SyntaxError`.
* **Empty success bodies (`204`, `304`, empty `201`):** Return `data: undefined` cleanly and capture `OData-EntityId` (or `Location`) header into `meta.id`.
* **Collections:** `res.data` is `TItem[]` directly (unwrapped from `{ value: [...] }`). `@odata.count` lives in `res.meta.count`; `@odata.nextLink` lives in `res.meta.nextLink`. `res.next` is optional on the `ok: true` branch and attached at runtime whenever `@odata.nextLink` is present (server-driven or `prefer.maxpagesize`). Also expose `.paginate(query, options?)` returning an `AsyncIterable<CollectionResult<TItem>>` (or item stream).
* **Single / Singleton:** `res.data` is pure domain properties + expanded navigations (`@odata.*` and `@*` annotations stripped into `res.meta.raw`).
* **Create / Update:** If `select` is provided, `res.data` is narrowed to the selected properties (even when `prefer.return_representation: true` is also set). If `prefer.return_representation: true` without `select`, `res.data` is the full entity (or `undefined` if server still responds `204`). Otherwise `res.data` is `undefined`.
* **Delete / Void Action:** `res.data` is `undefined`.
* **Actions / Functions returning primitives, enums, or collections:** Automatically unwrap OData's `{ "@odata.context": "...", "value": ... }` JSON envelope so `res.data` is actually `boolean`, `number`, `string[]`, etc. Entity/complex returns are unwrapped of `@`-annotations and returned directly in `res.data`.

---

### Decision 2 — Date & Primitive Representation

* **Outputs:** `Edm.Date`, `Edm.DateTimeOffset`, `Edm.TimeOfDay`, `Edm.Duration`, `Edm.Guid`, and `Edm.Binary` are typed as readable string aliases (`type EdmDate = string`, `type EdmDateTimeOffset = string`, `type EdmTimeOfDay = string`, `type EdmDuration = string`, `type EdmGuid = string`, `type EdmBinary = string`). No automatic `Date` revival and **no `reviveDates` flag**.
* **Inputs** (filters, create/update payloads, operation parameters):
  * `Edm.DateTimeOffset` accepts `Date | string` (converting `Date` via `.toISOString()`).
  * `Edm.Date` accepts `string` (`YYYY-MM-DD` — never converted via `.toISOString()`).
  * Numeric types (`Byte`, `SByte`, `Int16`, `Int32`, `Int64`, `Single`, `Double`, `Decimal`) map to `number`. (Keep JSON numbers honestly as `number` unless explicitly revisited later.)

---

### Decision 3 — Callback-First `$batch` API

Replace the imperative untyped batch builder with a single callback API supporting named records, `as const` tuples, and dynamic arrays—all returning strongly typed parsed results:

```ts
// Named map (recommended for readability — no index math)
const res = await client.batch((b) => {
  const contact = b.entitysets('contacts').create({ name: 'Ada' });
  return {
    list: b.entitysets('incidents').query({ select: ['title'], top: 5 }),
    contact,
    incident: b.entitysets('incidents').create({
      title: 'Onboard Ada',
      incident_contact: b.ref(contact), // branded BatchRef<'Contact'>, type-checked!
    }),
  };
});
// res.ok === true -> res.data.list, res.data.contact, res.data.incident are each typed ODataResult<...>

// Tuple & dynamic array work identically:
// client.batch((b) => [op1, op2] as const)
// client.batch((b) => items.map((x) => b.entitysets('incidents').create(x)))
```

Additional requirements:
* **`b.ref(op)`** accepts a queued `BatchOperation<TEntity>` (e.g., an entity `create` or entity-returning `action`) and returns a branded `BatchRef<TEntity>` token bound internally to that operation—never raw `'$1'` string heuristics. During serialization, each `BatchRef` resolves to the exact `$<Content-ID>` emitted in its changeset.
* **`b.changeset(() => ...)`** allows callers to group multiple explicit atomic changesets; otherwise contiguous write operations auto-group into changesets while read operations stay outside changesets.
* **`client.buildBatchRequest(b => ...)`** returns the `Request` without sending it.
* **Recursive multipart response parser:**
  * Supports both quoted (`boundary="batchresponse_..."`) and unquoted (`boundary=batchresponse_...`) boundaries (case-insensitive header/parameter parsing per RFC 2046).
  * Recursively descends into `multipart/mixed` changeset sub-responses and matches parts back to queued operations in order, feeding each inner HTTP part through that operation's own `parseResponse()`.
  * On outer `!response.ok` (`$batch` itself failed), returns `ODataFailure` with parsed outer error details instead of empty `results: []`.

---

### Decision 4 — Dual-Mode Schema (`ServiceModel` + `RuntimeSchema`)

Parameterize `OdataClient<TModel>` on a clean, pre-flattened `ServiceModel` type contract paired with a compact `RuntimeSchema` object, exposed via two entry points:

1. **Generated schemas — `createSchema<ServiceModel>(runtimeMeta)`:**
   * The CSDL compiler emits plain, already-flattened TypeScript `interface`s (entities, complex types, enums, entity sets, singletons, operations) plus a minimal runtime metadata object.
   * Zero recursive conditional type evaluation on generated schemas (`FlattenEntityType` / `EntitySetToQueryableEntity` / `Simplify` eliminated from the hot path).
2. **Handwritten schemas — `defineSchema({ ... })`:**
   * Ergonomic literal builder for small schemas that derives the exact same `ServiceModel` shape, fixing inheritance property override using `Omit<Base, keyof Child> & Child` instead of intersecting `Base & Child`.

Runtime metadata captures everything needed for accurate routing and serialization:
* `namespace` and optional `alias` (no longer forced required when absent in CSDL).
* `entityTypes`:
  * `keys`: ordered list of `{ name: string; type: TypeRef }` (supports single and composite keys).
  * `baseType?`: parent entity type name.
  * `properties`: flattened map of scalar/complex/enum `TypeRef`s (`type`, `nullable?`, `collection?`, `target?`).
  * `navigations`: flattened map of `{ target: string; collection: boolean; nullable?: boolean }`.
* `complexTypes`: optional `baseType`, `properties`, and `navigations`.
* `enums`: `{ isFlags: boolean; members: Record<string, number> }`.
* `entitySets`: `{ entityType: string; navigationBindings?: Record<string, string> }` (populated from CSDL `NavigationPropertyBinding`).
* `singletons`: `Record<string, { entityType: string }>`.
* `operations`:
  * **Bound actions/functions keyed by `(bindingType, collection, name)`** (or nested under `entityTypes[type].boundActions` / `boundFunctions`) so OData **overloading across entity types is natively supported**.
  * **Inherited bound operations** resolved along `baseType` chains by `SchemaIndex`.
  * **Unbound operations + imports** (`actionImports`, `functionImports`), preserving parameter `nullable` and `returnType`.

`SchemaIndex` (per-schema `WeakMap` cache):
* Resolves flattened entity/complex definitions with cycle detection.
* Resolves navigation target entity sets via `NavigationPropertyBinding` first, falling back to `EntityType -> EntitySet` lookup, and cleanly handling abstract base targets (like `crmbaseentity`) that have no single concrete EntitySet.

---

### Decision 5 — Spec-Accurate Navigation Mutations (`$ref` + `@odata.bind` + Deep Insert)

* **Drop** the non-standard `{ add, remove, replace }` PATCH body from `0.1.x`.
* **Explicit `$ref` operations** on navigation resources:
  * Collection nav:
    * `.navigate('contact_incidents').ref.add(id)` → `POST .../contact_incidents/$ref` with `{ "@odata.id": "<service>/incidents(id)" }`
    * `.navigate('contact_incidents').ref.remove(id)` → `DELETE .../contact_incidents(id)/$ref` (or `?@id=...` per OData `$ref` rules / dialect)
  * Single nav:
    * `.navigate('incident_contact').ref.set(id)` → `PUT .../incident_contact/$ref` with `{ "@odata.id": "<service>/contacts(id)" }`
    * `.navigate('incident_contact').ref.delete()` → `DELETE .../incident_contact/$ref`
* **`create()` and `update()` navigation values:**
  * Single navigation: `id` (string/number), explicit `[entitySet, id]` tuple (works even when navigation target is an abstract base type like `crmbaseentity`), `BatchRef<Target>`, deep insert object (`create`), or `null` (`update`, governed by `dialect.nullNavMode`).
  * Collection navigation on `create()`: array of IDs, array of `[entitySet, id]` tuples, array of `BatchRef<Target>`, or array of deep-insert objects.
  * Collection navigation on `update()`: array of deep-insert / pure-replace objects (e.g., Dynamics `email_activity_parties`), or array of IDs/tuples/`BatchRef`s if supported as collection `@odata.bind`.
* **Key formatting:** `.key(id)` accepts `string | number` (single key) or a typed key object `{ keyA, keyB }` (composite keys), formatted via `EdmCodec` (`Edm.String` quoted & `''`-escaped, `Edm.Guid` / numeric unquoted, URL-encoded).

---

### Decision 6 — Method-Per-Operator Typed Filter DSL & AST

Replace `h.clause(prop, op, value)` with strongly typed operator methods backed by an immutable `FilterNode` AST:

```ts
filter: (f) =>
  f.and(
    f.eq('status', 'Active'),
    f.contains('title', 'Support'),
    f.not(f.eq('description', null)),
    f.nav('incident_contact', (c) => c.eq('email', 'ada@example.com')),
    f.any('contact_incidents', (i) => i.gt('priority', 1)),
  )
```

* Operator constraints by property type:
  * `eq`, `ne`: any scalar/enum property; accepts `null` only when property is nullable.
  * `gt`, `ge`, `lt`, `le`: numeric, `Edm.Date`, `Edm.DateTimeOffset`, `Edm.TimeOfDay`, `Edm.Duration`, `Edm.String` (not booleans/complex/untyped).
  * `in`: any scalar/enum property; requires `readonly ValueType[]`.
  * `contains`, `startswith`, `endswith`: `Edm.String` properties only.
  * `and(...exprs)` / `or(...exprs)`: variadic (accepts 1+ expressions, also works cleanly with dynamic arrays; handles empty/single-item normalization cleanly).
  * `not(expr)`: wraps with `not (...)`.
  * `nav(singleNav, cb)`, `any(collectionNav, cb)`, `all(collectionNav, cb)`.
* **Immutable AST (`FilterNode`):**
  * Each `clause` stores `{ kind: 'clause', path, propType, op, value }` where `propType` (`TypeRef`) is resolved at builder time against the current target `EntityType` (never re-looked up at the root entity).
  * Lambda nodes track `{ kind: 'lambda', op: 'any' | 'all', path, predicate }` and serializer allocates fresh variables (`p0`, `p1`, ...) per nesting depth while properly qualifying nested `lambda.path` with the enclosing lambda variable.

---

### Decision 7 — First-Class Server Dialect Presets

Support clean configuration for OData 4.0 vs. 4.01 and Dynamics/Dataverse differences without hardcoding quirks globally:

```ts
export type DialectPreset = 'odata-4.01' | 'odata-4.0' | 'dynamics';

export type DialectConfig = {
  odataVersion: '4.0' | '4.01';
  odataMaxVersion?: '4.0' | '4.01';
  batchPathMode: 'service-relative' | 'host-relative';
  nullNavMode: 'patch-null' | 'delete-ref';
  defaultHeaders?: Record<string, string>;
};
```

* `'odata-4.01'` (default): `OData-Version: 4.01`, `OData-MaxVersion: 4.01`, `batchPathMode: 'service-relative'`, `nullNavMode: 'patch-null'`.
* `'odata-4.0'`: `OData-Version: 4.0`, `OData-MaxVersion: 4.0`, `batchPathMode: 'service-relative'`, `nullNavMode: 'delete-ref'`.
* `'dynamics'`: `OData-Version: 4.0`, `OData-MaxVersion: 4.0`, `batchPathMode: 'host-relative'` (Dynamics requires full host pathname in `$batch` request lines), `nullNavMode: 'patch-null'`.
* Custom partial `DialectConfig` overrides merged cleanly onto preset defaults.

---

## Target Module Layout & Package Exports

```text
src/
  index.ts                 # Public runtime entry (@mkja/o-data): OdataClient, dialects, public types
  schema.ts                # Public schema entry (@mkja/o-data/schema): defineSchema, createSchema, schema types
  parser.ts                # Public parser entry (@mkja/o-data/parser): defineConfig, generateSchema, compiler passes
  cli.ts                   # Thin CLI entrypoint (o-data bin)
  schema/
    types.ts               # Edm primitives, TypeRef, ServiceModel, RuntimeSchema IR
    builders.ts            # createSchema, defineSchema, handwritten model derivation
    index-cache.ts         # SchemaIndex (WeakMap cache, baseType closure, nav binding & op lookup)
  core/
    codec.ts               # EdmCodec (URL literals, key segments, JSON value formatting)
    filter.ts              # Typed FilterBuilder + immutable FilterNode AST + serializer
    query.ts               # QueryOptions, QueryObject, $select/$expand/$filter/$orderby/$top/$skip/$count/$search
    payload.ts             # Create/Update/@odata.bind/deep-insert/action/function param serialization
    response.ts            # parseODataResponse, ODataResult/ODataMeta/ODataError, annotation stripping
    operation.ts           # Operation<TData> descriptor + Executor interface + DirectExecutor
    resources.ts           # CollectionResource, EntityResource, SingletonResource, RefResource
    batch.ts               # BatchExecutor, BatchRef, changeset grouping, recursive multipart parser
    client.ts              # OdataClient + Dialect resolution + path normalization
  parser/
    config.ts              # ParserConfig, ExcludeFilters, MaskRules, defineConfig
    parse.ts               # Pass 1: CSDL XML -> raw CsdlModel (all schemas, keys, bindings, singletons, overloads)
    filter.ts              # Pass 2: Selection, excludeFilters, selectionMode ('additive'|'only'), mask rules
    finalize.ts            # Pass 3: Inheritance closure, cascade pruning, dead-type GC, invariant checks
    emit.ts                # Pass 4: Deterministic TS interface + createSchema<ServiceModel>(...) emitter
    index.ts               # Pipeline orchestration (generateSchema, compileCsdl)
tests/
  helpers/                 # Fetch-compliant mock transport, multipart helpers, type-test utilities
  schema/
  core/
  parser/
  types/
docs/
  rewrite-plan.md          # This document
```

Packaging rules (`package.json` & `tsconfig`):
* `package.json` `"exports"` with explicit `"types"` and `"default"` conditions for `"."`, `"./schema"`, and `"./parser"` (exposing both `defineConfig` and programmatic `generateSchema` / `compileCsdl`).
* All relative imports in `src/` (including `import type`!) use explicit `.js` extensions so emitted `.d.ts` files pass under `moduleResolution: "nodenext"` as well as `"bundler"`.
* Re-export all consumer-facing types (`ODataResult`, `CollectionResult`, `ODataMeta`, `ODataFailure`, `BatchRef`, `CollectionQueryObject`, `SingleQueryObject`, `CreateInput`, `UpdateInput`, `FilterBuilder`, `DialectConfig`, `ParserConfig`, etc.) from the top-level entries.
* Scripts in `package.json`: `"typecheck"`, `"test"`, `"build"`, `"check"`, `"prepublishOnly"`.

---

## v0.1 Pitfalls & Regression Checklist

Every issue below existed in `0.1.x` and **must** have explicit unit, compiler, or type-level regression tests during the rewrite:

### Runtime & Protocol Pitfalls
- [x] String properties starting with `$` (e.g. `{ title: "$100 refund" }`) must NEVER be mistaken for batch references and rewritten to `@odata.bind`.
- [x] `CollectionOperation.action` and `CollectionOperation.function` must be fully implemented (never `throw new Error('Not implemented')`).
- [x] `QueryOperationOptions` (`prefer`, `headers`, `signal`) must work consistently across collection, single, singleton, navigated, and batch queries; custom `Prefer` headers must merge rather than overwrite generated `Prefer` values.
- [x] `SingleOperation.navigate(...)` must preserve the target entityset / entity type generic `E` so chained `.action()` / `.function()` calls stay narrowed to the target entity.
- [x] `$batch` response parser must parse RFC 2046 quoted boundaries (`boundary="batchresponse_..."`), case-insensitive `Content-Type` parameters, and nested `multipart/mixed` changeset responses.
- [x] `$batch` `Content-ID` references must bind directly to the emitted changeset `Content-ID` (never drift from global `#nextId` when GETs or multiple changesets precede a write).
- [x] `$batch` outer HTTP errors (`!response.ok`) must parse and return structured error info rather than `{ ok: false, results: [] }`.
- [x] `buildFunctionRequest` (and unified param serializer) must transform navigation parameters, escape single quotes (`'` → `''`), skip `undefined` optional params, and format enums/GUIDs/dates via `EdmCodec`.
- [x] `serializeExpandOptions` must include `$skip` (previously dropped inside nested `$expand`).
- [x] Filter AST must handle enum, `Edm.Guid` (unquoted), `Edm.Date` (`YYYY-MM-DD`, never `.toISOString()`), and `YYYY-MM-DD`-prefixed `Edm.String` values accurately—including inside `nav()`, `any()`, and `all()`.
- [x] Nested `any()` / `all()` lambdas must allocate fresh lambda variables (`p0`, `p1`, ...) and prefix inner lambda paths with the enclosing variable.
- [x] Navigation bind/deep-insert on abstract/base target entity types (e.g. `crmbaseentity`) must work when an explicit `[entitySet, id]` tuple, `BatchRef`, or deep insert is passed.
- [x] Non-JSON HTTP errors (e.g., 502 HTML, 401 text) and empty `204` / `201` responses must never throw `JSON.parse` `SyntaxError` or double-wrap `{ error: { error } }`.
- [x] Primitive/collection action & function responses (`{ "@odata.context": "...", "value": ... }`) must unwrap `.value` cleanly.
- [x] Zero-parameter operations (`WhoAmI`) must not require `{ parameters: {} }`.
- [x] `delete()`, `action()`, and `function()` must accept options (`headers` for ETags/`If-Match`, `signal`).

### Type System Pitfalls
- [x] `Simplify<T>` eliminated (never corrupt `Date` or built-in prototypes); generated interfaces show crisp tooltips directly.
- [x] Output `Edm.Date` / `Edm.DateTimeOffset` typed honestly as `string` aliases (never `Date` when runtime returns raw JSON strings).
- [x] Entity-returning actions/functions must resolve to the target entity type (never `never`).
- [x] `CollectionResult.next` must be optional (`next?: ...`) on `ok: true` and present whenever `@odata.nextLink` exists, not tied to `prefer.maxpagesize` at the type level.
- [x] `CreateResponse` / `UpdateResponse` with both `select` and `prefer.return_representation: true` must narrow to the `select` keys.
- [x] Bound operations inherited from `baseType` must appear on derived entity sets/entities.
- [x] Child entity properties overriding `baseType` properties must override (`Omit<Base, keyof Child> & Child`), not intersect into `never`.
- [x] Nullable navigation parameters on actions/functions must be optional (`param?: ... | null`).
- [x] Filter values and operators must be strictly typed per property type (never `any`).
- [x] Single `EntityTypeFromEntitySet` naming (eliminate conflicting definitions across files).

### CSDL Compiler (`src/parser/`) Pitfalls
- [x] Read **all** `<Schema>` elements (not just `mainSchema`) for actions, functions, imports, and per-schema aliases.
- [x] Handle optional `Alias` in CSDL without emitting invalid `Schema` types.
- [x] Preserve `Nullable="false"` on action/function parameters and return types.
- [x] Resolve `EntitySet/@EntityType` aliases via `resolveType`.
- [x] Support multiple entity sets sharing one entity type (`NavigationPropertyBinding` + list of sets, never overwrite `typeToSetMap`).
- [x] Support OData operation overloading across different binding types/scopes (no silent "keep first and drop others").
- [x] Support enum members without explicit `Value` attributes (auto-increment per CSDL spec).
- [x] Move `_`-prefixed property skipping out of hardcoded codegen into explicit config `excludeFilters.properties`.
- [x] Separate `excludeFilters.enums` from `excludeFilters.complexTypes`, add symmetric `onlyBoundFunctionsByEntity`, and honor empty `only*` arrays (`[]`).
- [x] Never emit broken TS: check `included*` sets in `generateTypeCode`, close or inline masked `baseType`s, drop operations referencing excluded/masked types, prune orphaned complex/enum types via mark-and-sweep GC, and prevent emitting invalid `actionImports` / `functionImports` when actions/functions are absent or shadowed by bound operations.
- [x] Parse and emit `Key`/`PropertyRef`, `NavigationPropertyBinding`, `Singleton`, and `ComplexType` `BaseType`/`NavigationProperty`.

### Packaging, Docs & Testing Pitfalls
- [x] `package.json` `exports` with explicit `types` + `default`, `.js` extensions on all relative imports (including `import type`), and programmatic parser exports under `./parser`.
- [x] Tests must always be type-checked (`tsc --noEmit` covering `src/` and `tests/`).
- [x] Fetch-compliant tests (never `new Response(JSON.stringify({}), { status: 204 })`).
- [x] Remove customer-specific names (`coop_`, `kimcustomerid`) from public configs/tests/JSDoc.
- [x] Reconcile `README.md` (`@mkja/o-data` package name, accurate version & features) and `demo/README.md` (`.gitignore` status).

---

## Concrete Milestones (0 through 7)

### Milestone 0 — Project Foundation, Tooling & Test Harness
**Goal:** Establish clean packaging, strict TypeScript config, and a test harness that verifies runtime behavior, generated code compilation, and type inference from day one.

- [x] Define clean `src/` (`schema/`, `core/`, `parser/`, `cli.ts`) and `tests/` (`helpers/`, `schema/`, `core/`, `parser/`, `types/`) folder structure.
- [x] Update `package.json` with conditional `"exports"` (`"."`, `"./schema"`, `"./parser"`), `"bin"`, and scripts (`typecheck`, `test`, `build`, `check`, `prepublishOnly`).
- [x] Configure `tsconfig.json` and `tsconfig.build.json` (remove unused React/JS options, cover `src/` and `tests/`, enforce strict checks and `.js` relative import specifiers).
- [x] Create `tests/helpers/` with a Fetch-spec-compliant mock transport, multipart request/response test builders, and zero-dependency type assertion utilities (`AssertEqual`, `Expect`).
- [x] Verify `bun run check` passes on the scaffold and emitted `dist/*.d.ts` passes a `moduleResolution: "nodenext"` smoke check.

**Exit Criteria:** `bun run check` passes; `dist/` declarations pass `nodenext` resolution check.

---

### Milestone 1 — Schema IR, Runtime Index & Type Model (`src/schema/`)
**Goal:** Build the single source of truth for OData metadata supporting 4.01 semantics and instant IDE hover performance.

- [x] Define `src/schema/types.ts`: all OData 4.01 `Edm.*` primitive names, string aliases (`EdmDate`, `EdmDateTimeOffset`, `EdmTimeOfDay`, `EdmDuration`, `EdmGuid`, `EdmBinary`), `TypeRef`, `ServiceModel` contract, and `RuntimeSchema` IR (`keys`, `baseType`, `navigations`, `complexTypes` with `baseType`/navs, `enums`, `entitySets` with `navigationBindings`, `singletons`, scoped bound operations + unbound imports).
- [x] Implement `createSchema<TModel>(runtimeMeta)` and `defineSchema(...)` in `src/schema/builders.ts` with proper inheritance property override (`Omit<Base, keyof Child> & Child`) and optional `alias`.
- [x] Implement `SchemaIndex` in `src/schema/index-cache.ts` (`WeakMap` cache, `baseType` closure with cycle protection, inherited bound operation resolution, `NavigationPropertyBinding`-aware EntitySet resolution, abstract target handling).
- [x] Write unit tests for `SchemaIndex` and type tests for inheritance overrides, recursive navigations, overloaded bound operations, and clean hover types.

**Exit Criteria:** Unit & type tests for `src/schema/` pass under `bun run check`.

---

### Milestone 2 — `EdmCodec`, Key/Path Formatting & Filter AST (`src/core/`)
**Goal:** Eliminate all value-guessing bugs by making every URL literal, key segment, and filter expression strictly schema-driven.

- [x] Implement `src/core/codec.ts` (`formatUrlLiteral`, `formatKeySegment`, `formatJsonValue`) covering `Edm.Guid`, `Edm.String` (`''` escaping), `Edm.Date` (`YYYY-MM-DD`), `Edm.DateTimeOffset` (`Date | string`), `Edm.Enum` (`Namespace.Enum'Member'` from member name or number), numerics, booleans, `null`, and single + composite keys.
- [x] Implement `src/core/filter.ts` with immutable `FilterNode` AST, method-per-operator `FilterBuilder` (`eq`, `ne`, `gt`, `ge`, `lt`, `le`, `in`, `contains`, `startswith`, `endswith`, variadic `and`/`or`, `not`, `nav`, `any`, `all`), type constraints per operator, clause-level `TypeRef` capture, and fresh nested lambda variable allocation (`p0`, `p1`, ...).
- [x] Write unit & `@ts-expect-error` type tests covering all Edm types, composite keys, single quotes, `YYYY-MM-DD` strings on `Edm.String`, and deeply nested `nav`/`any`/`all` with enums and GUIDs.

**Exit Criteria:** All codec, key, and filter unit + type tests pass under `bun run check`.

---

### Milestone 3 — Query Serialization, CRUD, `$ref` & Unified Operation Execution (`src/core/`)
**Goal:** Build one `Operation<TData>` abstraction for queries, mutations, `$ref`, and response parsing—shared identically by direct execution and `$batch`.

- [x] Implement `src/core/operation.ts` (`Operation<TData>`, `Executor`, `DirectExecutor`).
- [x] Implement `src/core/query.ts` (`$select`, recursive `$expand` including `$skip`, multi-column `$orderby`, `$top`, `$skip`, `$count`, `$search`, merged `Prefer` headers, custom `headers`, `AbortSignal`).
- [x] Implement `src/core/payload.ts` (branded `BatchRef<TEntity>`, `@odata.bind` for IDs/`[entitySet, id]`/`BatchRef` including abstract base targets, deep inserts, collection pure-replace arrays, and `$ref` payloads).
- [x] Implement `src/core/response.ts` (`parseODataResponse`, `@`-annotation extraction into `meta.raw`, `OData-EntityId` capture into `meta.id`, `{ value }` unwrapping, safe `204`/`304`/empty `201` and non-JSON error handling, `next?` builder + `paginate()`).
- [x] Write unit & type tests for all query parameters, nested expand `$skip`, `$`-prefixed regular strings, abstract-target binds, `$ref` requests, `select + return_representation`, pagination, empty/non-JSON responses, and `AbortSignal`.

**Exit Criteria:** All query, payload, response, and `Operation` unit + type tests pass under `bun run check`.

---

### Milestone 4 — Actions, Functions & Unified Resource Tree (`src/core/`)
**Goal:** Complete the fluent client surface (`entitysets`, `singletons`, `key`, `navigate`, `ref`, `action`, `function`) powered by the pluggable `Executor`.

- [x] Implement `src/core/resources.ts` (`CollectionResource`, `EntityResource`, `SingletonResource`, `RefResource`, `NavigationCollectionResource`, `NavigationSingleResource`) preserving target `EntitySet`/`EntityType` across chained `.navigate()` calls.
- [x] Implement `src/core/client.ts` (`OdataClient`, dialect presets `'odata-4.01' | 'odata-4.0' | 'dynamics'` + custom overrides, path normalization).
- [x] Implement all 4 operation scopes (unbound, collection-bound, entity-bound, inherited `baseType`-bound) and overloads with optional `parameters` when no required params exist, navigation parameter serialization on both actions and functions, optional headers/`signal`, and entity/complex/primitive/collection/void return typing + unwrapping.
- [x] Write unit & type tests for all 4 scopes, entity-returning and primitive-returning operations, zero-param calls, function navigation parameters + single-quote escaping, singletons, `$ref`, and `.navigate().action()` typing.

**Exit Criteria:** All resource, action/function, singleton, and dialect unit + type tests pass under `bun run check`.

---

### Milestone 5 — Typed `$batch` Engine (`src/core/batch.ts`)
**Goal:** Provide full OData `$batch` support with zero duplicated resource code, safe changeset references, and strongly typed tuple/record/array responses.

- [x] Implement `BatchExecutor`, `b.ref(op)` (`BatchRef<TEntity>` bound to exact changeset `Content-ID`), explicit `b.changeset(...)`, and `client.batch(...)` + `client.buildBatchRequest(...)`.
- [x] Implement multipart request serializer honoring `dialect.batchPathMode` (`service-relative` vs `host-relative`).
- [x] Implement spec-compliant recursive multipart response parser supporting quoted/unquoted boundaries, nested `multipart/mixed` changesets, part-to-operation alignment, and outer HTTP failure parsing.
- [x] Write unit & type tests for mixed GET/CUD/action/function batches, multi-changeset `b.ref()` flows, quoted boundaries, nested changeset responses, partial failures, outer HTTP errors, and tuple/record result type inference.

**Exit Criteria:** All `$batch` unit + type tests pass under `bun run check`.

---

### Milestone 6 — 4-Pass CSDL Compiler & CLI (`src/parser/`, `src/cli.ts`)
**Goal:** Build a pure, invariant-checked 4-pass CSDL compiler whose emitted TypeScript schemas are guaranteed to compile cleanly.

- [x] **Pass 1 (`src/parser/parse.ts`):** Parse all `<Schema>` elements into `CsdlModel` (per-schema aliases, `Key`/`PropertyRef`, `NavigationPropertyBinding`, `Singleton`, `ComplexType` `BaseType`/navs, `EnumType` auto-numbering, overloaded `Action`/`Function`, parameter & return `Nullable`, imports).
- [x] **Pass 2 (`src/parser/filter.ts`):** Pure filtering & masking (`wanted*`, `excludeFilters` with separate `enums`, `selectionMode: 'only'` honoring `[]`, symmetric `onlyBoundFunctionsByEntity`, `mask` rules, no hardcoded `_`-prefix skip).
- [x] **Pass 3 (`src/parser/finalize.ts`):** Inheritance closure (keep or inline masked `baseType`), cascade pruning of dangling navigations/operations, mark-and-sweep GC of orphaned complex/enum types & invalid imports, and referential-integrity validation.
- [x] **Pass 4 (`src/parser/emit.ts`):** Deterministic TS emitter outputting pre-resolved `ServiceModel` interfaces + `createSchema<ServiceModel>({ ... })` (handling optional `Alias`).
- [x] Wire `src/parser/config.ts`, `src/parser/index.ts` (`compileCsdl`, `generateSchema`), and `src/cli.ts`.
- [x] Write fixture tests for all 4 passes + integration test verifying emitted schemas pass `tsc --noEmit` and execute runtime operations cleanly.

**Exit Criteria:** Parser unit tests, compiler invariant tests, and generated-schema `tsc --noEmit` integration tests pass under `bun run check`.

---

### Milestone 7 — Public Exports, Demo Playground, Docs & Release Verification
**Goal:** Finalize public exports, demo playground, documentation, and full build verification.

- [x] Audit public exports in `src/index.ts`, `src/schema.ts`, and `src/parser.ts` (all consumer types and runtime entrypoints).
- [x] Update `demo/` (`handwritten.ts`, `playground.ts`, `live.ts`, `odata-parser.config.ts`) to the `0.2` API and reconcile `demo/README.md` with `.gitignore` (removing any internal/customer-specific identifiers from public files).
- [x] Rewrite `README.md` with accurate `@mkja/o-data` package imports, dialects, `$ref`, pagination, typed `$batch`, filter DSL, and CLI compiler docs.
- [x] Run full verification: `bun run check` (`src/`, `tests/`, `demo/`) and smoke-test built `dist/` package exports under both `nodenext` and `bundler` TypeScript configurations + CLI bin execution.

**Exit Criteria:** Clean `bun run check`, clean `dist/` build, `nodenext` + `bundler` import smoke tests pass, docs match reality.

---

## Session Handoff Log

Use this section at the end of each working session to record progress for the next session.

* **2026-11-23:** Initial clean-slate rewrite blueprint and 7 architectural decisions locked in `docs/rewrite-plan.md`. Next step: **Milestone 0**.
* **2026-11-23 (v0.2.0 completion):** Completed clean-slate implementation and release verification across **M0–M7**:
  * **M0–M1 (`src/schema/`):** Implemented `RuntimeSchema` / `ServiceModel` IR (`src/schema/types.ts`), `createSchema` / `defineSchema` (`src/schema/builders.ts`), `SchemaIndex` `WeakMap` cache (`src/schema/index-cache.ts`), and Fetch-compliant test helpers (`tests/helpers/`).
  * **M2–M5 (`src/core/`):** Implemented schema-driven `EdmCodec`, immutable `FilterNode` AST & method-per-operator `FilterBuilder`, dialect presets (`'odata-4.01'`, `'odata-4.0'`, `'dynamics'`), `parseODataResponse` + `paginate()`, `@odata.bind` / `$ref` / operation parameter serialization, unified `ResourceRoot` / `OdataClient`, and callback-first `$batch` engine with recursive RFC 2046 multipart parsing.
  * **M6 (`src/parser/`, `src/cli.ts`):** Implemented the 4-pass CSDL compiler (`parseCsdl`, `filterCsdlModel`, `finalizeCsdlModel`, `emitSchemaModule`), `compileCsdl`, `generateSchema`, and the `o-data` CLI.
  * **M7 (`src/index.ts`, `src/schema.ts`, `src/parser.ts`, `demo/`, `README.md`):** Finalized top-level runtime, schema, and parser exports (with explicit `.js` relative specifiers), regenerated `demo/generated-o-data-schema.ts` via `compileCsdl`, updated `demo/` scripts/configs/README, and rewrote `README.md` for `@mkja/o-data` `0.2.0`.
  * **Final Release Verification:** `bun run check` passed (`tsc --noEmit` exit 0; `bun test` 147 pass, 0 fail, 1116 expect() calls across 22 files; `tsc -p tsconfig.build.json` exit 0); `demo/` `tsc --noEmit`, `bun demo/handwritten.ts`, and `bun demo/playground.ts` passed; `dist/` exports (`.`, `./schema`, `./parser`) passed `tsc --noEmit` and runtime smoke tests under both `NodeNext` and `bundler` module resolutions; `bun dist/cli.js` generated valid TypeScript compiling under `tsc --noEmit`; audit confirmed 0 customer-specific identifiers and 0 missing `.js` relative imports across `src/`, `tests/`, `demo/`, and `README.md`.
