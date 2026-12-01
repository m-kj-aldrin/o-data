import { getSchemaIndex, type SchemaIndex } from '../schema/index-cache.js';
import type {
  FilterPropKind,
  RuntimeComplexTypeDef,
  RuntimeEntityTypeDef,
  RuntimeOperationDef,
  RuntimeSchema,
  TypeRef,
} from '../schema/types.js';
import { assignOwnProperties } from './config.js';
import type { FinalizedCsdlModel } from './finalize.js';

// ============================================================================
// Identifier Allocation & Formatting Helpers
// ============================================================================

const RESERVED_IDENTIFIERS: ReadonlySet<string> = new Set([
  // JS/TS keywords & contextual keywords
  'abstract', 'any', 'as', 'asserts', 'async', 'await', 'bigint', 'boolean', 'break',
  'case', 'catch', 'class', 'const', 'continue', 'debugger', 'declare', 'default',
  'delete', 'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for',
  'from', 'function', 'get', 'global', 'if', 'implements', 'import', 'in', 'infer',
  'instanceof', 'interface', 'is', 'keyof', 'let', 'module', 'namespace', 'never',
  'new', 'null', 'number', 'object', 'of', 'out', 'override', 'package', 'private',
  'protected', 'public', 'readonly', 'require', 'return', 'satisfies', 'set', 'static',
  'string', 'super', 'switch', 'symbol', 'this', 'throw', 'true', 'try', 'type',
  'typeof', 'undefined', 'unique', 'unknown', 'var', 'void', 'while', 'with', 'yield',
  // Built-in globals used in emitted types
  'Array', 'Date', 'Error', 'Map', 'Object', 'Promise', 'Record', 'Set',
  // Schema imports & module exports
  'createSchema', 'EdmBinary', 'EdmDate', 'EdmDateTimeOffset', 'EdmDuration',
  'EdmGuid', 'EdmTimeOfDay', 'EntityModel', 'EntityParamRef', 'FilterPropDescriptor',
  'OperationModel', 'ServiceModel', 'TypedSchema', 'schema',
]);

const NUMERIC_EDM_TYPES: ReadonlySet<string> = new Set([
  'Edm.Byte',
  'Edm.SByte',
  'Edm.Int16',
  'Edm.Int32',
  'Edm.Int64',
  'Edm.Single',
  'Edm.Double',
  'Edm.Decimal',
]);

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function getSortedKeys(record: Readonly<Record<string, unknown>>): string[] {
  const keys = Object.keys(record);
  const len = keys.length;
  if (len <= 1) {
    return keys;
  }
  for (let i = 1; i < len; i++) {
    if (keys[i - 1]! > keys[i]!) {
      return keys.sort(compareAscii);
    }
  }
  return keys;
}

function quoteString(value: string): string {
  const len = value.length;
  for (let i = 0; i < len; i++) {
    const ch = value.charCodeAt(i);
    if (ch < 32 || ch === 34 || ch === 92 || ch >= 0xd800) {
      return JSON.stringify(value);
    }
  }
  return `"${value}"`;
}

function isSimpleIdentifier(name: string): boolean {
  const len = name.length;
  if (len === 0) {
    return false;
  }
  const c0 = name.charCodeAt(0);
  if (
    !(
      (c0 >= 65 && c0 <= 90) ||
      (c0 >= 97 && c0 <= 122) ||
      c0 === 95 ||
      c0 === 36
    )
  ) {
    return false;
  }
  for (let i = 1; i < len; i++) {
    const c = name.charCodeAt(i);
    if (
      !(
        (c >= 65 && c <= 90) ||
        (c >= 97 && c <= 122) ||
        (c >= 48 && c <= 57) ||
        c === 95 ||
        c === 36
      )
    ) {
      return false;
    }
  }
  return true;
}

function sanitizeIdentifierPart(raw: string, fallback = 'Item'): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_$]+/g, '_').replace(/^_+|_+$/g, '');
  if (!cleaned) {
    return fallback;
  }
  const c0 = cleaned.charCodeAt(0);
  return c0 >= 48 && c0 <= 57 ? `_${cleaned}` : cleaned;
}

function toPascalCaseIdentifier(raw: string, fallback = 'Item'): string {
  const parts = raw
    .split(/[^A-Za-z0-9]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1));
  if (parts.length === 0) {
    return fallback;
  }
  const joined = parts.join('');
  const c0 = joined.charCodeAt(0);
  return c0 >= 48 && c0 <= 57 ? `_${joined}` : joined;
}

function sanitizeNamespaceSnake(ns: string): string {
  const normalized = ns
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!normalized) {
    return 'odata';
  }
  const c0 = normalized.charCodeAt(0);
  return c0 >= 48 && c0 <= 57 ? `_${normalized}` : normalized;
}

function formatTypeMemberKey(name: string): string {
  return isSimpleIdentifier(name) ? name : quoteString(name);
}

function formatObjectLiteralKey(name: string): string {
  if (name === '__proto__') {
    return '["__proto__"]';
  }
  return isSimpleIdentifier(name) ? name : quoteString(name);
}

class IdentifierAllocator {
  private readonly used: Set<string>;

  public constructor(initialReserved: ReadonlySet<string>) {
    this.used = new Set(initialReserved);
  }

  public allocate(desired: string): string {
    const base = sanitizeIdentifierPart(desired);
    if (!this.used.has(base)) {
      this.used.add(base);
      return base;
    }
    let counter = 2;
    while (this.used.has(`${base}_${counter}`)) {
      counter += 1;
    }
    const chosen = `${base}_${counter}`;
    this.used.add(chosen);
    return chosen;
  }
}

// ============================================================================
// Type Mapping Helpers
// ============================================================================

function getFilterPropKind(ref: TypeRef): FilterPropKind {
  switch (ref.kind) {
    case 'enum':
      return 'enum';
    case 'complex':
      return 'complex';
    case 'entity':
      return 'untyped';
    case 'primitive':
      switch (ref.type) {
        case 'Edm.String':
          return 'string';
        case 'Edm.Boolean':
          return 'boolean';
        case 'Edm.Date':
          return 'date';
        case 'Edm.DateTimeOffset':
          return 'datetimeoffset';
        case 'Edm.TimeOfDay':
          return 'timeofday';
        case 'Edm.Duration':
          return 'duration';
        case 'Edm.Guid':
          return 'guid';
        case 'Edm.Binary':
          return 'binary';
        default:
          return NUMERIC_EDM_TYPES.has(ref.type) ? 'number' : 'untyped';
      }
  }
}

function wrapOutputTs(baseType: string, ref: TypeRef): string {
  if (ref.collection) {
    return ref.nullable === true ? `${baseType}[] | null` : `${baseType}[]`;
  }
  return ref.nullable === true ? `${baseType} | null` : baseType;
}

function wrapInputTs(baseType: string, ref: TypeRef): string {
  const needsParens = baseType.includes('|') || baseType.includes('&');
  const elem = needsParens ? `(${baseType})` : baseType;
  if (ref.collection) {
    return ref.nullable === true ? `readonly ${elem}[] | null` : `readonly ${elem}[]`;
  }
  return ref.nullable === true ? `${baseType} | null` : baseType;
}

function collectFlattenedProperties<
  TDef extends { readonly baseType?: string; readonly properties: Readonly<Record<string, TypeRef>> },
>(
  startKey: string,
  defs: Readonly<Record<string, TDef>>,
): Readonly<Record<string, TypeRef>> {
  const firstDef = defs[startKey];
  if (!firstDef) {
    return {};
  }
  if (firstDef.baseType === undefined) {
    return firstDef.properties;
  }

  const chain: TDef[] = [];
  const visited = new Set<string>();
  let curr: string | undefined = startKey;
  while (curr && !visited.has(curr)) {
    visited.add(curr);
    const def: TDef | undefined = defs[curr];
    if (!def) {
      break;
    }
    chain.push(def);
    curr = def.baseType;
  }
  chain.reverse();
  const out: Record<string, TypeRef> = {};
  for (let i = 0; i < chain.length; i++) {
    assignOwnProperties(out, chain[i]!.properties);
  }
  return out;
}

type BoundOpBucket = Map<string, RuntimeOperationDef[]>;

interface OperationLookupIndex {
  readonly entityActionsByEntity: Map<string, BoundOpBucket>;
  readonly collectionActionsByEntity: Map<string, BoundOpBucket>;
  readonly entityFunctionsByEntity: Map<string, BoundOpBucket>;
  readonly collectionFunctionsByEntity: Map<string, BoundOpBucket>;
  readonly unboundActionsByShort: Map<string, RuntimeOperationDef[]>;
  readonly unboundActionsByQualified: Map<string, RuntimeOperationDef[]>;
  readonly unboundFunctionsByShort: Map<string, RuntimeOperationDef[]>;
  readonly unboundFunctionsByQualified: Map<string, RuntimeOperationDef[]>;
}

function appendOpBucket(
  byEntity: Map<string, BoundOpBucket>,
  entityKey: string,
  op: RuntimeOperationDef,
): void {
  let bucket = byEntity.get(entityKey);
  if (!bucket) {
    bucket = new Map<string, RuntimeOperationDef[]>();
    byEntity.set(entityKey, bucket);
  }
  let list = bucket.get(op.name);
  if (!list) {
    list = [];
    bucket.set(op.name, list);
  }
  list.push(op);
}

function appendUnboundOp(
  map: Map<string, RuntimeOperationDef[]>,
  key: string,
  op: RuntimeOperationDef,
): void {
  let list = map.get(key);
  if (!list) {
    map.set(key, [op]);
  } else if (list[list.length - 1] !== op) {
    list.push(op);
  }
}

function buildOperationLookupIndex(
  runtime: RuntimeSchema,
  index: SchemaIndex,
): OperationLookupIndex {
  const entityActionsByEntity = new Map<string, BoundOpBucket>();
  const collectionActionsByEntity = new Map<string, BoundOpBucket>();
  const entityFunctionsByEntity = new Map<string, BoundOpBucket>();
  const collectionFunctionsByEntity = new Map<string, BoundOpBucket>();
  const unboundActionsByShort = new Map<string, RuntimeOperationDef[]>();
  const unboundActionsByQualified = new Map<string, RuntimeOperationDef[]>();
  const unboundFunctionsByShort = new Map<string, RuntimeOperationDef[]>();
  const unboundFunctionsByQualified = new Map<string, RuntimeOperationDef[]>();

  const indexList = (
    ops: readonly RuntimeOperationDef[],
    singleMap: Map<string, BoundOpBucket>,
    collMap: Map<string, BoundOpBucket>,
    shortMap: Map<string, RuntimeOperationDef[]>,
    qualMap: Map<string, RuntimeOperationDef[]>,
  ): void => {
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      if (op.isBound) {
        if (!op.bindingEntityType) {
          continue;
        }
        const resolvedBinding =
          index.getEntityType(op.bindingEntityType)?.name ?? op.bindingEntityType;
        appendOpBucket(op.bindingCollection ? collMap : singleMap, resolvedBinding, op);
      } else {
        appendUnboundOp(shortMap, op.name, op);
        const opNs = op.namespace ?? runtime.namespace;
        if (opNs) {
          appendUnboundOp(qualMap, `${opNs}.${op.name}`, op);
        }
        if (runtime.alias) {
          appendUnboundOp(qualMap, `${runtime.alias}.${op.name}`, op);
        }
        appendUnboundOp(qualMap, op.name, op);
      }
    }
  };

  indexList(
    runtime.actions,
    entityActionsByEntity,
    collectionActionsByEntity,
    unboundActionsByShort,
    unboundActionsByQualified,
  );
  indexList(
    runtime.functions,
    entityFunctionsByEntity,
    collectionFunctionsByEntity,
    unboundFunctionsByShort,
    unboundFunctionsByQualified,
  );

  return {
    entityActionsByEntity,
    collectionActionsByEntity,
    entityFunctionsByEntity,
    collectionFunctionsByEntity,
    unboundActionsByShort,
    unboundActionsByQualified,
    unboundFunctionsByShort,
    unboundFunctionsByQualified,
  };
}

function collectBoundOpsAlongChain(
  entityKey: string,
  runtime: RuntimeSchema,
  index: SchemaIndex,
  byEntity: ReadonlyMap<string, BoundOpBucket>,
): ReadonlyMap<string, readonly RuntimeOperationDef[]> {
  const result = new Map<string, readonly RuntimeOperationDef[]>();
  if (byEntity.size === 0) {
    return result;
  }

  const def0 = runtime.entityTypes[entityKey];
  if (def0 && def0.baseType === undefined) {
    const bucket = byEntity.get(entityKey);
    if (!bucket) {
      return result;
    }
    for (const [opName, list] of bucket.entries()) {
      result.set(opName, list);
    }
    return result;
  }

  const shadowedNames = new Set<string>();
  const visitedEntities = new Set<string>();
  let currKey: string | undefined = entityKey;

  while (currKey && !visitedEntities.has(currKey)) {
    visitedEntities.add(currKey);
    const bucket = byEntity.get(currKey);
    if (bucket) {
      for (const [opName, list] of bucket.entries()) {
        if (!shadowedNames.has(opName)) {
          result.set(opName, list);
          shadowedNames.add(opName);
        }
      }
    }

    const def: RuntimeEntityTypeDef | undefined = runtime.entityTypes[currKey];
    currKey = def?.baseType
      ? (index.getEntityType(def.baseType)?.name ?? def.baseType)
      : undefined;
  }

  return result;
}

// ============================================================================
// RuntimeSchema Literal Serializer
// ============================================================================

function serializeTypeRefLiteral(ref: TypeRef): string {
  const head =
    ref.kind === 'primitive'
      ? `kind: "primitive", type: "${ref.type}"`
      : `kind: "${ref.kind}", target: ${quoteString(ref.target)}`;
  if (ref.nullable === true) {
    return ref.collection === true
      ? `{ ${head}, nullable: true, collection: true }`
      : `{ ${head}, nullable: true }`;
  }
  return ref.collection === true ? `{ ${head}, collection: true }` : `{ ${head} }`;
}

function serializeRuntimeSchemaLiteral(runtime: RuntimeSchema): string {
  const lines: string[] = ['{'];
  lines.push(`  namespace: ${quoteString(runtime.namespace)},`);
  if (runtime.alias !== undefined) {
    lines.push(`  alias: ${quoteString(runtime.alias)},`);
  }

  // enums
  const enumKeys = getSortedKeys(runtime.enums);
  if (enumKeys.length === 0) {
    lines.push('  enums: {},');
  } else {
    lines.push('  enums: {');
    for (let i = 0; i < enumKeys.length; i++) {
      const enumKey = enumKeys[i]!;
      const def = runtime.enums[enumKey]!;
      const memberKeys = getSortedKeys(def.members);
      const memberParts: string[] = new Array<string>(memberKeys.length);
      for (let j = 0; j < memberKeys.length; j++) {
        const m = memberKeys[j]!;
        memberParts[j] = `${formatObjectLiteralKey(m)}: ${def.members[m]!}`;
      }
      const nsPart = def.namespace !== undefined ? `, namespace: ${quoteString(def.namespace)}` : '';
      lines.push(
        `    ${formatObjectLiteralKey(enumKey)}: { isFlags: ${def.isFlags}, members: { ${memberParts.join(', ')} }${nsPart} },`,
      );
    }
    lines.push('  },');
  }

  // complexTypes
  const complexKeys = getSortedKeys(runtime.complexTypes);
  if (complexKeys.length === 0) {
    lines.push('  complexTypes: {},');
  } else {
    lines.push('  complexTypes: {');
    for (let i = 0; i < complexKeys.length; i++) {
      const ctKey = complexKeys[i]!;
      const def = runtime.complexTypes[ctKey]!;
      lines.push(`    ${formatObjectLiteralKey(ctKey)}: {`);
      if (def.baseType !== undefined) {
        lines.push(`      baseType: ${quoteString(def.baseType)},`);
      }
      const propKeys = getSortedKeys(def.properties);
      if (propKeys.length === 0) {
        lines.push('      properties: {},');
      } else {
        lines.push('      properties: {');
        for (let j = 0; j < propKeys.length; j++) {
          const p = propKeys[j]!;
          lines.push(
            `        ${formatObjectLiteralKey(p)}: ${serializeTypeRefLiteral(def.properties[p]!)},`,
          );
        }
        lines.push('      },');
      }
      if (def.navigations) {
        const navKeys = getSortedKeys(def.navigations);
        if (navKeys.length > 0) {
          lines.push('      navigations: {');
          for (let j = 0; j < navKeys.length; j++) {
            const n = navKeys[j]!;
            const nav = def.navigations[n]!;
            const nullPart = nav.nullable === true ? ', nullable: true' : '';
            lines.push(
              `        ${formatObjectLiteralKey(n)}: { target: ${quoteString(nav.target)}, collection: ${nav.collection}${nullPart} },`,
            );
          }
          lines.push('      },');
        }
      }
      lines.push('    },');
    }
    lines.push('  },');
  }

  // entityTypes
  const entityKeys = getSortedKeys(runtime.entityTypes);
  if (entityKeys.length === 0) {
    lines.push('  entityTypes: {},');
  } else {
    lines.push('  entityTypes: {');
    for (let i = 0; i < entityKeys.length; i++) {
      const etKey = entityKeys[i]!;
      const def = runtime.entityTypes[etKey]!;
      lines.push(`    ${formatObjectLiteralKey(etKey)}: {`);
      if (def.baseType !== undefined) {
        lines.push(`      baseType: ${quoteString(def.baseType)},`);
      }
      if (def.abstract === true) {
        lines.push('      abstract: true,');
      }
      if (def.keys.length === 0) {
        lines.push('      keys: [],');
      } else {
        const keyItems = new Array<string>(def.keys.length);
        for (let j = 0; j < def.keys.length; j++) {
          const k = def.keys[j]!;
          keyItems[j] = `{ name: ${quoteString(k.name)}, type: ${serializeTypeRefLiteral(k.type)} }`;
        }
        lines.push(`      keys: [${keyItems.join(', ')}],`);
      }
      const propKeys = getSortedKeys(def.properties);
      if (propKeys.length === 0) {
        lines.push('      properties: {},');
      } else {
        lines.push('      properties: {');
        for (let j = 0; j < propKeys.length; j++) {
          const p = propKeys[j]!;
          lines.push(
            `        ${formatObjectLiteralKey(p)}: ${serializeTypeRefLiteral(def.properties[p]!)},`,
          );
        }
        lines.push('      },');
      }
      const navKeys = getSortedKeys(def.navigations);
      if (navKeys.length === 0) {
        lines.push('      navigations: {},');
      } else {
        lines.push('      navigations: {');
        for (let j = 0; j < navKeys.length; j++) {
          const n = navKeys[j]!;
          const nav = def.navigations[n]!;
          const nullPart = nav.nullable === true ? ', nullable: true' : '';
          lines.push(
            `        ${formatObjectLiteralKey(n)}: { target: ${quoteString(nav.target)}, collection: ${nav.collection}${nullPart} },`,
          );
        }
        lines.push('      },');
      }
      lines.push('    },');
    }
    lines.push('  },');
  }

  // entitySets
  const setKeys = getSortedKeys(runtime.entitySets);
  if (setKeys.length === 0) {
    lines.push('  entitySets: {},');
  } else {
    lines.push('  entitySets: {');
    for (let i = 0; i < setKeys.length; i++) {
      const setKey = setKeys[i]!;
      const def = runtime.entitySets[setKey]!;
      const bindings = def.navigationBindings ? getSortedKeys(def.navigationBindings) : [];
      if (bindings.length === 0) {
        lines.push(
          `    ${formatObjectLiteralKey(setKey)}: { entityType: ${quoteString(def.entityType)} },`,
        );
      } else {
        const bindingItems = new Array<string>(bindings.length);
        for (let j = 0; j < bindings.length; j++) {
          const b = bindings[j]!;
          bindingItems[j] = `${formatObjectLiteralKey(b)}: ${quoteString(def.navigationBindings![b]!)}`;
        }
        lines.push(
          `    ${formatObjectLiteralKey(setKey)}: { entityType: ${quoteString(def.entityType)}, navigationBindings: { ${bindingItems.join(', ')} } },`,
        );
      }
    }
    lines.push('  },');
  }

  // singletons
  const singletonKeys = getSortedKeys(runtime.singletons);
  if (singletonKeys.length === 0) {
    lines.push('  singletons: {},');
  } else {
    lines.push('  singletons: {');
    for (let i = 0; i < singletonKeys.length; i++) {
      const sKey = singletonKeys[i]!;
      const def = runtime.singletons[sKey]!;
      const bindings = def.navigationBindings ? getSortedKeys(def.navigationBindings) : [];
      if (bindings.length === 0) {
        lines.push(
          `    ${formatObjectLiteralKey(sKey)}: { entityType: ${quoteString(def.entityType)} },`,
        );
      } else {
        const bindingItems = new Array<string>(bindings.length);
        for (let j = 0; j < bindings.length; j++) {
          const b = bindings[j]!;
          bindingItems[j] = `${formatObjectLiteralKey(b)}: ${quoteString(def.navigationBindings![b]!)}`;
        }
        lines.push(
          `    ${formatObjectLiteralKey(sKey)}: { entityType: ${quoteString(def.entityType)}, navigationBindings: { ${bindingItems.join(', ')} } },`,
        );
      }
    }
    lines.push('  },');
  }

  // actions & functions
  const serializeOpsArray = (fieldName: string, ops: readonly RuntimeOperationDef[]): void => {
    if (ops.length === 0) {
      lines.push(`  ${fieldName}: [],`);
      return;
    }
    lines.push(`  ${fieldName}: [`);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!;
      lines.push('    {');
      lines.push(`      kind: "${op.kind}",`);
      lines.push(`      name: ${quoteString(op.name)},`);
      if (op.namespace !== undefined) {
        lines.push(`      namespace: ${quoteString(op.namespace)},`);
      }
      lines.push(`      isBound: ${op.isBound},`);
      if (op.bindingParameterName !== undefined) {
        lines.push(`      bindingParameterName: ${quoteString(op.bindingParameterName)},`);
      }
      if (op.bindingEntityType !== undefined) {
        lines.push(`      bindingEntityType: ${quoteString(op.bindingEntityType)},`);
      }
      if (op.bindingCollection !== undefined) {
        lines.push(`      bindingCollection: ${op.bindingCollection},`);
      }
      const paramKeys = Object.keys(op.parameters);
      if (paramKeys.length === 0) {
        lines.push('      parameters: {},');
      } else {
        lines.push('      parameters: {');
        for (let j = 0; j < paramKeys.length; j++) {
          const p = paramKeys[j]!;
          lines.push(
            `        ${formatObjectLiteralKey(p)}: ${serializeTypeRefLiteral(op.parameters[p]!)},`,
          );
        }
        lines.push('      },');
      }
      if (op.returnType !== undefined) {
        lines.push(`      returnType: ${serializeTypeRefLiteral(op.returnType)},`);
      }
      lines.push('    },');
    }
    lines.push('  ],');
  };

  serializeOpsArray('actions', runtime.actions);
  serializeOpsArray('functions', runtime.functions);

  // actionImports & functionImports
  const serializeImports = (fieldName: string, imports: Readonly<Record<string, string>>): void => {
    const keys = getSortedKeys(imports);
    if (keys.length === 0) {
      lines.push(`  ${fieldName}: {},`);
      return;
    }
    lines.push(`  ${fieldName}: {`);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i]!;
      lines.push(`    ${formatObjectLiteralKey(k)}: ${quoteString(imports[k]!)},`);
    }
    lines.push('  },');
  };

  serializeImports('actionImports', runtime.actionImports);
  serializeImports('functionImports', runtime.functionImports);

  lines.push('}');
  return lines.join('\n');
}

// ============================================================================
// Pass 4: Deterministic Pre-Resolved TypeScript Module Emitter
// ============================================================================

/**
 * Pass 4 of the CSDL compiler.
 * Emits a deterministic TypeScript schema module containing flat pre-resolved
 * `interface`s, enum value maps, operation parameter interfaces, a root
 * `ServiceModel` interface, and `createSchema<Model>(...)` exports with zero
 * recursive conditional types.
 */
export function emitSchemaModule(finalized: FinalizedCsdlModel): string {
  const { runtime } = finalized;
  const index: SchemaIndex = getSchemaIndex(runtime);
  const opIndex = buildOperationLookupIndex(runtime, index);

  const safeNamespace = sanitizeNamespaceSnake(runtime.namespace);
  const schemaExportName = `${safeNamespace}_schema`;

  const reserved = new Set(RESERVED_IDENTIFIERS);
  reserved.add(schemaExportName);
  const allocator = new IdentifierAllocator(reserved);

  const modelInterfaceName = allocator.allocate(
    `${toPascalCaseIdentifier(runtime.namespace, 'OData')}ServiceModel`,
  );

  // Allocate identifiers for enums, complexTypes, and entityTypes in deterministic order.
  const enumKeys = getSortedKeys(runtime.enums);
  const complexKeys = getSortedKeys(runtime.complexTypes);
  const entityKeys = getSortedKeys(runtime.entityTypes);

  const enumValueConstNames = new Map<string, string>();
  const enumOutputTypeNames = new Map<string, string>();
  const enumInputTypeNames = new Map<string, string>();
  for (let i = 0; i < enumKeys.length; i++) {
    const key = enumKeys[i]!;
    const baseName = toPascalCaseIdentifier(key, 'Enum');
    const constName = allocator.allocate(baseName);
    enumValueConstNames.set(key, constName);
    // Value + Type share the same clean symbol name for the enum's output union/type.
    enumOutputTypeNames.set(key, constName);
    enumInputTypeNames.set(key, allocator.allocate(`${constName}Input`));
  }

  const complexOutputNames = new Map<string, string>();
  const complexInputNames = new Map<string, string>();
  for (let i = 0; i < complexKeys.length; i++) {
    const key = complexKeys[i]!;
    const outName = allocator.allocate(toPascalCaseIdentifier(key, 'Complex'));
    const inName = allocator.allocate(`${outName}Input`);
    complexOutputNames.set(key, outName);
    complexInputNames.set(key, inName);
  }

  const entityOutputNames = new Map<string, string>();
  const entityInputNames = new Map<string, string>();
  for (let i = 0; i < entityKeys.length; i++) {
    const key = entityKeys[i]!;
    const outName = allocator.allocate(toPascalCaseIdentifier(key, 'Entity'));
    const inName = allocator.allocate(`${outName}Input`);
    entityOutputNames.set(key, outName);
    entityInputNames.set(key, inName);
  }

  // Track used imports so emitted TS passes even under strict `noUnusedLocals: true`.
  const usedSchemaTypes = new Set<string>(['TypedSchema']);

  const mapPrimitiveOutput = (edmType: string): string => {
    switch (edmType) {
      case 'Edm.String':
      case 'Edm.Stream':
        return 'string';
      case 'Edm.Boolean':
        return 'boolean';
      case 'Edm.Date':
        usedSchemaTypes.add('EdmDate');
        return 'EdmDate';
      case 'Edm.DateTimeOffset':
        usedSchemaTypes.add('EdmDateTimeOffset');
        return 'EdmDateTimeOffset';
      case 'Edm.TimeOfDay':
        usedSchemaTypes.add('EdmTimeOfDay');
        return 'EdmTimeOfDay';
      case 'Edm.Duration':
        usedSchemaTypes.add('EdmDuration');
        return 'EdmDuration';
      case 'Edm.Guid':
        usedSchemaTypes.add('EdmGuid');
        return 'EdmGuid';
      case 'Edm.Binary':
        usedSchemaTypes.add('EdmBinary');
        return 'EdmBinary';
      default:
        return NUMERIC_EDM_TYPES.has(edmType) ? 'number' : 'unknown';
    }
  };

  const mapPrimitiveInput = (edmType: string): string => {
    if (edmType === 'Edm.DateTimeOffset') {
      usedSchemaTypes.add('EdmDateTimeOffset');
      return 'Date | EdmDateTimeOffset';
    }
    return mapPrimitiveOutput(edmType);
  };

  const getKeyScalarType = (typeRef: TypeRef): string => {
    switch (typeRef.kind) {
      case 'primitive':
        return mapPrimitiveOutput(typeRef.type);
      case 'enum':
        return enumOutputTypeNames.get(typeRef.target) ?? 'string';
      default:
        return 'string';
    }
  };

  const getEntityKeyParamType = (entityKey: string): string => {
    const resolved = index.getEntityType(entityKey);
    if (!resolved || resolved.keys.length === 0) {
      return 'string | number';
    }
    if (resolved.keys.length === 1) {
      return getKeyScalarType(resolved.keys[0]!.type);
    }
    const fields = resolved.keys
      .map((k) => `readonly ${formatTypeMemberKey(k.name)}: ${getKeyScalarType(k.type)}`)
      .join('; ');
    return `{ ${fields} }`;
  };

  const mapRefOutput = (ref: TypeRef): string => {
    switch (ref.kind) {
      case 'primitive':
        return wrapOutputTs(mapPrimitiveOutput(ref.type), ref);
      case 'enum':
        return wrapOutputTs(enumOutputTypeNames.get(ref.target) ?? 'string', ref);
      case 'complex':
        return wrapOutputTs(complexOutputNames.get(ref.target) ?? 'Record<string, unknown>', ref);
      case 'entity':
        return wrapOutputTs(entityOutputNames.get(ref.target) ?? 'Record<string, unknown>', ref);
    }
  };

  const mapRefInput = (ref: TypeRef, mode: 'property' | 'param'): string => {
    switch (ref.kind) {
      case 'primitive':
        return wrapInputTs(mapPrimitiveInput(ref.type), ref);
      case 'enum':
        return wrapInputTs(enumInputTypeNames.get(ref.target) ?? 'string | number', ref);
      case 'complex':
        return wrapInputTs(complexInputNames.get(ref.target) ?? 'Record<string, unknown>', ref);
      case 'entity': {
        if (mode === 'param') {
          usedSchemaTypes.add('EntityParamRef');
          const keyType = getEntityKeyParamType(ref.target);
          const inputName = entityInputNames.get(ref.target) ?? 'object';
          const refType = `EntityParamRef<${quoteString(ref.target)}, ${keyType}, ${inputName}>`;
          return wrapInputTs(refType, ref);
        }
        return wrapInputTs(entityInputNames.get(ref.target) ?? 'Record<string, unknown>', ref);
      }
    }
  };

  const mapFilterInputBase = (ref: TypeRef): string => {
    let base: string;
    switch (ref.kind) {
      case 'primitive':
        base = mapPrimitiveInput(ref.type);
        break;
      case 'enum':
        base = enumInputTypeNames.get(ref.target) ?? 'string | number';
        break;
      case 'complex':
        base = complexInputNames.get(ref.target) ?? 'Record<string, unknown>';
        break;
      case 'entity':
        base = 'unknown';
        break;
    }
    if (!ref.collection) {
      return base;
    }
    const needsParens = base.includes('|') || base.includes('&');
    return needsParens ? `readonly (${base})[]` : `readonly ${base}[]`;
  };

  // Pre-build operation parameter interfaces
  const opParamsInterfaceNames = new Map<RuntimeOperationDef, string>();
  const opParamsBlocks: string[] = [];

  const ensureOperationParamsInterface = (
    op: RuntimeOperationDef,
    ownerPrefix: string,
  ): string => {
    const existing = opParamsInterfaceNames.get(op);
    if (existing) {
      return existing;
    }
    const paramEntries = Object.keys(op.parameters);
    if (paramEntries.length === 0) {
      return 'Record<never, never>';
    }
    const scopeTag = op.isBound
      ? `${op.bindingCollection ? 'Collection' : ''}${op.kind === 'action' ? 'Action' : 'Function'}`
      : op.kind === 'action'
        ? 'Action'
        : 'Function';
    const ifaceName = allocator.allocate(
      `${ownerPrefix}_${toPascalCaseIdentifier(op.name, 'Op')}${scopeTag}Params`,
    );
    opParamsInterfaceNames.set(op, ifaceName);

    const fields = new Array<string>(paramEntries.length);
    for (let i = 0; i < paramEntries.length; i++) {
      const paramName = paramEntries[i]!;
      const paramRef = op.parameters[paramName]!;
      const opt = paramRef.nullable === true ? '?' : '';
      fields[i] = `  readonly ${formatTypeMemberKey(paramName)}${opt}: ${mapRefInput(paramRef, 'param')};`;
    }
    opParamsBlocks.push(`export interface ${ifaceName} {\n${fields.join('\n')}\n}`);
    return ifaceName;
  };

  const formatOperationModel = (op: RuntimeOperationDef, ownerPrefix: string): string => {
    usedSchemaTypes.add('OperationModel');
    const paramsType = ensureOperationParamsInterface(op, ownerPrefix);
    const returnType = op.returnType ? mapRefOutput(op.returnType) : 'void';
    return `OperationModel<${paramsType}, ${returnType}>`;
  };

  const formatOperationOverloads = (
    ops: readonly RuntimeOperationDef[],
    ownerPrefix: string,
  ): string => {
    if (ops.length === 1) {
      return formatOperationModel(ops[0]!, ownerPrefix);
    }
    const formatted = new Array<string>(ops.length);
    for (let i = 0; i < ops.length; i++) {
      formatted[i] = formatOperationModel(ops[i]!, ownerPrefix);
    }
    return formatted.join(' | ');
  };

  // --------------------------------------------------------------------------
  // Build TypeScript sections
  // --------------------------------------------------------------------------

  const sections: string[] = [];

  // 1. Enums
  if (enumKeys.length > 0) {
    const enumLines: string[] = [];
    for (let i = 0; i < enumKeys.length; i++) {
      const enumKey = enumKeys[i]!;
      const def = runtime.enums[enumKey]!;
      const constName = enumValueConstNames.get(enumKey)!;
      const outTypeName = enumOutputTypeNames.get(enumKey)!;
      const inTypeName = enumInputTypeNames.get(enumKey)!;
      const memberNames = getSortedKeys(def.members);

      enumLines.push(`export const ${constName} = {`);
      for (let j = 0; j < memberNames.length; j++) {
        const m = memberNames[j]!;
        enumLines.push(`  ${formatObjectLiteralKey(m)}: ${def.members[m]!},`);
      }
      enumLines.push('} as const;');

      if (def.isFlags) {
        enumLines.push(`export type ${outTypeName} = string;`);
        if (memberNames.length > 0) {
          enumLines.push(
            `export type ${inTypeName} = keyof typeof ${constName} | number | (string & {});`,
          );
        } else {
          enumLines.push(`export type ${inTypeName} = number | (string & {});`);
        }
      } else {
        if (memberNames.length > 0) {
          enumLines.push(`export type ${outTypeName} = keyof typeof ${constName};`);
          enumLines.push(
            `export type ${inTypeName} = keyof typeof ${constName} | (typeof ${constName})[keyof typeof ${constName}];`,
          );
        } else {
          enumLines.push(`export type ${outTypeName} = never;`);
          enumLines.push(`export type ${inTypeName} = never;`);
        }
      }
    }
    sections.push(enumLines.join('\n'));
  }

  // 2. ComplexTypes (flattened output + input interfaces)
  if (complexKeys.length > 0) {
    const complexLines: string[] = [];
    for (let i = 0; i < complexKeys.length; i++) {
      const ctKey = complexKeys[i]!;
      const flatProps = collectFlattenedProperties<RuntimeComplexTypeDef>(ctKey, runtime.complexTypes);
      const outName = complexOutputNames.get(ctKey)!;
      const inName = complexInputNames.get(ctKey)!;
      const propNames = getSortedKeys(flatProps);

      if (propNames.length === 0) {
        complexLines.push(`export interface ${outName} {}`);
        complexLines.push(`export interface ${inName} {}`);
      } else {
        const outFields = new Array<string>(propNames.length);
        const inFields = new Array<string>(propNames.length);
        for (let j = 0; j < propNames.length; j++) {
          const p = propNames[j]!;
          const memberKey = formatTypeMemberKey(p);
          const ref = flatProps[p]!;
          outFields[j] = `  readonly ${memberKey}: ${mapRefOutput(ref)};`;
          inFields[j] = `  readonly ${memberKey}: ${mapRefInput(ref, 'property')};`;
        }
        complexLines.push(`export interface ${outName} {\n${outFields.join('\n')}\n}`);
        complexLines.push(`export interface ${inName} {\n${inFields.join('\n')}\n}`);
      }
    }
    sections.push(complexLines.join('\n\n'));
  }

  // 3. EntityTypes (flattened output + input interfaces) & cache flattened props for Section 4
  const entityFlatPropsCache = new Map<
    string,
    { readonly flatProps: Readonly<Record<string, TypeRef>>; readonly propNames: readonly string[] }
  >();

  if (entityKeys.length > 0) {
    const entityLines: string[] = [];
    for (let i = 0; i < entityKeys.length; i++) {
      const etKey = entityKeys[i]!;
      const flatProps = collectFlattenedProperties<RuntimeEntityTypeDef>(etKey, runtime.entityTypes);
      const outName = entityOutputNames.get(etKey)!;
      const inName = entityInputNames.get(etKey)!;
      const propNames = getSortedKeys(flatProps);
      entityFlatPropsCache.set(etKey, { flatProps, propNames });

      if (propNames.length === 0) {
        entityLines.push(`export interface ${outName} {}`);
        entityLines.push(`export interface ${inName} {}`);
      } else {
        const outFields = new Array<string>(propNames.length);
        const inFields = new Array<string>(propNames.length);
        for (let j = 0; j < propNames.length; j++) {
          const p = propNames[j]!;
          const memberKey = formatTypeMemberKey(p);
          const ref = flatProps[p]!;
          outFields[j] = `  readonly ${memberKey}: ${mapRefOutput(ref)};`;
          inFields[j] = `  readonly ${memberKey}: ${mapRefInput(ref, 'property')};`;
        }
        entityLines.push(`export interface ${outName} {\n${outFields.join('\n')}\n}`);
        entityLines.push(`export interface ${inName} {\n${inFields.join('\n')}\n}`);
      }
    }
    sections.push(entityLines.join('\n\n'));
  }

  // 4. Build EntityModel blocks & ServiceModel interface
  const entityModelBlocks: string[] = [];
  for (let i = 0; i < entityKeys.length; i++) {
    const etKey = entityKeys[i]!;
    const resolved = index.getEntityType(etKey)!;
    const cached = entityFlatPropsCache.get(etKey)!;
    const flatProps = cached.flatProps;
    const propNames = cached.propNames;
    const outName = entityOutputNames.get(etKey)!;
    const inName = entityInputNames.get(etKey)!;
    const navNames = getSortedKeys(resolved.navigations);

    const entityActions = collectBoundOpsAlongChain(
      etKey,
      runtime,
      index,
      opIndex.entityActionsByEntity,
    );
    const collectionActions = collectBoundOpsAlongChain(
      etKey,
      runtime,
      index,
      opIndex.collectionActionsByEntity,
    );
    const entityFunctions = collectBoundOpsAlongChain(
      etKey,
      runtime,
      index,
      opIndex.entityFunctionsByEntity,
    );
    const collectionFunctions = collectBoundOpsAlongChain(
      etKey,
      runtime,
      index,
      opIndex.collectionFunctionsByEntity,
    );

    const filterPropsLines = new Array<string>(propNames.length);
    for (let j = 0; j < propNames.length; j++) {
      usedSchemaTypes.add('FilterPropDescriptor');
      const p = propNames[j]!;
      const ref = flatProps[p]!;
      const kind = getFilterPropKind(ref);
      const inputBase = mapFilterInputBase(ref);
      const nullableLiteral = ref.nullable === true ? 'true' : 'false';
      filterPropsLines[j] =
        `        readonly ${formatTypeMemberKey(p)}: FilterPropDescriptor<'${kind}', ${inputBase}, ${nullableLiteral}>;`;
    }

    const keyEntries = resolved.keys.map(
      (k) => `readonly ${formatTypeMemberKey(k.name)}: ${getKeyScalarType(k.type)}`,
    );
    const keysLiteral = keyEntries.length === 0 ? '{}' : `{ ${keyEntries.join('; ')} }`;
    const singleKeyLiteral =
      resolved.keys.length === 1 ? getKeyScalarType(resolved.keys[0]!.type) : 'never';

    const navLines = new Array<string>(navNames.length);
    for (let j = 0; j < navNames.length; j++) {
      const n = navNames[j]!;
      const nav = resolved.navigations[n]!;
      const nullableBool = nav.nullable === true ? 'true' : 'false';
      navLines[j] =
        `        readonly ${formatTypeMemberKey(n)}: {\n          readonly target: ${quoteString(nav.target)};\n          readonly collection: ${nav.collection};\n          readonly nullable: ${nullableBool};\n        };`;
    }

    const formatOpMap = (map: ReadonlyMap<string, readonly RuntimeOperationDef[]>): string => {
      if (map.size === 0) {
        return '{}';
      }
      const names = Array.from(map.keys()).sort(compareAscii);
      const lines = new Array<string>(names.length);
      for (let j = 0; j < names.length; j++) {
        const opName = names[j]!;
        lines[j] =
          `        readonly ${formatTypeMemberKey(opName)}: ${formatOperationOverloads(map.get(opName)!, outName)};`;
      }
      return `{\n${lines.join('\n')}\n      }`;
    };

    const lines: string[] = [];
    lines.push(`    readonly ${formatTypeMemberKey(etKey)}: {`);
    lines.push(`      readonly properties: ${outName};`);
    lines.push(`      readonly inputProperties: ${inName};`);
    lines.push(
      filterPropsLines.length === 0
        ? '      readonly filterProps: {};'
        : `      readonly filterProps: {\n${filterPropsLines.join('\n')}\n      };`,
    );
    lines.push(`      readonly keys: ${keysLiteral};`);
    lines.push(`      readonly singleKey: ${singleKeyLiteral};`);
    lines.push(
      navLines.length === 0
        ? '      readonly navigations: {};'
        : `      readonly navigations: {\n${navLines.join('\n')}\n      };`,
    );
    lines.push(`      readonly entityActions: ${formatOpMap(entityActions)};`);
    lines.push(`      readonly collectionActions: ${formatOpMap(collectionActions)};`);
    lines.push(`      readonly entityFunctions: ${formatOpMap(entityFunctions)};`);
    lines.push(`      readonly collectionFunctions: ${formatOpMap(collectionFunctions)};`);
    lines.push('    };');
    entityModelBlocks.push(lines.join('\n'));
  }

  // Unbound operations in ServiceModel
  const buildUnboundMapBlock = (
    imports: Readonly<Record<string, string>>,
    shortMap: ReadonlyMap<string, readonly RuntimeOperationDef[]>,
    qualMap: ReadonlyMap<string, readonly RuntimeOperationDef[]>,
  ): string => {
    const impNames = getSortedKeys(imports);
    if (impNames.length === 0) {
      return '{}';
    }
    const entries: string[] = [];
    for (let i = 0; i < impNames.length; i++) {
      const impName = impNames[i]!;
      const target = imports[impName]!;
      const matches = target.includes('.') ? qualMap.get(target) : shortMap.get(target);
      if (!matches || matches.length === 0) {
        continue;
      }
      entries.push(
        `    readonly ${formatTypeMemberKey(impName)}: ${formatOperationOverloads(matches, 'Unbound')};`,
      );
    }
    return entries.length === 0 ? '{}' : `{\n${entries.join('\n')}\n  }`;
  };

  const unboundActionsBlock = buildUnboundMapBlock(
    runtime.actionImports,
    opIndex.unboundActionsByShort,
    opIndex.unboundActionsByQualified,
  );
  const unboundFunctionsBlock = buildUnboundMapBlock(
    runtime.functionImports,
    opIndex.unboundFunctionsByShort,
    opIndex.unboundFunctionsByQualified,
  );

  if (opParamsBlocks.length > 0) {
    sections.push(opParamsBlocks.join('\n\n'));
  }

  const entitySetKeys = getSortedKeys(runtime.entitySets);
  const entitySetsLines = entitySetKeys.map(
    (s) => `    readonly ${formatTypeMemberKey(s)}: ${quoteString(runtime.entitySets[s]!.entityType)};`,
  );

  const singletonKeys = getSortedKeys(runtime.singletons);
  const singletonsLines = singletonKeys.map(
    (s) => `    readonly ${formatTypeMemberKey(s)}: ${quoteString(runtime.singletons[s]!.entityType)};`,
  );

  const enumModelLines = enumKeys.map(
    (k) => `    readonly ${formatTypeMemberKey(k)}: typeof ${enumValueConstNames.get(k)!};`,
  );

  const complexModelLines = complexKeys.map(
    (k) => `    readonly ${formatTypeMemberKey(k)}: ${complexOutputNames.get(k)!};`,
  );

  const modelLines: string[] = [];
  modelLines.push(`export interface ${modelInterfaceName} {`);
  modelLines.push(
    entityModelBlocks.length === 0
      ? '  readonly entities: {};'
      : `  readonly entities: {\n${entityModelBlocks.join('\n')}\n  };`,
  );
  modelLines.push(
    entitySetsLines.length === 0
      ? '  readonly entitySets: {};'
      : `  readonly entitySets: {\n${entitySetsLines.join('\n')}\n  };`,
  );
  modelLines.push(
    singletonsLines.length === 0
      ? '  readonly singletons: {};'
      : `  readonly singletons: {\n${singletonsLines.join('\n')}\n  };`,
  );
  modelLines.push(`  readonly unboundActions: ${unboundActionsBlock};`);
  modelLines.push(`  readonly unboundFunctions: ${unboundFunctionsBlock};`);
  modelLines.push(
    enumModelLines.length === 0
      ? '  readonly enums: {};'
      : `  readonly enums: {\n${enumModelLines.join('\n')}\n  };`,
  );
  modelLines.push(
    complexModelLines.length === 0
      ? '  readonly complexTypes: {};'
      : `  readonly complexTypes: {\n${complexModelLines.join('\n')}\n  };`,
  );
  modelLines.push('}');
  sections.push(modelLines.join('\n'));

  const runtimeLiteral = serializeRuntimeSchemaLiteral(runtime);
  sections.push(
    [
      `export const ${schemaExportName}: TypedSchema<${modelInterfaceName}> = createSchema<${modelInterfaceName}>(${runtimeLiteral});`,
      '',
      `export const schema: TypedSchema<${modelInterfaceName}> = ${schemaExportName};`,
    ].join('\n'),
  );

  // Assemble deterministic sorted import block
  const sortedTypeImports = Array.from(usedSchemaTypes).sort(compareAscii);
  const importBlock = [
    '// Auto-generated by @mkja/o-data CSDL compiler. Do not edit manually.',
    'import {',
    '  createSchema,',
    ...sortedTypeImports.map((t) => `  type ${t},`),
    "} from '@mkja/o-data/schema';",
  ].join('\n');

  return `${importBlock}\n\n${sections.join('\n\n')}\n`;
}
