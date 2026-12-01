import { setOwnProperty } from './config.js';
import type {
  EdmPrimitiveName,
  RuntimeKeyRef,
  RuntimeNavigationDef,
  TypeRef,
} from '../schema/types.js';

// ============================================================================
// Raw CSDL IR Types (Pass 1 & Pass 2)
// ============================================================================

export interface CsdlSchemaInfo {
  readonly namespace: string;
  readonly alias?: string;
}

export interface CsdlEnumDef {
  readonly name: string;
  readonly namespace: string;
  readonly fqn: string;
  readonly isFlags: boolean;
  readonly members: Readonly<Record<string, number>>;
}

export interface CsdlComplexTypeDef {
  readonly name: string;
  readonly namespace: string;
  readonly fqn: string;
  readonly baseType?: string;
  readonly properties: Readonly<Record<string, TypeRef>>;
  readonly navigations: Readonly<Record<string, RuntimeNavigationDef>>;
}

export interface CsdlEntityTypeDef {
  readonly name: string;
  readonly namespace: string;
  readonly fqn: string;
  readonly baseType?: string;
  readonly abstract: boolean;
  readonly keys: readonly RuntimeKeyRef[];
  readonly properties: Readonly<Record<string, TypeRef>>;
  readonly navigations: Readonly<Record<string, RuntimeNavigationDef>>;
}

export interface CsdlEntitySetDef {
  readonly name: string;
  readonly entityType: string;
  readonly navigationBindings: Readonly<Record<string, string>>;
}

export interface CsdlSingletonDef {
  readonly name: string;
  readonly entityType: string;
  readonly navigationBindings: Readonly<Record<string, string>>;
}

export interface CsdlOperationDef {
  readonly kind: 'action' | 'function';
  readonly name: string;
  readonly namespace: string;
  readonly fqn: string;
  readonly isBound: boolean;
  readonly bindingParameterName?: string;
  readonly bindingEntityType?: string;
  readonly bindingCollection: boolean;
  readonly parameters: Readonly<Record<string, TypeRef>>;
  readonly returnType?: TypeRef;
}

/**
 * Metadata preserved by Pass 2 (`filterCsdlModel`) when an ancestor type or
 * explicitly excluded type is removed so Pass 3 (`finalizeCsdlModel`) can close
 * inheritance chains and distinguish excluded types from truly dangling refs.
 */
export interface CsdlDroppedAncestors {
  readonly entityTypes: Readonly<Record<string, CsdlEntityTypeDef>>;
  readonly complexTypes: Readonly<Record<string, CsdlComplexTypeDef>>;
  readonly operations: readonly CsdlOperationDef[];
  readonly excludedComplexTypes?: ReadonlySet<string>;
  readonly excludedEnums?: ReadonlySet<string>;
}

export interface CsdlModel {
  readonly namespace: string;
  readonly alias?: string;
  readonly schemas: readonly CsdlSchemaInfo[];
  readonly enums: Readonly<Record<string, CsdlEnumDef>>;
  readonly complexTypes: Readonly<Record<string, CsdlComplexTypeDef>>;
  readonly entityTypes: Readonly<Record<string, CsdlEntityTypeDef>>;
  readonly entitySets: Readonly<Record<string, CsdlEntitySetDef>>;
  readonly singletons: Readonly<Record<string, CsdlSingletonDef>>;
  readonly actions: readonly CsdlOperationDef[];
  readonly functions: readonly CsdlOperationDef[];
  readonly actionImports: Readonly<Record<string, string>>;
  readonly functionImports: Readonly<Record<string, string>>;
  readonly droppedAncestors?: CsdlDroppedAncestors;
}

// ============================================================================
// Constants & Type Resolution Helpers
// ============================================================================

const EDM_PRIMITIVE_NAMES: ReadonlySet<string> = new Set<EdmPrimitiveName>([
  'Edm.String',
  'Edm.Boolean',
  'Edm.Byte',
  'Edm.SByte',
  'Edm.Int16',
  'Edm.Int32',
  'Edm.Int64',
  'Edm.Single',
  'Edm.Double',
  'Edm.Decimal',
  'Edm.Date',
  'Edm.DateTimeOffset',
  'Edm.TimeOfDay',
  'Edm.Duration',
  'Edm.Guid',
  'Edm.Binary',
  'Edm.Stream',
  'Edm.Geography',
  'Edm.GeographyPoint',
  'Edm.GeographyLineString',
  'Edm.GeographyPolygon',
  'Edm.GeographyMultiPoint',
  'Edm.GeographyMultiLineString',
  'Edm.GeographyMultiPolygon',
  'Edm.GeographyCollection',
  'Edm.Geometry',
  'Edm.GeometryPoint',
  'Edm.GeometryLineString',
  'Edm.GeometryPolygon',
  'Edm.GeometryMultiPoint',
  'Edm.GeometryMultiLineString',
  'Edm.GeometryMultiPolygon',
  'Edm.GeometryCollection',
  'Edm.Untyped',
]);

function resolveFqn(
  rawName: string,
  currentNamespace: string,
  aliasToNamespace: ReadonlyMap<string, string>,
): string {
  const trimmed = rawName.trim();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot === -1) {
    return currentNamespace ? `${currentNamespace}.${trimmed}` : trimmed;
  }
  const qualifier = trimmed.slice(0, lastDot);
  const shortName = trimmed.slice(lastDot + 1);
  if (qualifier === 'Edm') {
    return `Edm.${shortName}`;
  }
  const resolvedNs = aliasToNamespace.get(qualifier);
  if (resolvedNs !== undefined) {
    return `${resolvedNs}.${shortName}`;
  }
  return trimmed;
}

function parseNavigationTargetContainer(rawTarget: string): string {
  const len = rawTarget.length;
  if (len > 0 && rawTarget.charCodeAt(0) > 32 && rawTarget.charCodeAt(len - 1) > 32) {
    if (rawTarget.indexOf('/') === -1 && rawTarget.indexOf('.') === -1) {
      return rawTarget;
    }
  }
  const trimmed = rawTarget.trim();
  const slashIdx = trimmed.lastIndexOf('/');
  const afterSlash = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : trimmed;
  const dotIdx = afterSlash.lastIndexOf('.');
  return dotIdx >= 0 ? afterSlash.slice(dotIdx + 1) : afterSlash;
}

// ============================================================================
// Single-Pass Validating Streaming XML Scanner
// ============================================================================

function computeLineCol(xml: string, pos: number): { readonly line: number; readonly col: number } {
  let line = 1;
  let lastLineStart = 0;
  for (let i = 0; i < pos; i++) {
    const ch = xml.charCodeAt(i);
    if (ch === 10) {
      line += 1;
      lastLineStart = i + 1;
    } else if (ch === 13) {
      if (xml.charCodeAt(i + 1) === 10) {
        i += 1;
      }
      line += 1;
      lastLineStart = i + 1;
    }
  }
  return { line, col: pos - lastLineStart + 1 };
}

function failXml(xml: string, pos: number, msg: string): never {
  const { line, col } = computeLineCol(xml, pos);
  throw new Error(`Invalid CSDL XML at line ${line}:${col}: ${msg}`);
}

function isXmlWhitespace(ch: number): boolean {
  return ch === 32 || ch === 9 || ch === 10 || ch === 13;
}

function isNameStartChar(ch: number): boolean {
  return (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    ch === 95 ||
    ch === 58 ||
    ch >= 192
  );
}

function isNameChar(ch: number): boolean {
  return (
    (ch >= 65 && ch <= 90) ||
    (ch >= 97 && ch <= 122) ||
    (ch >= 48 && ch <= 57) ||
    ch === 95 ||
    ch === 45 ||
    ch === 46 ||
    ch === 58 ||
    ch >= 183
  );
}

function decodeXmlEntities(raw: string, xml: string, attrPos: number): string {
  if (raw.indexOf('&') === -1) {
    return raw;
  }
  let out = '';
  let last = 0;
  let ampIdx = raw.indexOf('&');
  while (ampIdx !== -1) {
    out += raw.slice(last, ampIdx);
    const semiIdx = raw.indexOf(';', ampIdx + 1);
    if (semiIdx === -1) {
      failXml(xml, attrPos + ampIdx, 'Unterminated XML entity reference.');
    }
    const entity = raw.slice(ampIdx + 1, semiIdx);
    if (entity === 'amp') {
      out += '&';
    } else if (entity === 'lt') {
      out += '<';
    } else if (entity === 'gt') {
      out += '>';
    } else if (entity === 'quot') {
      out += '"';
    } else if (entity === 'apos') {
      out += "'";
    } else if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
        failXml(xml, attrPos + ampIdx, `Invalid hex character reference "&${entity};".`);
      }
      out += String.fromCodePoint(code);
    } else if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) {
        failXml(xml, attrPos + ampIdx, `Invalid decimal character reference "&${entity};".`);
      }
      out += String.fromCodePoint(code);
    } else {
      out += `&${entity};`;
    }
    last = semiIdx + 1;
    ampIdx = raw.indexOf('&', last);
  }
  out += raw.slice(last);
  return out;
}

function trimAttrValue(raw: string): string {
  const len = raw.length;
  if (len === 0) {
    return raw;
  }
  if (raw.charCodeAt(0) <= 32 || raw.charCodeAt(len - 1) <= 32) {
    return raw.trim();
  }
  return raw;
}

function stripTagPrefix(fullName: string): string {
  const colonIdx = fullName.lastIndexOf(':');
  return colonIdx >= 0 ? fullName.slice(colonIdx + 1) : fullName;
}

// Reused module-level scratch buffers for duplicate attribute name checks (zero per-tag allocations).
const ATTR_NAME_SCRATCH: string[] = new Array<string>(32);
const ATTR_START_SCRATCH = new Int32Array(32);
const ATTR_LEN_SCRATCH = new Int32Array(32);

function slicesEqual(xml: string, s1: number, s2: number, len: number): boolean {
  for (let i = 0; i < len; i++) {
    if (xml.charCodeAt(s1 + i) !== xml.charCodeAt(s2 + i)) {
      return false;
    }
  }
  return true;
}

// Shared immutable primitive TypeRef singletons (eliminates 50k+ allocations on large CSDL docs).
const PRIM_NULLABLE_TRUE = new Map<EdmPrimitiveName, TypeRef>();
const PRIM_NULLABLE_FALSE = new Map<EdmPrimitiveName, TypeRef>();
const PRIM_COLLECTION = new Map<EdmPrimitiveName, TypeRef>();

for (const edm of EDM_PRIMITIVE_NAMES) {
  const name = edm as EdmPrimitiveName;
  PRIM_NULLABLE_TRUE.set(name, Object.freeze({ kind: 'primitive', type: name, nullable: true }));
  PRIM_NULLABLE_FALSE.set(name, Object.freeze({ kind: 'primitive', type: name, nullable: false }));
  PRIM_COLLECTION.set(
    name,
    Object.freeze({ kind: 'primitive', type: name, nullable: false, collection: true }),
  );
}

// ============================================================================
// Deferred Resolution Records (Single-Pass Scan -> Post-Scan Fixup)
// ============================================================================

type MutableNonPrimitiveTypeRef = {
  kind: 'enum' | 'complex' | 'entity';
  target: string;
  nullable: boolean;
  collection?: boolean;
};

type MutableNavDef = { target: string; readonly collection: boolean; readonly nullable: boolean };

interface PendingEntityKeysEntry {
  readonly entityDef: CsdlEntityTypeDef & { keys: RuntimeKeyRef[] };
  readonly keyNames: string[];
}

function makeRawTypeRef(
  rawType: string,
  nullableAttr: string | undefined,
  namespace: string,
  pendingTypeRefObjs: MutableNonPrimitiveTypeRef[],
  pendingTypeRefRaws: string[],
  pendingTypeRefNs: string[],
): TypeRef {
  const trimmed = trimAttrValue(rawType);
  let collection = false;
  let inner = trimmed;
  if (trimmed.charCodeAt(0) === 67 /* 'C' */ && trimmed.startsWith('Collection(') && trimmed.endsWith(')')) {
    collection = true;
    inner = trimAttrValue(trimmed.slice(11, -1));
  }
  const nullable = collection ? false : nullableAttr !== 'false';

  if (inner.charCodeAt(0) === 69 /* 'E' */ && inner.startsWith('Edm.')) {
    const edmType: EdmPrimitiveName = EDM_PRIMITIVE_NAMES.has(inner)
      ? (inner as EdmPrimitiveName)
      : 'Edm.Untyped';
    if (collection) {
      return PRIM_COLLECTION.get(edmType)!;
    }
    return (nullable ? PRIM_NULLABLE_TRUE : PRIM_NULLABLE_FALSE).get(edmType)!;
  }

  const ref: MutableNonPrimitiveTypeRef = collection
    ? { kind: 'complex', target: inner, nullable, collection: true }
    : { kind: 'complex', target: inner, nullable };
  pendingTypeRefObjs.push(ref);
  pendingTypeRefRaws.push(inner);
  pendingTypeRefNs.push(namespace);
  return ref as TypeRef;
}

// ============================================================================
// Pass 1: CSDL XML -> Raw CsdlModel
// ============================================================================

const enum ContainerKind {
  None = 0,
  Edmx = 1,
  Reference = 2,
  DataServices = 3,
  Schema = 4,
  EnumType = 5,
  ComplexType = 6,
  EntityType = 7,
  EntityKey = 8,
  Action = 9,
  Function = 10,
  EntityContainer = 11,
  EntitySet = 12,
  Singleton = 13,
  Ignored = 14,
}

/**
 * Pass 1 of the CSDL compiler.
 * Parses all `<Schema>` elements, per-schema aliases, enums (with auto-numbering),
 * complex types, entity types (keys, properties, navigations, nullability),
 * entity containers (multiple entity sets per entity type, bindings, singletons,
 * imports), and overloaded bound/unbound actions and functions.
 */
export function parseCsdl(xml: string): CsdlModel {
  if (!xml) {
    throw new Error('CSDL XML input is empty.');
  }

  const len = xml.length;
  let pos = 0;

  // Skip leading UTF-8 BOM if present
  if (xml.charCodeAt(0) === 0xfeff) {
    pos = 1;
  }

  // Skip leading whitespace to verify non-empty input
  while (pos < len && isXmlWhitespace(xml.charCodeAt(pos))) {
    pos++;
  }
  if (pos >= len) {
    throw new Error('CSDL XML input is empty.');
  }

  // Schema & type registries populated during scan
  const refIncludes: Array<{ readonly namespace: string; readonly alias: string }> = [];
  const schemas: CsdlSchemaInfo[] = [];
  const aliasToNamespace = new Map<string, string>();
  const enumFqns = new Set<string>();
  const entityFqns = new Set<string>();

  const enums: Record<string, CsdlEnumDef> = {};
  const complexTypes: Record<string, CsdlComplexTypeDef> = {};
  const entityTypes: Record<string, CsdlEntityTypeDef> = {};
  const entitySets: Record<string, CsdlEntitySetDef> = {};
  const singletons: Record<string, CsdlSingletonDef> = {};
  const actions: CsdlOperationDef[] = [];
  const functions: CsdlOperationDef[] = [];
  const actionImports: Record<string, string> = {};
  const functionImports: Record<string, string> = {};

  const pendingTypeRefObjs: MutableNonPrimitiveTypeRef[] = [];
  const pendingTypeRefRaws: string[] = [];
  const pendingTypeRefNs: string[] = [];

  const pendingFqnOwners: Record<string, unknown>[] = [];
  const pendingFqnFields: string[] = [];
  const pendingFqnRaws: string[] = [];
  const pendingFqnNs: string[] = [];

  const pendingNavObjs: MutableNavDef[] = [];
  const pendingNavRaws: string[] = [];
  const pendingNavNs: string[] = [];

  const pendingEntityKeys: PendingEntityKeysEntry[] = [];

  const pendingImportMaps: Record<string, string>[] = [];
  const pendingImportNames: string[] = [];
  const pendingImportRaws: string[] = [];
  const pendingImportNs: string[] = [];

  let primarySchema: CsdlSchemaInfo | undefined;
  let missingSchemaNamespace = false;
  let enumError: string | undefined;

  // Parser state
  const tagStack: string[] = [];
  const kindStack: ContainerKind[] = [];
  let rootSeen = false;
  let ignoreDepth = 0;

  // Active CSDL builder state
  let curSchemaNs = '';
  let curSchemaInfo: CsdlSchemaInfo | undefined;
  let curEnumDef: {
    readonly fqn: string;
    readonly members: Record<string, number>;
    nextValue: number;
  } | undefined;
  let curComplexDef: {
    readonly properties: Record<string, TypeRef>;
    readonly navigations: Record<string, RuntimeNavigationDef>;
  } | undefined;
  let curEntityDef: {
    readonly properties: Record<string, TypeRef>;
    readonly navigations: Record<string, RuntimeNavigationDef>;
    readonly keyNames: string[];
    readonly def: CsdlEntityTypeDef & { keys: RuntimeKeyRef[] };
  } | undefined;
  let curOpDef: {
    readonly def: CsdlOperationDef & {
      bindingParameterName?: string;
      bindingEntityType?: string;
      bindingCollection: boolean;
      returnType?: TypeRef;
    };
    readonly parameters: Record<string, TypeRef>;
    paramCount: number;
    hasReturnType: boolean;
  } | undefined;
  let curBindings: Record<string, string> | undefined;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      // Check trailing content after last tag
      for (let i = pos; i < len; i++) {
        if (!isXmlWhitespace(xml.charCodeAt(i))) {
          failXml(xml, i, 'Unexpected non-whitespace text outside root element.');
        }
      }
      break;
    }

    // Validate text between pos and lt when outside root element
    if (tagStack.length === 0) {
      for (let i = pos; i < lt; i++) {
        if (!isXmlWhitespace(xml.charCodeAt(i))) {
          failXml(xml, i, 'Unexpected non-whitespace text outside root element.');
        }
      }
    }

    if (lt + 1 >= len) {
      failXml(xml, lt, 'Unexpected "<" at end of document.');
    }

    const nextCh = xml.charCodeAt(lt + 1);

    // 1. Processing Instruction: <?...?>
    if (nextCh === 63 /* '?' */) {
      const endPi = xml.indexOf('?>', lt + 2);
      if (endPi === -1) {
        failXml(xml, lt, 'Unterminated processing instruction.');
      }
      pos = endPi + 2;
      continue;
    }

    // 2. Comment, CDATA, or DOCTYPE: <!
    if (nextCh === 33 /* '!' */) {
      if (xml.startsWith('!--', lt + 1)) {
        const endComment = xml.indexOf('-->', lt + 4);
        if (endComment === -1) {
          failXml(xml, lt, 'Unterminated XML comment.');
        }
        const doubleDash = xml.indexOf('--', lt + 4);
        if (doubleDash !== -1 && doubleDash < endComment) {
          failXml(xml, doubleDash, 'Comment must not contain "--".');
        }
        pos = endComment + 3;
        continue;
      }

      if (xml.startsWith('![CDATA[', lt + 1)) {
        if (tagStack.length === 0) {
          failXml(xml, lt, 'CDATA section is not allowed outside root element.');
        }
        const endCdata = xml.indexOf(']]>', lt + 9);
        if (endCdata === -1) {
          failXml(xml, lt, 'Unterminated CDATA section.');
        }
        pos = endCdata + 3;
        continue;
      }

      if (xml.startsWith('!DOCTYPE', lt + 1)) {
        if (rootSeen || tagStack.length > 0) {
          failXml(xml, lt, 'DOCTYPE declaration must appear before root element.');
        }
        let scan = lt + 9;
        let inQuotes = 0;
        let bracketDepth = 0;
        let closed = false;
        while (scan < len) {
          const c = xml.charCodeAt(scan);
          if (inQuotes !== 0) {
            if (c === inQuotes) {
              inQuotes = 0;
            }
          } else if (c === 34 || c === 39) {
            inQuotes = c;
          } else if (c === 91 /* '[' */) {
            bracketDepth++;
          } else if (c === 93 /* ']' */ && bracketDepth > 0) {
            bracketDepth--;
          } else if (c === 62 /* '>' */ && bracketDepth === 0) {
            pos = scan + 1;
            closed = true;
            break;
          }
          scan++;
        }
        if (!closed) {
          failXml(xml, lt, 'Unterminated DOCTYPE declaration.');
        }
        continue;
      }

      failXml(xml, lt, 'Invalid markup declaration.');
    }

    // 3. Closing tag: </name>
    if (nextCh === 47 /* '/' */) {
      let scan = lt + 2;
      if (scan >= len || !isNameStartChar(xml.charCodeAt(scan))) {
        failXml(xml, scan, 'Invalid closing tag name.');
      }
      const nameStart = scan;
      scan++;
      while (scan < len && isNameChar(xml.charCodeAt(scan))) {
        scan++;
      }
      const nameLen = scan - nameStart;
      while (scan < len && isXmlWhitespace(xml.charCodeAt(scan))) {
        scan++;
      }
      if (scan >= len || xml.charCodeAt(scan) !== 62 /* '>' */) {
        failXml(xml, scan, `Expected ">" in closing tag </${xml.slice(nameStart, nameStart + nameLen)}>.`);
      }

      if (tagStack.length === 0) {
        failXml(
          xml,
          lt,
          `Unexpected closing tag </${xml.slice(nameStart, nameStart + nameLen)}> with no matching opening tag.`,
        );
      }
      const expected = tagStack.pop()!;
      if (nameLen !== expected.length || !xml.startsWith(expected, nameStart)) {
        failXml(
          xml,
          lt,
          `Closing tag </${xml.slice(nameStart, nameStart + nameLen)}> does not match opening tag <${expected}>.`,
        );
      }

      const closedKind = kindStack.pop()!;
      if (ignoreDepth > 0) {
        ignoreDepth--;
      } else {
        switch (closedKind) {
          case ContainerKind.Schema:
            curSchemaNs = '';
            curSchemaInfo = undefined;
            break;
          case ContainerKind.EnumType:
            curEnumDef = undefined;
            break;
          case ContainerKind.ComplexType:
            curComplexDef = undefined;
            break;
          case ContainerKind.EntityType:
            curEntityDef = undefined;
            break;
          case ContainerKind.Action:
          case ContainerKind.Function:
            curOpDef = undefined;
            break;
          case ContainerKind.EntitySet:
          case ContainerKind.Singleton:
            curBindings = undefined;
            break;
        }
      }

      pos = scan + 1;
      continue;
    }

    // 4. Opening tag: <name ...> or <name .../>
    let scan = lt + 1;
    if (scan >= len || !isNameStartChar(xml.charCodeAt(scan))) {
      failXml(xml, scan, 'Invalid XML tag name.');
    }
    const tagStart = scan;
    scan++;
    while (scan < len && isNameChar(xml.charCodeAt(scan))) {
      scan++;
    }
    const fullTagName = xml.slice(tagStart, scan);
    const parentKind =
      ignoreDepth > 0
        ? ContainerKind.Ignored
        : kindStack.length === 0
          ? ContainerKind.None
          : kindStack[kindStack.length - 1]!;

    if (tagStack.length === 0) {
      if (rootSeen) {
        failXml(xml, lt, 'Multiple root elements are not allowed in XML.');
      }
      rootSeen = true;
    }

    // Classify tag based on parent container context BEFORE parsing attributes
    const localName = stripTagPrefix(fullTagName);
    let tagKind = ContainerKind.Ignored;
    let isLeafCsdlTag = false;

    if (ignoreDepth === 0) {
      switch (parentKind) {
        case ContainerKind.None:
          if (localName === 'Edmx') {
            tagKind = ContainerKind.Edmx;
          } else if (localName === 'Schema') {
            tagKind = ContainerKind.Schema;
          }
          break;
        case ContainerKind.Edmx:
          if (localName === 'DataServices') {
            tagKind = ContainerKind.DataServices;
          } else if (localName === 'Reference') {
            tagKind = ContainerKind.Reference;
          }
          break;
        case ContainerKind.Reference:
          if (localName === 'Include') {
            isLeafCsdlTag = true;
          }
          break;
        case ContainerKind.DataServices:
          if (localName === 'Schema') {
            tagKind = ContainerKind.Schema;
          }
          break;
        case ContainerKind.Schema:
          switch (localName) {
            case 'EntityType':
              tagKind = ContainerKind.EntityType;
              break;
            case 'ComplexType':
              tagKind = ContainerKind.ComplexType;
              break;
            case 'EnumType':
              tagKind = ContainerKind.EnumType;
              break;
            case 'Action':
              tagKind = ContainerKind.Action;
              break;
            case 'Function':
              tagKind = ContainerKind.Function;
              break;
            case 'EntityContainer':
              tagKind = ContainerKind.EntityContainer;
              break;
          }
          break;
        case ContainerKind.EnumType:
          if (localName === 'Member') {
            isLeafCsdlTag = true;
          }
          break;
        case ContainerKind.ComplexType:
          if (localName === 'Property' || localName === 'NavigationProperty') {
            isLeafCsdlTag = true;
          }
          break;
        case ContainerKind.EntityType:
          if (localName === 'Property' || localName === 'NavigationProperty') {
            isLeafCsdlTag = true;
          } else if (localName === 'Key') {
            tagKind = ContainerKind.EntityKey;
          }
          break;
        case ContainerKind.EntityKey:
          if (localName === 'PropertyRef') {
            isLeafCsdlTag = true;
          }
          break;
        case ContainerKind.Action:
        case ContainerKind.Function:
          if (localName === 'Parameter' || localName === 'ReturnType') {
            isLeafCsdlTag = true;
          }
          break;
        case ContainerKind.EntityContainer:
          if (localName === 'EntitySet') {
            tagKind = ContainerKind.EntitySet;
          } else if (localName === 'Singleton') {
            tagKind = ContainerKind.Singleton;
          } else if (localName === 'ActionImport' || localName === 'FunctionImport') {
            isLeafCsdlTag = true;
          }
          break;
        case ContainerKind.EntitySet:
        case ContainerKind.Singleton:
          if (localName === 'NavigationPropertyBinding') {
            isLeafCsdlTag = true;
          }
          break;
      }
    }

    const needAttrs = ignoreDepth === 0 && (tagKind !== ContainerKind.Ignored || isLeafCsdlTag);

    // Extracted attribute slots for CSDL tags (only populated when needAttrs is true)
    let attrName: string | undefined;
    let attrType: string | undefined;
    let attrBaseType: string | undefined;
    let attrNullable: string | undefined;
    let attrValue: string | undefined;
    let attrAbstract: string | undefined;
    let attrIsFlags: string | undefined;
    let attrIsBound: string | undefined;
    let attrEntityType: string | undefined;
    let attrNamespace: string | undefined;
    let attrAlias: string | undefined;
    let attrPath: string | undefined;
    let attrTarget: string | undefined;
    let attrAction: string | undefined;
    let attrFunction: string | undefined;

    let attrCount = 0;
    let extraAttrNames: Set<string> | undefined;
    let selfClosing = false;
    const nextLt = xml.indexOf('<', scan);

    // Parse & strictly validate attributes
    while (scan < len) {
      const wsStart = scan;
      while (scan < len && isXmlWhitespace(xml.charCodeAt(scan))) {
        scan++;
      }
      if (scan >= len) {
        failXml(xml, lt, `Unclosed tag <${fullTagName}>.`);
      }
      const c = xml.charCodeAt(scan);
      if (c === 62 /* '>' */) {
        scan++;
        break;
      }
      if (c === 47 /* '/' */) {
        if (scan + 1 >= len || xml.charCodeAt(scan + 1) !== 62 /* '>' */) {
          failXml(xml, scan, `Expected ">" after "/" in <${fullTagName}/>.`);
        }
        selfClosing = true;
        scan += 2;
        break;
      }

      if (scan === wsStart) {
        failXml(xml, scan, `Missing whitespace before attribute in <${fullTagName}>.`);
      }
      if (!isNameStartChar(c)) {
        failXml(xml, scan, `Invalid attribute name in <${fullTagName}>.`);
      }

      const aNameStart = scan;
      scan++;
      while (scan < len && isNameChar(xml.charCodeAt(scan))) {
        scan++;
      }
      const aNameLen = scan - aNameStart;
      let aName: string | undefined;

      // Duplicate attribute check (zero heap allocation for <= 32 attributes)
      if (attrCount < 32) {
        if (needAttrs) {
          aName = xml.slice(aNameStart, scan);
          for (let k = 0; k < attrCount; k++) {
            if (ATTR_NAME_SCRATCH[k] === aName) {
              failXml(xml, aNameStart, `Duplicate attribute "${aName}" on <${fullTagName}>.`);
            }
          }
          ATTR_NAME_SCRATCH[attrCount] = aName;
        } else {
          for (let k = 0; k < attrCount; k++) {
            if (ATTR_LEN_SCRATCH[k] === aNameLen && slicesEqual(xml, ATTR_START_SCRATCH[k]!, aNameStart, aNameLen)) {
              failXml(
                xml,
                aNameStart,
                `Duplicate attribute "${xml.slice(aNameStart, scan)}" on <${fullTagName}>.`,
              );
            }
          }
        }
        ATTR_START_SCRATCH[attrCount] = aNameStart;
        ATTR_LEN_SCRATCH[attrCount] = aNameLen;
        attrCount++;
      } else {
        aName = xml.slice(aNameStart, scan);
        if (!extraAttrNames) {
          extraAttrNames = new Set<string>();
          for (let k = 0; k < 32; k++) {
            extraAttrNames.add(
              needAttrs
                ? ATTR_NAME_SCRATCH[k]!
                : xml.slice(ATTR_START_SCRATCH[k]!, ATTR_START_SCRATCH[k]! + ATTR_LEN_SCRATCH[k]!),
            );
          }
        }
        if (extraAttrNames.has(aName)) {
          failXml(xml, aNameStart, `Duplicate attribute "${aName}" on <${fullTagName}>.`);
        }
        extraAttrNames.add(aName);
      }

      while (scan < len && isXmlWhitespace(xml.charCodeAt(scan))) {
        scan++;
      }
      if (scan >= len || xml.charCodeAt(scan) !== 61 /* '=' */) {
        failXml(
          xml,
          scan,
          `Expected "=" after attribute "${aName ?? xml.slice(aNameStart, scan)}" in <${fullTagName}>.`,
        );
      }
      scan++;
      while (scan < len && isXmlWhitespace(xml.charCodeAt(scan))) {
        scan++;
      }
      if (scan >= len) {
        failXml(
          xml,
          scan,
          `Expected quoted value for attribute "${aName ?? xml.slice(aNameStart, scan)}" in <${fullTagName}>.`,
        );
      }
      const quote = xml.charCodeAt(scan);
      if (quote !== 34 /* '"' */ && quote !== 39 /* "'" */) {
        failXml(xml, scan, `Attribute "${aName ?? xml.slice(aNameStart, scan)}" value must be quoted.`);
      }
      scan++;
      const valStart = scan;
      const closeQuoteIdx = xml.indexOf(quote === 34 ? '"' : "'", scan);
      if (closeQuoteIdx === -1) {
        failXml(xml, valStart - 1, `Unterminated attribute value for "${aName ?? xml.slice(aNameStart, aNameStart + aNameLen)}".`);
      }
      if (nextLt !== -1 && nextLt < closeQuoteIdx) {
        failXml(
          xml,
          nextLt,
          `Unescaped "<" inside attribute "${aName ?? xml.slice(aNameStart, aNameStart + aNameLen)}" value.`,
        );
      }
      scan = closeQuoteIdx + 1;

      if (needAttrs) {
        // Only slice & decode attribute values that this CSDL tag actually uses
        switch (aName!) {
          case 'Name':
            attrName = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Type':
            attrType = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Nullable':
            attrNullable = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'BaseType':
            attrBaseType = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Value':
            attrValue = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Abstract':
            attrAbstract = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'IsFlags':
            attrIsFlags = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'IsBound':
            attrIsBound = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'EntityType':
            attrEntityType = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Namespace':
            attrNamespace = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Alias':
            attrAlias = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Path':
            attrPath = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Target':
            attrTarget = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Action':
            attrAction = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
          case 'Function':
            attrFunction = trimAttrValue(decodeXmlEntities(xml.slice(valStart, closeQuoteIdx), xml, valStart));
            break;
        }
      }
    }

    // Apply CSDL element semantics when in active CSDL context
    if (ignoreDepth === 0) {
      if (tagKind === ContainerKind.Ignored && !isLeafCsdlTag) {
        if (!selfClosing) {
          ignoreDepth = 1;
          tagStack.push(fullTagName);
          kindStack.push(ContainerKind.Ignored);
        }
        pos = scan;
        continue;
      }

      if (isLeafCsdlTag) {
        switch (localName) {
          case 'Include':
            if (attrNamespace && attrAlias) {
              refIncludes.push({ namespace: attrNamespace, alias: attrAlias });
            }
            break;

          case 'Member':
            if (curEnumDef && attrName) {
              let numericValue: number;
              if (attrValue !== undefined && attrValue !== '') {
                numericValue = Number(attrValue);
                if (!Number.isInteger(numericValue)) {
                  if (!enumError) {
                    enumError = `EnumType "${curEnumDef.fqn}" member "${attrName}" has non-integer Value "${attrValue}".`;
                  }
                  numericValue = curEnumDef.nextValue;
                }
              } else {
                numericValue = curEnumDef.nextValue;
              }
              setOwnProperty(curEnumDef.members, attrName, numericValue);
              curEnumDef.nextValue = numericValue + 1;
            }
            break;

          case 'Property':
            if (attrName && attrType) {
              const targetProps = curEntityDef ? curEntityDef.properties : curComplexDef?.properties;
              if (targetProps) {
                setOwnProperty(
                  targetProps,
                  attrName,
                  makeRawTypeRef(
                    attrType,
                    attrNullable,
                    curSchemaNs,
                    pendingTypeRefObjs,
                    pendingTypeRefRaws,
                    pendingTypeRefNs,
                  ),
                );
              }
            }
            break;

          case 'NavigationProperty':
            if (attrName && attrType) {
              const targetNavs = curEntityDef ? curEntityDef.navigations : curComplexDef?.navigations;
              if (targetNavs) {
                const trimmedNav = trimAttrValue(attrType);
                let collection = false;
                let inner = trimmedNav;
                if (trimmedNav.startsWith('Collection(') && trimmedNav.endsWith(')')) {
                  collection = true;
                  inner = trimmedNav.slice('Collection('.length, -1).trim();
                }
                const nullable = collection ? false : attrNullable !== 'false';
                const nav: MutableNavDef = { target: inner, collection, nullable };
                setOwnProperty(targetNavs, attrName, nav);
                pendingNavObjs.push(nav);
                pendingNavRaws.push(inner);
                pendingNavNs.push(curSchemaNs);
              }
            }
            break;

          case 'PropertyRef':
            if (curEntityDef && attrName) {
              curEntityDef.keyNames.push(attrName);
            }
            break;

          case 'Parameter':
            if (curOpDef && attrName && attrType) {
              if (curOpDef.def.isBound && curOpDef.paramCount === 0) {
                curOpDef.def.bindingParameterName = attrName;
                const trimmedBind = trimAttrValue(attrType);
                let collection = false;
                let inner = trimmedBind;
                if (trimmedBind.startsWith('Collection(') && trimmedBind.endsWith(')')) {
                  collection = true;
                  inner = trimmedBind.slice('Collection('.length, -1).trim();
                }
                curOpDef.def.bindingCollection = collection;
                curOpDef.def.bindingEntityType = inner;
                pendingFqnOwners.push(curOpDef.def as unknown as Record<string, unknown>);
                pendingFqnFields.push('bindingEntityType');
                pendingFqnRaws.push(inner);
                pendingFqnNs.push(curSchemaNs);
              } else {
                setOwnProperty(
                  curOpDef.parameters,
                  attrName,
                  makeRawTypeRef(
                    attrType,
                    attrNullable,
                    curSchemaNs,
                    pendingTypeRefObjs,
                    pendingTypeRefRaws,
                    pendingTypeRefNs,
                  ),
                );
              }
              curOpDef.paramCount++;
            }
            break;

          case 'ReturnType':
            if (curOpDef && !curOpDef.hasReturnType && attrType) {
              curOpDef.hasReturnType = true;
              curOpDef.def.returnType = makeRawTypeRef(
                attrType,
                attrNullable,
                curSchemaNs,
                pendingTypeRefObjs,
                pendingTypeRefRaws,
                pendingTypeRefNs,
              );
            }
            break;

          case 'NavigationPropertyBinding':
            if (curBindings && attrPath && attrTarget) {
              curBindings[attrPath] = parseNavigationTargetContainer(attrTarget);
            }
            break;

          case 'ActionImport':
            if (attrName && attrAction) {
              pendingImportMaps.push(actionImports);
              pendingImportNames.push(attrName);
              pendingImportRaws.push(attrAction);
              pendingImportNs.push(curSchemaNs);
            }
            break;

          case 'FunctionImport':
            if (attrName && attrFunction) {
              pendingImportMaps.push(functionImports);
              pendingImportNames.push(attrName);
              pendingImportRaws.push(attrFunction);
              pendingImportNs.push(curSchemaNs);
            }
            break;
        }

        // Note: leaf CSDL tags may have child annotations (e.g., <Property ...><Annotation .../></Property>)
        // Ignore any nested children while still validating XML syntax/balance.
        if (!selfClosing) {
          ignoreDepth = 1;
          tagStack.push(fullTagName);
          kindStack.push(ContainerKind.Ignored);
        }
        pos = scan;
        continue;
      }

      // Container tags
      switch (tagKind) {
        case ContainerKind.Schema: {
          if (!attrNamespace) {
            missingSchemaNamespace = true;
            curSchemaNs = '';
            curSchemaInfo = undefined;
            if (!selfClosing) {
              tagKind = ContainerKind.Ignored;
              ignoreDepth = 1;
            }
            break;
          }
          curSchemaNs = attrNamespace;
          curSchemaInfo =
            attrAlias !== undefined
              ? { namespace: attrNamespace, alias: attrAlias }
              : { namespace: attrNamespace };
          schemas.push(curSchemaInfo);
          if (selfClosing) {
            curSchemaNs = '';
            curSchemaInfo = undefined;
          }
          break;
        }

        case ContainerKind.EntityContainer: {
          if (!primarySchema && curSchemaInfo) {
            primarySchema = curSchemaInfo;
          }
          break;
        }

        case ContainerKind.EnumType: {
          if (!attrName) {
            tagKind = ContainerKind.Ignored;
            if (!selfClosing) {
              ignoreDepth = 1;
            }
            break;
          }
          const fqn = `${curSchemaNs}.${attrName}`;
          enumFqns.add(fqn);
          const members: Record<string, number> = {};
          enums[fqn] = {
            name: attrName,
            namespace: curSchemaNs,
            fqn,
            isFlags: attrIsFlags === 'true',
            members,
          };
          if (!selfClosing) {
            curEnumDef = { fqn, members, nextValue: 0 };
          }
          break;
        }

        case ContainerKind.ComplexType: {
          if (!attrName) {
            tagKind = ContainerKind.Ignored;
            if (!selfClosing) {
              ignoreDepth = 1;
            }
            break;
          }
          const fqn = `${curSchemaNs}.${attrName}`;
          const properties: Record<string, TypeRef> = {};
          const navigations: Record<string, RuntimeNavigationDef> = {};
          const ctDef: CsdlComplexTypeDef & { baseType?: string } = {
            name: attrName,
            namespace: curSchemaNs,
            fqn,
            properties,
            navigations,
          };
          if (attrBaseType) {
            ctDef.baseType = attrBaseType;
            pendingFqnOwners.push(ctDef as unknown as Record<string, unknown>);
            pendingFqnFields.push('baseType');
            pendingFqnRaws.push(attrBaseType);
            pendingFqnNs.push(curSchemaNs);
          }
          complexTypes[fqn] = ctDef;
          if (!selfClosing) {
            curComplexDef = { properties, navigations };
          }
          break;
        }

        case ContainerKind.EntityType: {
          if (!attrName) {
            tagKind = ContainerKind.Ignored;
            if (!selfClosing) {
              ignoreDepth = 1;
            }
            break;
          }
          const fqn = `${curSchemaNs}.${attrName}`;
          entityFqns.add(fqn);
          const properties: Record<string, TypeRef> = {};
          const navigations: Record<string, RuntimeNavigationDef> = {};
          const keys: RuntimeKeyRef[] = [];
          const etDef: CsdlEntityTypeDef & { baseType?: string; keys: RuntimeKeyRef[] } = {
            name: attrName,
            namespace: curSchemaNs,
            fqn,
            abstract: attrAbstract === 'true',
            keys,
            properties,
            navigations,
          };
          if (attrBaseType) {
            etDef.baseType = attrBaseType;
            pendingFqnOwners.push(etDef as unknown as Record<string, unknown>);
            pendingFqnFields.push('baseType');
            pendingFqnRaws.push(attrBaseType);
            pendingFqnNs.push(curSchemaNs);
          }
          entityTypes[fqn] = etDef;
          if (!selfClosing) {
            const keyNames: string[] = [];
            curEntityDef = { properties, navigations, keyNames, def: etDef };
            pendingEntityKeys.push({ entityDef: etDef, keyNames });
          }
          break;
        }

        case ContainerKind.Action:
        case ContainerKind.Function: {
          if (!attrName) {
            tagKind = ContainerKind.Ignored;
            if (!selfClosing) {
              ignoreDepth = 1;
            }
            break;
          }
          const isAction = tagKind === ContainerKind.Action;
          const isBound = attrIsBound === 'true';
          const parameters: Record<string, TypeRef> = {};
          const opDef: CsdlOperationDef & {
            bindingParameterName?: string;
            bindingEntityType?: string;
            bindingCollection: boolean;
            returnType?: TypeRef;
          } = {
            kind: isAction ? 'action' : 'function',
            name: attrName,
            namespace: curSchemaNs,
            fqn: `${curSchemaNs}.${attrName}`,
            isBound,
            bindingCollection: false,
            parameters,
          };
          if (isAction) {
            actions.push(opDef);
          } else {
            functions.push(opDef);
          }
          if (!selfClosing) {
            curOpDef = {
              def: opDef,
              parameters,
              paramCount: 0,
              hasReturnType: false,
            };
          }
          break;
        }

        case ContainerKind.EntitySet: {
          if (attrName && attrEntityType) {
            const bindings: Record<string, string> = {};
            const setDef: CsdlEntitySetDef & { entityType: string } = {
              name: attrName,
              entityType: attrEntityType,
              navigationBindings: bindings,
            };
            pendingFqnOwners.push(setDef as unknown as Record<string, unknown>);
            pendingFqnFields.push('entityType');
            pendingFqnRaws.push(attrEntityType);
            pendingFqnNs.push(curSchemaNs);
            entitySets[attrName] = setDef;
            if (!selfClosing) {
              curBindings = bindings;
            }
          } else if (!selfClosing) {
            tagKind = ContainerKind.Ignored;
            ignoreDepth = 1;
          }
          break;
        }

        case ContainerKind.Singleton: {
          const rawSingletonType = attrType ?? attrEntityType;
          if (attrName && rawSingletonType) {
            const bindings: Record<string, string> = {};
            const singletonDef: CsdlSingletonDef & { entityType: string } = {
              name: attrName,
              entityType: rawSingletonType,
              navigationBindings: bindings,
            };
            pendingFqnOwners.push(singletonDef as unknown as Record<string, unknown>);
            pendingFqnFields.push('entityType');
            pendingFqnRaws.push(rawSingletonType);
            pendingFqnNs.push(curSchemaNs);
            singletons[attrName] = singletonDef;
            if (!selfClosing) {
              curBindings = bindings;
            }
          } else if (!selfClosing) {
            tagKind = ContainerKind.Ignored;
            ignoreDepth = 1;
          }
          break;
        }
      }
    } else if (!selfClosing) {
      ignoreDepth++;
    }

    if (!selfClosing) {
      tagStack.push(fullTagName);
      kindStack.push(tagKind);
    }

    pos = scan;
  }

  if (tagStack.length > 0) {
    failXml(xml, len, `Unclosed XML tag <${tagStack[tagStack.length - 1]}>.`);
  }

  if (missingSchemaNamespace) {
    throw new Error('<Schema> element is missing required Namespace attribute.');
  }

  if (enumError) {
    throw new Error(enumError);
  }

  if (schemas.length === 0) {
    throw new Error('No <Schema> elements found in CSDL document.');
  }

  if (!primarySchema) {
    primarySchema = schemas[0]!;
  }

  // Build alias -> namespace map in exact original precedence order
  for (let i = 0; i < refIncludes.length; i++) {
    const inc = refIncludes[i]!;
    if (!aliasToNamespace.has(inc.alias)) {
      aliasToNamespace.set(inc.alias, inc.namespace);
    }
  }
  for (let i = 0; i < schemas.length; i++) {
    const s = schemas[i]!;
    aliasToNamespace.set(s.namespace, s.namespace);
    if (s.alias !== undefined && s.alias !== '') {
      aliasToNamespace.set(s.alias, s.namespace);
    }
  }

  // Resolve deferred non-Edm TypeRefs once all schemas & aliases are known
  for (let i = 0; i < pendingTypeRefObjs.length; i++) {
    const fqn = resolveFqn(pendingTypeRefRaws[i]!, pendingTypeRefNs[i]!, aliasToNamespace);
    const ref = pendingTypeRefObjs[i]!;
    if (fqn.startsWith('Edm.')) {
      const edmType: EdmPrimitiveName = EDM_PRIMITIVE_NAMES.has(fqn)
        ? (fqn as EdmPrimitiveName)
        : 'Edm.Untyped';
      const mut = ref as unknown as { kind: 'primitive'; type: EdmPrimitiveName; target?: string };
      mut.kind = 'primitive';
      mut.type = edmType;
      delete mut.target;
    } else if (enumFqns.has(fqn)) {
      ref.kind = 'enum';
      ref.target = fqn;
    } else if (entityFqns.has(fqn)) {
      ref.kind = 'entity';
      ref.target = fqn;
    } else {
      ref.kind = 'complex';
      ref.target = fqn;
    }
  }

  for (let i = 0; i < pendingFqnOwners.length; i++) {
    pendingFqnOwners[i]![pendingFqnFields[i]!] = resolveFqn(
      pendingFqnRaws[i]!,
      pendingFqnNs[i]!,
      aliasToNamespace,
    );
  }

  for (let i = 0; i < pendingNavObjs.length; i++) {
    pendingNavObjs[i]!.target = resolveFqn(pendingNavRaws[i]!, pendingNavNs[i]!, aliasToNamespace);
  }

  for (let i = 0; i < pendingImportMaps.length; i++) {
    pendingImportMaps[i]![pendingImportNames[i]!] = resolveFqn(
      pendingImportRaws[i]!,
      pendingImportNs[i]!,
      aliasToNamespace,
    );
  }

  // Resolve EntityType Keys (own properties first, else inherited along baseType chain)
  for (let i = 0; i < pendingEntityKeys.length; i++) {
    const { entityDef, keyNames } = pendingEntityKeys[i]!;
    if (keyNames.length === 0) {
      continue;
    }
    const keys = entityDef.keys;
    for (let j = 0; j < keyNames.length; j++) {
      const keyName = keyNames[j]!;
      let propType = Object.hasOwn(entityDef.properties, keyName)
        ? entityDef.properties[keyName]
        : undefined;
      if (!propType && entityDef.baseType) {
        const visited = new Set<string>([entityDef.fqn]);
        let curr: string | undefined = entityDef.baseType;
        while (curr && !visited.has(curr)) {
          visited.add(curr);
          const anc: CsdlEntityTypeDef | undefined = entityTypes[curr];
          if (!anc) {
            break;
          }
          if (Object.hasOwn(anc.properties, keyName)) {
            propType = anc.properties[keyName];
            break;
          }
          curr = anc.baseType;
        }
      }
      keys.push({
        name: keyName,
        type: propType
          ? { ...propType, nullable: false }
          : { kind: 'primitive', type: 'Edm.String', nullable: false },
      });
    }
  }

  return {
    namespace: primarySchema.namespace,
    ...(primarySchema.alias !== undefined ? { alias: primarySchema.alias } : {}),
    schemas,
    enums,
    complexTypes,
    entityTypes,
    entitySets,
    singletons,
    actions,
    functions,
    actionImports,
    functionImports,
  };
}
