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

function sanitizeIdentifierPart(raw: string, fallback = 'Item'): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_$]+/g, '_').replace(/^_+|_+$/g, '');
  if (!cleaned) {
    return fallback;
  }
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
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
  return /^[0-9]/.test(joined) ? `_${joined}` : joined;
}

function sanitizeNamespaceSnake(ns: string): string {
  const normalized = ns
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!normalized) {
    return 'odata';
  }
  return /^[0-9]/.test(normalized) ? `_${normalized}` : normalized;
}

function formatTypeMemberKey(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function formatObjectLiteralKey(name: string): string {
  if (name === '__proto__') {
    return '["__proto__"]';
  }
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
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
): Record<string, TypeRef> {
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
  for (const item of chain) {
    assignOwnProperties(out, item.properties);
  }
  return out;
}

function resolveBoundOpsForEntity(
  entityKey: string,
  runtime: RuntimeSchema,
): {
  readonly entityActions: ReadonlyMap<string, readonly RuntimeOperationDef[]>;
  readonly collectionActions: ReadonlyMap<string, readonly RuntimeOperationDef[]>;
  readonly entityFunctions: ReadonlyMap<string, readonly RuntimeOperationDef[]>;
  readonly collectionFunctions: ReadonlyMap<string, readonly RuntimeOperationDef[]>;
} {
  const index = getSchemaIndex(runtime);

  const collectForKind = (
    ops: readonly RuntimeOperationDef[],
    isCollection: boolean,
  ): ReadonlyMap<string, readonly RuntimeOperationDef[]> => {
    const result = new Map<string, RuntimeOperationDef[]>();
    const shadowedNames = new Set<string>();
    const visitedEntities = new Set<string>();

    let currKey: string | undefined = entityKey;
    while (currKey && !visitedEntities.has(currKey)) {
      visitedEntities.add(currKey);
      const seenAtThisLevel = new Set<string>();

      for (const op of ops) {
        if (!op.isBound || Boolean(op.bindingCollection) !== isCollection || !op.bindingEntityType) {
          continue;
        }
        const resolvedBinding = index.getEntityType(op.bindingEntityType)?.name ?? op.bindingEntityType;
        if (resolvedBinding !== currKey) {
          continue;
        }
        if (shadowedNames.has(op.name)) {
          continue;
        }
        seenAtThisLevel.add(op.name);
        const list = result.get(op.name);
        if (list) {
          list.push(op);
        } else {
          result.set(op.name, [op]);
        }
      }

      for (const opName of seenAtThisLevel) {
        shadowedNames.add(opName);
      }

      const def: RuntimeEntityTypeDef | undefined = runtime.entityTypes[currKey];
      currKey = def?.baseType
        ? (index.getEntityType(def.baseType)?.name ?? def.baseType)
        : undefined;
    }

    return result;
  };

  return {
    entityActions: collectForKind(runtime.actions, false),
    collectionActions: collectForKind(runtime.actions, true),
    entityFunctions: collectForKind(runtime.functions, false),
    collectionFunctions: collectForKind(runtime.functions, true),
  };
}

function matchesImportTarget(
  op: RuntimeOperationDef,
  importTarget: string,
  runtime: RuntimeSchema,
): boolean {
  if (!importTarget.includes('.')) {
    return op.name === importTarget;
  }
  const opNs = op.namespace ?? runtime.namespace;
  if (opNs && `${opNs}.${op.name}` === importTarget) {
    return true;
  }
  if (runtime.alias && `${runtime.alias}.${op.name}` === importTarget) {
    return true;
  }
  return op.name === importTarget;
}

// ============================================================================
// RuntimeSchema Literal Serializer
// ============================================================================

function serializeTypeRefLiteral(ref: TypeRef): string {
  const parts: string[] = [`kind: ${JSON.stringify(ref.kind)}`];
  if (ref.kind === 'primitive') {
    parts.push(`type: ${JSON.stringify(ref.type)}`);
  } else {
    parts.push(`target: ${JSON.stringify(ref.target)}`);
  }
  if (ref.nullable === true) {
    parts.push('nullable: true');
  }
  if (ref.collection === true) {
    parts.push('collection: true');
  }
  return `{ ${parts.join(', ')} }`;
}

function serializeRuntimeSchemaLiteral(runtime: RuntimeSchema): string {
  const lines: string[] = ['{'];
  lines.push(`  namespace: ${JSON.stringify(runtime.namespace)},`);
  if (runtime.alias !== undefined) {
    lines.push(`  alias: ${JSON.stringify(runtime.alias)},`);
  }

  // enums
  const enumKeys = Object.keys(runtime.enums).sort(compareAscii);
  if (enumKeys.length === 0) {
    lines.push('  enums: {},');
  } else {
    lines.push('  enums: {');
    for (const enumKey of enumKeys) {
      const def = runtime.enums[enumKey]!;
      const members = Object.keys(def.members)
        .sort(compareAscii)
        .map((m) => `${formatObjectLiteralKey(m)}: ${def.members[m]!}`)
        .join(', ');
      const nsPart = def.namespace !== undefined ? `, namespace: ${JSON.stringify(def.namespace)}` : '';
      lines.push(
        `    ${formatObjectLiteralKey(enumKey)}: { isFlags: ${def.isFlags}, members: { ${members} }${nsPart} },`,
      );
    }
    lines.push('  },');
  }

  // complexTypes
  const complexKeys = Object.keys(runtime.complexTypes).sort(compareAscii);
  if (complexKeys.length === 0) {
    lines.push('  complexTypes: {},');
  } else {
    lines.push('  complexTypes: {');
    for (const ctKey of complexKeys) {
      const def = runtime.complexTypes[ctKey]!;
      lines.push(`    ${formatObjectLiteralKey(ctKey)}: {`);
      if (def.baseType !== undefined) {
        lines.push(`      baseType: ${JSON.stringify(def.baseType)},`);
      }
      const propKeys = Object.keys(def.properties).sort(compareAscii);
      if (propKeys.length === 0) {
        lines.push('      properties: {},');
      } else {
        lines.push('      properties: {');
        for (const p of propKeys) {
          lines.push(
            `        ${formatObjectLiteralKey(p)}: ${serializeTypeRefLiteral(def.properties[p]!)},`,
          );
        }
        lines.push('      },');
      }
      if (def.navigations && Object.keys(def.navigations).length > 0) {
        lines.push('      navigations: {');
        for (const n of Object.keys(def.navigations).sort(compareAscii)) {
          const nav = def.navigations[n]!;
          const nullPart = nav.nullable === true ? ', nullable: true' : '';
          lines.push(
            `        ${formatObjectLiteralKey(n)}: { target: ${JSON.stringify(nav.target)}, collection: ${nav.collection}${nullPart} },`,
          );
        }
        lines.push('      },');
      }
      lines.push('    },');
    }
    lines.push('  },');
  }

  // entityTypes
  const entityKeys = Object.keys(runtime.entityTypes).sort(compareAscii);
  if (entityKeys.length === 0) {
    lines.push('  entityTypes: {},');
  } else {
    lines.push('  entityTypes: {');
    for (const etKey of entityKeys) {
      const def = runtime.entityTypes[etKey]!;
      lines.push(`    ${formatObjectLiteralKey(etKey)}: {`);
      if (def.baseType !== undefined) {
        lines.push(`      baseType: ${JSON.stringify(def.baseType)},`);
      }
      if (def.abstract === true) {
        lines.push('      abstract: true,');
      }
      if (def.keys.length === 0) {
        lines.push('      keys: [],');
      } else {
        const keyItems = def.keys
          .map((k) => `{ name: ${JSON.stringify(k.name)}, type: ${serializeTypeRefLiteral(k.type)} }`)
          .join(', ');
        lines.push(`      keys: [${keyItems}],`);
      }
      const propKeys = Object.keys(def.properties).sort(compareAscii);
      if (propKeys.length === 0) {
        lines.push('      properties: {},');
      } else {
        lines.push('      properties: {');
        for (const p of propKeys) {
          lines.push(
            `        ${formatObjectLiteralKey(p)}: ${serializeTypeRefLiteral(def.properties[p]!)},`,
          );
        }
        lines.push('      },');
      }
      const navKeys = Object.keys(def.navigations).sort(compareAscii);
      if (navKeys.length === 0) {
        lines.push('      navigations: {},');
      } else {
        lines.push('      navigations: {');
        for (const n of navKeys) {
          const nav = def.navigations[n]!;
          const nullPart = nav.nullable === true ? ', nullable: true' : '';
          lines.push(
            `        ${formatObjectLiteralKey(n)}: { target: ${JSON.stringify(nav.target)}, collection: ${nav.collection}${nullPart} },`,
          );
        }
        lines.push('      },');
      }
      lines.push('    },');
    }
    lines.push('  },');
  }

  // entitySets
  const setKeys = Object.keys(runtime.entitySets).sort(compareAscii);
  if (setKeys.length === 0) {
    lines.push('  entitySets: {},');
  } else {
    lines.push('  entitySets: {');
    for (const setKey of setKeys) {
      const def = runtime.entitySets[setKey]!;
      const bindings = def.navigationBindings
        ? Object.keys(def.navigationBindings).sort(compareAscii)
        : [];
      if (bindings.length === 0) {
        lines.push(
          `    ${formatObjectLiteralKey(setKey)}: { entityType: ${JSON.stringify(def.entityType)} },`,
        );
      } else {
        const bindingItems = bindings
          .map(
            (b) => `${formatObjectLiteralKey(b)}: ${JSON.stringify(def.navigationBindings![b]!)}`,
          )
          .join(', ');
        lines.push(
          `    ${formatObjectLiteralKey(setKey)}: { entityType: ${JSON.stringify(def.entityType)}, navigationBindings: { ${bindingItems} } },`,
        );
      }
    }
    lines.push('  },');
  }

  // singletons
  const singletonKeys = Object.keys(runtime.singletons).sort(compareAscii);
  if (singletonKeys.length === 0) {
    lines.push('  singletons: {},');
  } else {
    lines.push('  singletons: {');
    for (const sKey of singletonKeys) {
      const def = runtime.singletons[sKey]!;
      const bindings = def.navigationBindings
        ? Object.keys(def.navigationBindings).sort(compareAscii)
        : [];
      if (bindings.length === 0) {
        lines.push(
          `    ${formatObjectLiteralKey(sKey)}: { entityType: ${JSON.stringify(def.entityType)} },`,
        );
      } else {
        const bindingItems = bindings
          .map(
            (b) => `${formatObjectLiteralKey(b)}: ${JSON.stringify(def.navigationBindings![b]!)}`,
          )
          .join(', ');
        lines.push(
          `    ${formatObjectLiteralKey(sKey)}: { entityType: ${JSON.stringify(def.entityType)}, navigationBindings: { ${bindingItems} } },`,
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
    for (const op of ops) {
      lines.push('    {');
      lines.push(`      kind: ${JSON.stringify(op.kind)},`);
      lines.push(`      name: ${JSON.stringify(op.name)},`);
      if (op.namespace !== undefined) {
        lines.push(`      namespace: ${JSON.stringify(op.namespace)},`);
      }
      lines.push(`      isBound: ${op.isBound},`);
      if (op.bindingParameterName !== undefined) {
        lines.push(`      bindingParameterName: ${JSON.stringify(op.bindingParameterName)},`);
      }
      if (op.bindingEntityType !== undefined) {
        lines.push(`      bindingEntityType: ${JSON.stringify(op.bindingEntityType)},`);
      }
      if (op.bindingCollection !== undefined) {
        lines.push(`      bindingCollection: ${op.bindingCollection},`);
      }
      const paramKeys = Object.keys(op.parameters).sort(compareAscii);
      if (paramKeys.length === 0) {
        lines.push('      parameters: {},');
      } else {
        lines.push('      parameters: {');
        for (const p of paramKeys) {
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
    const keys = Object.keys(imports).sort(compareAscii);
    if (keys.length === 0) {
      lines.push(`  ${fieldName}: {},`);
      return;
    }
    lines.push(`  ${fieldName}: {`);
    for (const k of keys) {
      lines.push(`    ${formatObjectLiteralKey(k)}: ${JSON.stringify(imports[k]!)},`);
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

  const safeNamespace = sanitizeNamespaceSnake(runtime.namespace);
  const schemaExportName = `${safeNamespace}_schema`;

  const reserved = new Set(RESERVED_IDENTIFIERS);
  reserved.add(schemaExportName);
  const allocator = new IdentifierAllocator(reserved);

  const modelInterfaceName = allocator.allocate(
    `${toPascalCaseIdentifier(runtime.namespace, 'OData')}ServiceModel`,
  );

  // Allocate identifiers for enums, complexTypes, and entityTypes in deterministic order.
  const enumKeys = Object.keys(runtime.enums).sort(compareAscii);
  const complexKeys = Object.keys(runtime.complexTypes).sort(compareAscii);
  const entityKeys = Object.keys(runtime.entityTypes).sort(compareAscii);

  const enumValueConstNames = new Map<string, string>();
  const enumOutputTypeNames = new Map<string, string>();
  const enumInputTypeNames = new Map<string, string>();
  for (const key of enumKeys) {
    const baseName = toPascalCaseIdentifier(key, 'Enum');
    const constName = allocator.allocate(baseName);
    enumValueConstNames.set(key, constName);
    // Value + Type share the same clean symbol name for the enum's output union/type.
    enumOutputTypeNames.set(key, constName);
    enumInputTypeNames.set(key, allocator.allocate(`${constName}Input`));
  }

  const complexOutputNames = new Map<string, string>();
  const complexInputNames = new Map<string, string>();
  for (const key of complexKeys) {
    const outName = allocator.allocate(toPascalCaseIdentifier(key, 'Complex'));
    const inName = allocator.allocate(`${outName}Input`);
    complexOutputNames.set(key, outName);
    complexInputNames.set(key, inName);
  }

  const entityOutputNames = new Map<string, string>();
  const entityInputNames = new Map<string, string>();
  for (const key of entityKeys) {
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
          const refType = `EntityParamRef<${JSON.stringify(ref.target)}, ${keyType}, ${inputName}>`;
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
    const paramEntries = Object.keys(op.parameters).sort(compareAscii);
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

    const fields = paramEntries.map((paramName) => {
      const paramRef = op.parameters[paramName]!;
      const opt = paramRef.nullable === true ? '?' : '';
      return `  readonly ${formatTypeMemberKey(paramName)}${opt}: ${mapRefInput(paramRef, 'param')};`;
    });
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
    return ops.map((op) => formatOperationModel(op, ownerPrefix)).join(' | ');
  };

  // --------------------------------------------------------------------------
  // Build TypeScript sections
  // --------------------------------------------------------------------------

  const sections: string[] = [];

  // 1. Enums
  if (enumKeys.length > 0) {
    const enumLines: string[] = [];
    for (const enumKey of enumKeys) {
      const def = runtime.enums[enumKey]!;
      const constName = enumValueConstNames.get(enumKey)!;
      const outTypeName = enumOutputTypeNames.get(enumKey)!;
      const inTypeName = enumInputTypeNames.get(enumKey)!;
      const memberNames = Object.keys(def.members).sort(compareAscii);

      enumLines.push(`export const ${constName} = {`);
      for (const m of memberNames) {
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
    for (const ctKey of complexKeys) {
      const flatProps = collectFlattenedProperties<RuntimeComplexTypeDef>(ctKey, runtime.complexTypes);
      const outName = complexOutputNames.get(ctKey)!;
      const inName = complexInputNames.get(ctKey)!;
      const propNames = Object.keys(flatProps).sort(compareAscii);

      if (propNames.length === 0) {
        complexLines.push(`export interface ${outName} {}`);
        complexLines.push(`export interface ${inName} {}`);
      } else {
        const outFields = propNames.map(
          (p) => `  readonly ${formatTypeMemberKey(p)}: ${mapRefOutput(flatProps[p]!)};`,
        );
        const inFields = propNames.map(
          (p) =>
            `  readonly ${formatTypeMemberKey(p)}: ${mapRefInput(flatProps[p]!, 'property')};`,
        );
        complexLines.push(`export interface ${outName} {\n${outFields.join('\n')}\n}`);
        complexLines.push(`export interface ${inName} {\n${inFields.join('\n')}\n}`);
      }
    }
    sections.push(complexLines.join('\n\n'));
  }

  // 3. EntityTypes (flattened output + input interfaces)
  if (entityKeys.length > 0) {
    const entityLines: string[] = [];
    for (const etKey of entityKeys) {
      const flatProps = collectFlattenedProperties<RuntimeEntityTypeDef>(etKey, runtime.entityTypes);
      const outName = entityOutputNames.get(etKey)!;
      const inName = entityInputNames.get(etKey)!;
      const propNames = Object.keys(flatProps).sort(compareAscii);

      if (propNames.length === 0) {
        entityLines.push(`export interface ${outName} {}`);
        entityLines.push(`export interface ${inName} {}`);
      } else {
        const outFields = propNames.map(
          (p) => `  readonly ${formatTypeMemberKey(p)}: ${mapRefOutput(flatProps[p]!)};`,
        );
        const inFields = propNames.map(
          (p) =>
            `  readonly ${formatTypeMemberKey(p)}: ${mapRefInput(flatProps[p]!, 'property')};`,
        );
        entityLines.push(`export interface ${outName} {\n${outFields.join('\n')}\n}`);
        entityLines.push(`export interface ${inName} {\n${inFields.join('\n')}\n}`);
      }
    }
    sections.push(entityLines.join('\n\n'));
  }

  // 4. Build EntityModel blocks & ServiceModel interface
  const entityModelBlocks: string[] = [];
  for (const etKey of entityKeys) {
    const resolved = index.getEntityType(etKey)!;
    const flatProps = collectFlattenedProperties<RuntimeEntityTypeDef>(etKey, runtime.entityTypes);
    const outName = entityOutputNames.get(etKey)!;
    const inName = entityInputNames.get(etKey)!;
    const propNames = Object.keys(flatProps).sort(compareAscii);
    const navNames = Object.keys(resolved.navigations).sort(compareAscii);
    const boundOps = resolveBoundOpsForEntity(etKey, runtime);

    const filterPropsLines = propNames.map((p) => {
      usedSchemaTypes.add('FilterPropDescriptor');
      const ref = flatProps[p]!;
      const kind = getFilterPropKind(ref);
      const inputBase = mapFilterInputBase(ref);
      const nullableLiteral = ref.nullable === true ? 'true' : 'false';
      return `        readonly ${formatTypeMemberKey(p)}: FilterPropDescriptor<'${kind}', ${inputBase}, ${nullableLiteral}>;`;
    });

    const keyEntries = resolved.keys.map(
      (k) => `readonly ${formatTypeMemberKey(k.name)}: ${getKeyScalarType(k.type)}`,
    );
    const keysLiteral = keyEntries.length === 0 ? '{}' : `{ ${keyEntries.join('; ')} }`;
    const singleKeyLiteral =
      resolved.keys.length === 1 ? getKeyScalarType(resolved.keys[0]!.type) : 'never';

    const navLines = navNames.map((n) => {
      const nav = resolved.navigations[n]!;
      const nullableBool = nav.nullable === true ? 'true' : 'false';
      return `        readonly ${formatTypeMemberKey(n)}: {\n          readonly target: ${JSON.stringify(nav.target)};\n          readonly collection: ${nav.collection};\n          readonly nullable: ${nullableBool};\n        };`;
    });

    const formatOpMap = (map: ReadonlyMap<string, readonly RuntimeOperationDef[]>): string => {
      const names = Array.from(map.keys()).sort(compareAscii);
      if (names.length === 0) {
        return '{}';
      }
      const lines = names.map(
        (opName) =>
          `        readonly ${formatTypeMemberKey(opName)}: ${formatOperationOverloads(map.get(opName)!, outName)};`,
      );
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
    lines.push(`      readonly entityActions: ${formatOpMap(boundOps.entityActions)};`);
    lines.push(`      readonly collectionActions: ${formatOpMap(boundOps.collectionActions)};`);
    lines.push(`      readonly entityFunctions: ${formatOpMap(boundOps.entityFunctions)};`);
    lines.push(`      readonly collectionFunctions: ${formatOpMap(boundOps.collectionFunctions)};`);
    lines.push('    };');
    entityModelBlocks.push(lines.join('\n'));
  }

  // Unbound operations in ServiceModel
  const buildUnboundMapBlock = (
    imports: Readonly<Record<string, string>>,
    ops: readonly RuntimeOperationDef[],
  ): string => {
    const impNames = Object.keys(imports).sort(compareAscii);
    if (impNames.length === 0) {
      return '{}';
    }
    const entries: string[] = [];
    for (const impName of impNames) {
      const target = imports[impName]!;
      const matches = ops.filter((op) => !op.isBound && matchesImportTarget(op, target, runtime));
      if (matches.length === 0) {
        continue;
      }
      entries.push(
        `    readonly ${formatTypeMemberKey(impName)}: ${formatOperationOverloads(matches, 'Unbound')};`,
      );
    }
    return entries.length === 0 ? '{}' : `{\n${entries.join('\n')}\n  }`;
  };

  const unboundActionsBlock = buildUnboundMapBlock(runtime.actionImports, runtime.actions);
  const unboundFunctionsBlock = buildUnboundMapBlock(runtime.functionImports, runtime.functions);

  if (opParamsBlocks.length > 0) {
    sections.push(opParamsBlocks.join('\n\n'));
  }

  const entitySetsLines = Object.keys(runtime.entitySets)
    .sort(compareAscii)
    .map(
      (s) =>
        `    readonly ${formatTypeMemberKey(s)}: ${JSON.stringify(runtime.entitySets[s]!.entityType)};`,
    );

  const singletonsLines = Object.keys(runtime.singletons)
    .sort(compareAscii)
    .map(
      (s) =>
        `    readonly ${formatTypeMemberKey(s)}: ${JSON.stringify(runtime.singletons[s]!.entityType)};`,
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
