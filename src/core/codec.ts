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
  return `'${value.replace(/'/g, "''")}'`;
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

function resolveEnumMemberString(
  value: unknown,
  typeRef: EnumTypeRef,
  index: SchemaIndex,
): { readonly qualifiedEnumName: string; readonly memberLiteral: string } {
  const enumDef = lookupEnumDef(typeRef.target, index);
  if (!enumDef) {
    throw new Error(`Unknown enum type "${typeRef.target}"`);
  }

  const qualifiedEnumName = resolveEnumQualifiedName(typeRef, enumDef, index);
  const members = enumDef.members;

  if (typeof value === 'string') {
    if (Object.prototype.hasOwnProperty.call(members, value)) {
      return { qualifiedEnumName, memberLiteral: value };
    }
    if (enumDef.isFlags && value.includes(',')) {
      const parts = value.split(',').map((part) => part.trim());
      if (
        parts.length > 0 &&
        parts.every((part) => part.length > 0 && Object.prototype.hasOwnProperty.call(members, part))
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

    const entries = Object.entries(members);
    for (const [memberName, memberValue] of entries) {
      if (memberValue === value) {
        return { qualifiedEnumName, memberLiteral: memberName };
      }
    }

    if (enumDef.isFlags && value > 0) {
      let remaining = value;
      const matched: string[] = [];

      // Prefer single-bit flags first to produce canonical flag combinations (e.g., Read,Write).
      for (const [memberName, memberValue] of entries) {
        if (
          memberValue > 0 &&
          (memberValue & (memberValue - 1)) === 0 &&
          (remaining & memberValue) === memberValue
        ) {
          matched.push(memberName);
          remaining &= ~memberValue;
        }
      }

      if (remaining !== 0) {
        const multiBitEntries = entries
          .filter(([, memberValue]) => memberValue > 0 && (memberValue & (memberValue - 1)) !== 0)
          .sort((a, b) => b[1] - a[1]);

        for (const [memberName, memberValue] of multiBitEntries) {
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
    const formatted = value.map((item) => formatUrlLiteral(item, elementRef, index));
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

  if (edmType === 'Edm.String') {
    if (typeof value !== 'string') {
      throw new Error(`Expected string for Edm.String, got ${typeof value}`);
    }
    return escapeODataStringLiteral(value);
  }

  if (edmType === 'Edm.Boolean') {
    if (typeof value !== 'boolean') {
      throw new Error(`Expected boolean for Edm.Boolean, got ${typeof value}`);
    }
    return value ? 'true' : 'false';
  }

  if (NUMERIC_EDM_TYPES.has(edmType)) {
    return String(validateFiniteNumber(value, edmType));
  }

  if (edmType === 'Edm.Guid') {
    return validateEdmGuid(value);
  }

  if (edmType === 'Edm.Date') {
    return validateEdmDate(value);
  }

  if (edmType === 'Edm.DateTimeOffset') {
    return formatEdmDateTimeOffset(value);
  }

  if (edmType === 'Edm.TimeOfDay') {
    return validateEdmTimeOfDay(value);
  }

  if (edmType === 'Edm.Duration') {
    return `duration'${validateEdmDuration(value)}'`;
  }

  if (edmType === 'Edm.Binary') {
    return `binary'${validateEdmBinary(value)}'`;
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

  if (edmType === 'Edm.Stream') {
    throw new Error('Edm.Stream values cannot be formatted as OData URL literals');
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
    return `(${encodeODataUriComponent(literal)})`;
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
  const providedKeys = Object.keys(keyObj);
  const expectedKeyNames = new Set(keys.map((k) => k.name));

  for (const providedKey of providedKeys) {
    if (!expectedKeyNames.has(providedKey)) {
      throw new Error(
        `Unexpected key property "${providedKey}" for entity type "${entityTypeName}"; expected [${keys
          .map((k) => k.name)
          .join(', ')}]`,
      );
    }
  }

  for (const keyRef of keys) {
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
    return `(${encodeODataUriComponent(literal)})`;
  }

  const pairs = keys.map((keyRef) => {
    const literal = formatUrlLiteral(keyObj[keyRef.name], keyRef.type, index);
    return `${encodeODataUriComponent(keyRef.name)}=${encodeODataUriComponent(literal)}`;
  });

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
    return value.map((item) => formatJsonValue(item, elementRef, index));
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

  if (edmType === 'Edm.DateTimeOffset') {
    return formatEdmDateTimeOffset(value);
  }

  if (edmType === 'Edm.Date') {
    return validateEdmDate(value);
  }

  if (edmType === 'Edm.Boolean') {
    if (typeof value !== 'boolean') {
      throw new Error(`Expected boolean for Edm.Boolean, got ${typeof value}`);
    }
    return value;
  }

  if (NUMERIC_EDM_TYPES.has(edmType)) {
    return validateFiniteNumber(value, edmType);
  }

  if (edmType === 'Edm.Guid') {
    return validateEdmGuid(value);
  }

  if (edmType === 'Edm.TimeOfDay') {
    return validateEdmTimeOfDay(value);
  }

  if (edmType === 'Edm.Duration') {
    return validateEdmDuration(value);
  }

  if (edmType === 'Edm.Binary') {
    return validateEdmBinary(value);
  }

  if (edmType === 'Edm.String') {
    if (typeof value !== 'string') {
      throw new Error(`Expected string for Edm.String, got ${typeof value}`);
    }
    return value;
  }

  return value;
}

function formatRecordFields(
  input: Readonly<Record<string, unknown>>,
  properties: Readonly<Record<string, TypeRef>>,
  index: SchemaIndex,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, fieldValue] of Object.entries(input)) {
    if (fieldValue === undefined) {
      continue;
    }
    const propType = properties[key];
    if (propType) {
      out[key] = formatJsonValue(fieldValue, propType, index);
    } else {
      out[key] = fieldValue;
    }
  }
  return out;
}
