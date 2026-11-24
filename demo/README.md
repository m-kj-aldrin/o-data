# demo

Local playground for `@mkja/o-data` v0.2.0. Tracked in the repository (only `.env` and `csdl.xml` are gitignored via `demo/.gitignore`), and excluded from the published npm package via `"files"` in `package.json`.

Use it to:

1. Generate a typed `createSchema<ServiceModel>(...)` module from Dynamics CSDL (`csdl.xml`).
2. Hover pre-resolved entity/operation types in your editor against both the generated schema and a small handwritten `defineSchema(...)` example.
3. Run mock requests in `playground.ts` or send real requests with credentials from `.env` in `live.ts`.

## Files

| File | What it is for |
| --- | --- |
| `handwritten.ts` | Small `defineSchema()` example. Open this to see inference without CSDL. |
| `playground.ts` | Generated CRM schema + mock transport exercising queries, `@odata.bind`, `$ref`, actions/functions, and typed `$batch`. |
| `live.ts` | Same generated schema with real `fetch` (`CRM_BASE_URL`). Uncomment a call; needs `.env`. |
| `odata-parser.config.ts` | Compiler config controlling `wantedEntities`, `excludeFilters` (including `enums`), and `mask` allowlists. |
| `csdl.xml` | Gitignored input metadata (drop your own CSDL XML here before running the CLI). |
| `generated-o-data-schema.ts` | Compiler output (`createSchema<ServiceModel>(...)`). Regenerate via the CLI rather than editing by hand. |

## Regenerate the schema

Place your `csdl.xml` inside `demo/`, then run from the repo root:

```bash
bun src/cli.ts demo/odata-parser.config.ts
# or, when using the built CLI binary:
bun x o-data demo/odata-parser.config.ts
```

Output is `demo/generated-o-data-schema.ts`. `demo/tsconfig.json` maps `@mkja/o-data`, `@mkja/o-data/schema`, and `@mkja/o-data/parser` to `src/`, so the demo files type-check directly against the local library.

## Run

From the repo root (or inside `demo/`):

```bash
bun demo/handwritten.ts
bun demo/playground.ts
bun --env-file=demo/.env demo/live.ts
```

`live.ts` does not send anything until you uncomment a request.
