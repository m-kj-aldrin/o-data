import type { SchemaIndex } from '../schema/index-cache.js';
import type {
  EdmPrimitiveName,
  EnumTypeRef,
  RuntimeEnumDef,
  TypeRef,
} from '../schema/types.js';

/** Valid single or composite entity key argument accepted by `formatKeySegment`. */
export type KeyInput = string | number | Readonly<Record<string, string | number>>;

const NUMERIC_EDM_TYPES: ReadonlySet<EdmPrimitiveName> = new Set([
  'Edm.Byte',
  'Edm.SByte',
  'Edm.Int16',
  'Edm.Int32',
  'Edm.Int64',
  'Edm.Single',
  'Edm.Double',
  'Edm.Decimal',
]);

const GUID_REGEX = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const DATE_REGEX = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const TIME_OF_DAY_REGEX = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,12})?)?$/;
const DURATION_REGEX =
  /^-?P(?=\d|T\d)(?:\d+Y)?(?:\d+M)?(?:\d+W)?(?:\d+D)?(?:T(?=\d)(?:\d+H)?(?:\d+M)?(?:\d+(?:\.\d+)?S)?)?$/;
const BASE64_REGEX = /^[A-Za-z0-9+/_-]*={0,2}$/;

/**
 * Encodes a string for safe inclusion inside an OData URL path segment or literal value.
 * Preserves single quotes (`'`) used by OData string/enum/duration literals while percent-encoding
 * spaces, slashes (`/`), `%`, `?`, `#`, `&`, `=`, `,`, `+`, and other URI delimiters.
 */
export function encodeODataUriComponent(value: string): string {
  return encodeURIComponent(value);
}

function escapeODataStringLiteral(value: string): string {
  return value.indexOf("'") === -1 ? `'${value}'` : `'${value.replace(/'/g, "''")}'`;
}

function resolveEnumQualifiedName(
  typeRef: EnumTypeRef,
  enumDef: RuntimeEnumDef,
  index: SchemaIndex,
): string {
  const target = typeRef.target;
  const schemaNs = index.schema.namespace;
  const schemaAlias = index.schema.alias;
  const effectiveNs = enumDef.namespace ?? schemaNs;

  let shortName: string | undefined;

  if (schemaNs && target.startsWith(`${schemaNs}.`)) {
    shortName = target.slice(schemaNs.length + 1);
  } else if (schemaAlias && target.startsWith(`${schemaAlias}.`)) {
    shortName = target.slice(schemaAlias.length + 1);
  } else if (enumDef.namespace && target.startsWith(`${enumDef.namespace}.`)) {
    shortName = target.slice(enumDef.namespace.length + 1);
  } else if (target.includes('.')) {
    // Target already uses a different explicit namespace (e.g., cross-schema reference).
    return target;
  } else {
    shortName = target;
  }

  return effectiveNs ? `${effectiveNs}.${shortName}` : shortName;
}

function lookupEnumDef(target: string, index: SchemaIndex): RuntimeEnumDef | undefined {
  const direct = index.getEnum(target);
  if (direct) {
    return direct;
  }
  const lastDot = target.lastIndexOf('.');
  if (lastDot > 0) {
    const ns = target.slice(0, lastDot);
    const shortName = target.slice(lastDot + 1);
    const candidate = index.schema.enums[shortName];
    if (candidate && candidate.namespace === ns) {
      return candidate;
    }
  }
  return undefined;
}

interface CachedEnumMeta {
  readonly qualifiedEnumName: string;
  readonly isFlags: boolean;
  readonly members: Readonly<Record<string, number>>;
  readonly byValue: Map<number, string>;
  readonly singleBitFlags: ReadonlyArray<readonly [string, number]>;
  readonly multiBitFlagsDesc: ReadonlyArray<readonly [string, number]>;
}

const enumMetaCache = new WeakMap<SchemaIndex, Map<string, CachedEnumMeta>>();

function getEnumMeta(typeRef: EnumTypeRef, index: SchemaIndex): CachedEnumMeta {
  let byTarget = enumMetaCache.get(index);
  if (byTarget) {
    const cached = byTarget.get(typeRef.target);
    if (cached) {
      return cached;
    }
  }

  const enumDef = lookupEnumDef(typeRef.target, index);
  if (!enumDef) {
    throw new Error(`Unknown enum type "${typeRef.target}"`);
  }

  const qualifiedEnumName = resolveEnumQualifiedName(typeRef, enumDef, index);
  const members = enumDef.members;
  const byValue = new Map<number, string>();
  const singleBitFlags: Array<readonly [string, number]> = [];
  const multiBitFlagsDesc: Array<readonly [string, number]> = [];

  for (const memberName in members) {
    const memberValue = members[memberName]!;
    if (!byValue.has(memberValue)) {
      byValue.set(memberValue, memberName);
    }
    if (enumDef.isFlags && memberValue > 0) {
      if ((memberValue & (memberValue - 1)) === 0) {
        singleBitFlags.push([memberName, memberValue]);
      } else {
        multiBitFlagsDesc.push([memberName, memberValue]);
      }
    }
  }
  if (multiBitFlagsDesc.length > 1) {
    multiBitFlagsDesc.sort((a, b) => b[1] - a[1]);
  }

  const meta: CachedEnumMeta = {
    qualifiedEnumName,
    isFlags: enumDef.isFlags,
    members,
    byValue,
    singleBitFlags,
    multiBitFlagsDesc,
  };

  if (!byTarget) {
    byTarget = new Map<string, CachedEnumMeta>();
    enumMetaCache.set(index, byTarget);
  }
  byTarget.set(typeRef.target, meta);
  return meta;
}

function resolveEnumMemberString(
  value: unknown,
  typeRef: EnumTypeRef,
  index: SchemaIndex,
): { readonly qualifiedEnumName: string; readonly memberLiteral: string } {
  const meta = getEnumMeta(typeRef, index);
  const { qualifiedEnumName, members } = meta;

  if (typeof value === 'string') {
    if (Object.hasOwn(members, value)) {
      return { qualifiedEnumName, memberLiteral: value };
    }
    if (meta.isFlags && value.indexOf(',') !== -1) {
      const parts = value.split(',').map((part) => part.trim());
      if (
        parts.length > 0 &&
        parts.every((part) => part.length > 0 && Object.hasOwn(members, part))
      ) {
        return { qualifiedEnumName, memberLiteral: parts.join(',') };
      }
    }
    throw new Error(`Invalid enum member "${value}" for enum "${typeRef.target}"`);
  }

  if (typeof value === 'number') {
    if (!Number.isInteger(value)) {
      throw new Error(`Expected integer enum value for "${typeRef.target}", got ${value}`);
    }

    const exact = meta.byValue.get(value);
    if (exact !== undefined) {
      return { qualifiedEnumName, memberLiteral: exact };
    }

    if (meta.isFlags && value > 0) {
      let remaining = value;
      const matched: string[] = [];

      const single = meta.singleBitFlags;
      for (let i = 0; i < single.length; i++) {
        const [memberName, memberValue] = single[i]!;
        if ((remaining & memberValue) === memberValue) {
          matched.push(memberName);
          remaining &= ~memberValue;
        }
      }

      if (remaining !== 0) {
        const multi = meta.multiBitFlagsDesc;
        for (let i = 0; i < multi.length; i++) {
          const [memberName, memberValue] = multi[i]!;
          if ((remaining & memberValue) === memberValue) {
            matched.push(memberName);
            remaining &= ~memberValue;
          }
        }
      }

      if (remaining === 0 && matched.length > 0) {
        return { qualifiedEnumName, memberLiteral: matched.join(',') };
      }
    }

    throw new Error(`Invalid numeric value ${value} for enum "${typeRef.target}"`);
  }

  throw new Error(
    `Expected string or number for enum "${typeRef.target}", got ${typeof value}`,
  );
}

function validateEdmDate(value: unknown): string {
  if (typeof value !== 'string') {
    const kind = value instanceof Date ? 'Date' : typeof value;
    throw new Error(
      `Edm.Date expects a YYYY-MM-DD string (never converted via .toISOString()), got ${kind}`,
    );
  }
  if (!DATE_REGEX.test(value)) {
    throw new Error(`Invalid Edm.Date value "${value}": expected YYYY-MM-DD`);
  }
  return value;
}

function formatEdmDateTimeOffset(value: unknown): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new Error('Invalid Date instance for Edm.DateTimeOffset');
    }
    return value.toISOString();
  }
  if (typeof value === 'string') {
    if (value.trim().length === 0 || Number.isNaN(Date.parse(value))) {
      throw new Error(`Invalid Edm.DateTimeOffset string "${value}"`);
    }
    return value;
  }
  throw new Error(`Expected Date or ISO-8601 string for Edm.DateTimeOffset, got ${typeof value}`);
}

function validateEdmTimeOfDay(value: unknown): string {
  if (typeof value !== 'string' || !TIME_OF_DAY_REGEX.test(value)) {
    throw new Error(`Invalid Edm.TimeOfDay value: ${String(value)}`);
  }
  return value;
}

function validateEdmDuration(value: unknown): string {
  if (typeof value !== 'string' || !DURATION_REGEX.test(value)) {
    throw new Error(`Invalid Edm.Duration ISO-8601 value: ${String(value)}`);
  }
  return value;
}

function validateEdmGuid(value: unknown): string {
  if (typeof value !== 'string' || !GUID_REGEX.test(value)) {
    throw new Error(`Invalid Edm.Guid value: ${String(value)}`);
  }
  return value;
}

function validateEdmBinary(value: unknown): string {
  if (typeof value !== 'string' || !BASE64_REGEX.test(value)) {
    throw new Error(`Invalid Edm.Binary base64 value: ${typeof value}`);
  }
  return value;
}

function validateFiniteNumber(value: unknown, edmType: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`Expected finite number for ${edmType}, got ${String(value)}`);
  }
  return value === 0 ? 0 : value;
}

/**
 * Formats an OData URL literal strictly according to its schema `TypeRef`.
 * Never infers types from runtime JS values (e.g., `'2025-01-15'` on `Edm.String` stays quoted).
 */
export function formatUrlLiteral(value: unknown, typeRef: TypeRef, index: SchemaIndex): string {
  if (value === null) {
    return 'null';
  }
  if (value === undefined) {
    throw new Error('Cannot format undefined as an OData URL literal');
  }

  if (typeRef.collection) {
    if (!Array.isArray(value)) {
      throw new Error(`Expected array for collection TypeRef, got ${typeof value}`);
    }
    const elementRef: TypeRef = { ...typeRef, collection: false };
    const formatted = new Array<string>(value.length);
    for (let i = 0; i < value.length; i++) {
      formatted[i] = formatUrlLiteral(value[i], elementRef, index);
    }
    return `[${formatted.join(',')}]`;
  }

  if (typeRef.kind === 'enum') {
    const { qualifiedEnumName, memberLiteral } = resolveEnumMemberString(value, typeRef, index);
    return `${qualifiedEnumName}'${memberLiteral}'`;
  }

  if (typeRef.kind === 'complex' || typeRef.kind === 'entity') {
    throw new Error(`Cannot format ${typeRef.kind} type "${typeRef.target}" as an OData URL literal`);
  }

  const edmType = typeRef.type;

  switch (edmType) {
    case 'Edm.String':
      if (typeof value !== 'string') {
        throw new Error(`Expected string for Edm.String, got ${typeof value}`);
      }
      return escapeODataStringLiteral(value);
    case 'Edm.Guid':
      return validateEdmGuid(value);
    case 'Edm.Int32':
    case 'Edm.Int64':
    case 'Edm.Decimal':
    case 'Edm.Double':
    case 'Edm.Int16':
    case 'Edm.Byte':
    case 'Edm.SByte':
    case 'Edm.Single':
      return String(validateFiniteNumber(value, edmType));
    case 'Edm.Boolean':
      if (typeof value !== 'boolean') {
        throw new Error(`Expected boolean for Edm.Boolean, got ${typeof value}`);
      }
      return value ? 'true' : 'false';
    case 'Edm.DateTimeOffset':
      return formatEdmDateTimeOffset(value);
    case 'Edm.Date':
      return validateEdmDate(value);
    case 'Edm.TimeOfDay':
      return validateEdmTimeOfDay(value);
    case 'Edm.Duration':
      return `duration'${validateEdmDuration(value)}'`;
    case 'Edm.Binary':
      return `binary'${validateEdmBinary(value)}'`;
    case 'Edm.Stream':
      throw new Error('Edm.Stream values cannot be formatted as OData URL literals');
  }

  if (edmType.startsWith('Edm.Geography')) {
    if (typeof value !== 'string') {
      throw new Error(`Expected WKT string for ${edmType}, got ${typeof value}`);
    }
    return `geography'${value.replace(/'/g, "''")}'`;
  }

  if (edmType.startsWith('Edm.Geometry')) {
    if (typeof value !== 'string') {
      throw new Error(`Expected WKT string for ${edmType}, got ${typeof value}`);
    }
    return `geometry'${value.replace(/'/g, "''")}'`;
  }

  // Edm.Untyped: format JSON primitive scalars explicitly without guessing string dates.
  if (typeof value === 'string') {
    return escapeODataStringLiteral(value);
  }
  if (typeof value === 'number') {
    return String(validateFiniteNumber(value, 'Edm.Untyped'));
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  throw new Error(`Unsupported value for ${edmType}: ${typeof value}`);
}

function isUriSafeType(typeRef: TypeRef): boolean {
  if (typeRef.kind !== 'primitive' || typeRef.collection) {
    return false;
  }
  return typeRef.type === 'Edm.Guid' || NUMERIC_EDM_TYPES.has(typeRef.type);
}

/**
 * Formats an OData key path segment `(key)` or `(k1=v1,k2=v2)` in schema `keys` order,
 * applying `formatUrlLiteral` and `encodeODataUriComponent` per key component.
 */
export function formatKeySegment(
  entityTypeName: string,
  key: KeyInput,
  index: SchemaIndex,
): string {
  const entityType = index.getEntityType(entityTypeName);
  if (!entityType) {
    throw new Error(`Unknown entity type "${entityTypeName}"`);
  }

  const keys = entityType.keys;
  if (keys.length === 0) {
    throw new Error(`Entity type "${entityTypeName}" defines no keys`);
  }

  if (typeof key === 'string' || typeof key === 'number') {
    if (keys.length !== 1) {
      throw new Error(
        `Entity type "${entityTypeName}" has ${keys.length} keys (${keys
          .map((k) => k.name)
          .join(', ')}); expected a composite key object`,
      );
    }
    const singleKey = keys[0]!;
    const literal = formatUrlLiteral(key, singleKey.type, index);
    return isUriSafeType(singleKey.type)
      ? `(${literal})`
      : `(${encodeODataUriComponent(literal)})`;
  }

  if (
    key === null ||
    typeof key !== 'object' ||
    Array.isArray(key) ||
    key instanceof Date
  ) {
    throw new Error(
      `Invalid key value for entity type "${entityTypeName}": expected string, number, or key object`,
    );
  }

  const keyObj = key as Readonly<Record<string, unknown>>;

  for (const providedKey in keyObj) {
    let found = false;
    for (let i = 0; i < keys.length; i++) {
      if (keys[i]!.name === providedKey) {
        found = true;
        break;
      }
    }
    if (!found) {
      throw new Error(
        `Unexpected key property "${providedKey}" for entity type "${entityTypeName}"; expected [${keys
          .map((k) => k.name)
          .join(', ')}]`,
      );
    }
  }

  for (let i = 0; i < keys.length; i++) {
    const keyRef = keys[i]!;
    const val = keyObj[keyRef.name];
    if (val === undefined || val === null) {
      throw new Error(
        `Missing key property "${keyRef.name}" for entity type "${entityTypeName}"`,
      );
    }
  }

  if (keys.length === 1) {
    const singleKey = keys[0]!;
    const literal = formatUrlLiteral(keyObj[singleKey.name], singleKey.type, index);
    return isUriSafeType(singleKey.type)
      ? `(${literal})`
      : `(${encodeODataUriComponent(literal)})`;
  }

  const pairs = new Array<string>(keys.length);
  for (let i = 0; i < keys.length; i++) {
    const keyRef = keys[i]!;
    const literal = formatUrlLiteral(keyObj[keyRef.name], keyRef.type, index);
    const encodedVal = isUriSafeType(keyRef.type) ? literal : encodeODataUriComponent(literal);
    pairs[i] = `${encodeODataUriComponent(keyRef.name)}=${encodedVal}`;
  }

  return `(${pairs.join(',')})`;
}

/**
 * Formats a runtime input value into its JSON payload representation according to its schema `TypeRef`.
 */
export function formatJsonValue(
  value: unknown,
  typeRef: TypeRef,
  index: SchemaIndex,
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeRef.collection) {
    if (!Array.isArray(value)) {
      throw new Error(`Expected array for collection TypeRef, got ${typeof value}`);
    }
    const elementRef: TypeRef = { ...typeRef, collection: false };
    const out = new Array<unknown>(value.length);
    for (let i = 0; i < value.length; i++) {
      out[i] = formatJsonValue(value[i], elementRef, index);
    }
    return out;
  }

  if (typeRef.kind === 'enum') {
    const { memberLiteral } = resolveEnumMemberString(value, typeRef, index);
    return memberLiteral;
  }

  if (typeRef.kind === 'complex') {
    const complexDef = index.getComplexType(typeRef.target);
    if (!complexDef) {
      throw new Error(`Unknown complex type "${typeRef.target}"`);
    }
    if (typeof value !== 'object' || Array.isArray(value) || value instanceof Date) {
      throw new Error(
        `Expected object for complex type "${typeRef.target}", got ${typeof value}`,
      );
    }
    return formatRecordFields(
      value as Readonly<Record<string, unknown>>,
      complexDef.properties,
      index,
    );
  }

  if (typeRef.kind === 'entity') {
    const entityDef = index.getEntityType(typeRef.target);
    if (!entityDef) {
      throw new Error(`Unknown entity type "${typeRef.target}"`);
    }
    if (typeof value !== 'object' || Array.isArray(value) || value instanceof Date) {
      throw new Error(
        `Expected object for entity type "${typeRef.target}", got ${typeof value}`,
      );
    }
    return formatRecordFields(
      value as Readonly<Record<string, unknown>>,
      entityDef.properties,
      index,
    );
  }

  const edmType = typeRef.type;

  switch (edmType) {
    case 'Edm.String':
      if (typeof value !== 'string') {
        throw new Error(`Expected string for Edm.String, got ${typeof value}`);
      }
      return value;
    case 'Edm.Int32':
    case 'Edm.Int64':
    case 'Edm.Decimal':
    case 'Edm.Double':
    case 'Edm.Int16':
    case 'Edm.Byte':
    case 'Edm.SByte':
    case 'Edm.Single':
      return validateFiniteNumber(value, edmType);
    case 'Edm.Boolean':
      if (typeof value !== 'boolean') {
        throw new Error(`Expected boolean for Edm.Boolean, got ${typeof value}`);
      }
      return value;
    case 'Edm.Guid':
      return validateEdmGuid(value);
    case 'Edm.DateTimeOffset':
      return formatEdmDateTimeOffset(value);
    case 'Edm.Date':
      return validateEdmDate(value);
    case 'Edm.TimeOfDay':
      return validateEdmTimeOfDay(value);
    case 'Edm.Duration':
      return validateEdmDuration(value);
    case 'Edm.Binary':
      return validateEdmBinary(value);
    default:
      return value;
  }
}

function formatRecordFields(
  input: Readonly<Record<string, unknown>>,
  properties: Readonly<Record<string, TypeRef>>,
  index: SchemaIndex,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key in input) {
    const fieldValue = input[key];
    if (fieldValue === undefined) {
      continue;
    }
    const propType = properties[key];
    out[key] = propType ? formatJsonValue(fieldValue, propType, index) : fieldValue;
  }
  return out;
}
