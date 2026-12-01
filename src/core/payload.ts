import type { SchemaIndex } from '../schema/index-cache.js';
import type {
  EntityRefBrand,
  EntityTypeRef,
  NavigationModel,
  RuntimeOperationDef,
  ServiceModel,
  TypeRef,
} from '../schema/types.js';
import {
  encodeODataUriComponent,
  formatJsonValue,
  formatKeySegment,
  formatUrlLiteral,
  type KeyInput,
} from './codec.js';
import type { ResolvedDialectConfig } from './dialect.js';
import type { BatchOperation } from './operation.js';
import { normalizePath } from './query.js';

// ============================================================================
// Branded BatchRef Tokens (Decision 3 & 5)
// ============================================================================

export const BATCH_REF_SYMBOL: unique symbol = Symbol('odataBatchRef');

export type BatchRef<TEntityName extends string = string> = EntityRefBrand<TEntityName> & {
  readonly [BATCH_REF_SYMBOL]: true;
  readonly operation: BatchOperation<any, TEntityName, any>;
};

/**
 * Type guard checking whether a value is a branded `BatchRef` created by `createBatchRef` / `b.ref()`.
 * Never inspects strings (so `"$100 refund"` is never treated as a batch reference).
 */
export function isBatchRef(value: unknown): value is BatchRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    BATCH_REF_SYMBOL in value &&
    (value as Record<symbol, unknown>)[BATCH_REF_SYMBOL] === true
  );
}

/**
 * Creates a branded `BatchRef<TEntityName>` bound directly to a queued `BatchOperation`.
 */
export function createBatchRef<TEntityName extends string = string>(
  operation: BatchOperation<any, TEntityName, any>,
  entityTypeName?: TEntityName,
): BatchRef<TEntityName> {
  const resolvedType = (entityTypeName ??
    operation.entityTypeName ??
    operation.operation.entityTypeName ??
    '') as TEntityName;

  return {
    __odataBatchRef: resolvedType,
    [BATCH_REF_SYMBOL]: true,
    operation,
  };
}

// ============================================================================
// CRUD & Navigation Input Types (Decision 5)
// ============================================================================

export type NavBindTuple = readonly [
  entitySet: string,
  key: string | number | Record<string, string | number>,
];

export type EntityKeyInput<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> = [TModel['entities'][TEntityName]['singleKey']] extends [never]
  ? TModel['entities'][TEntityName]['keys']
  : TModel['entities'][TEntityName]['singleKey'] | TModel['entities'][TEntityName]['keys'];

type ConcreteEntityTargets<TModel extends ServiceModel> =
  TModel['entitySets'][keyof TModel['entitySets']];

type BatchRefForTarget<
  TModel extends ServiceModel,
  TTarget extends string,
> = TTarget extends ConcreteEntityTargets<TModel> ? BatchRef<TTarget> : BatchRef<string>;

type TargetEntityName<
  TModel extends ServiceModel,
  TTarget extends string,
> = TTarget extends keyof TModel['entities'] & string ? TTarget : never;

type NextNavDepth<TDepth extends readonly unknown[]> = readonly [unknown, ...TDepth];

type SingleNavBindValue<
  TModel extends ServiceModel,
  TTarget extends keyof TModel['entities'] & string,
  TMode extends 'create' | 'update',
  TDepth extends readonly unknown[],
> =
  | EntityKeyInput<TModel, TTarget>
  | NavBindTuple
  | BatchRefForTarget<TModel, TTarget>
  | { readonly '@odata.id': string }
  | (TDepth['length'] extends 3
      ? never
      : TMode extends 'create'
        ? CreateInput<TModel, TTarget, NextNavDepth<TDepth>>
        : never);

type CollectionNavBindItem<
  TModel extends ServiceModel,
  TTarget extends keyof TModel['entities'] & string,
  TDepth extends readonly unknown[],
> =
  | EntityKeyInput<TModel, TTarget>
  | NavBindTuple
  | BatchRefForTarget<TModel, TTarget>
  | { readonly '@odata.id': string }
  | (TDepth['length'] extends 3 ? never : CreateInput<TModel, TTarget, NextNavDepth<TDepth>>);

type NavCreateProps<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TDepth extends readonly unknown[],
> = {
  readonly [K in keyof TModel['entities'][TEntityName]['navigations']]?: TModel['entities'][TEntityName]['navigations'][K] extends infer TNav extends
    NavigationModel
    ? TargetEntityName<TModel, TNav['target']> extends infer TTarget extends keyof TModel['entities'] &
        string
      ? TNav['collection'] extends true
        ? readonly CollectionNavBindItem<TModel, TTarget, TDepth>[]
        : TNav['nullable'] extends true
          ? SingleNavBindValue<TModel, TTarget, 'create', TDepth> | null
          : SingleNavBindValue<TModel, TTarget, 'create', TDepth>
      : unknown
    : never;
};

type NavUpdateProps<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TDepth extends readonly unknown[],
> = {
  readonly [K in keyof TModel['entities'][TEntityName]['navigations']]?: TModel['entities'][TEntityName]['navigations'][K] extends infer TNav extends
    NavigationModel
    ? TargetEntityName<TModel, TNav['target']> extends infer TTarget extends keyof TModel['entities'] &
        string
      ? TNav['collection'] extends true
        ? readonly CollectionNavBindItem<TModel, TTarget, TDepth>[]
        : SingleNavBindValue<TModel, TTarget, 'update', TDepth> | null
      : unknown
    : never;
};

/** Typed create payload accepting scalar/complex/enum inputs plus navigation binds and deep inserts. */
export type CreateInput<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TDepth extends readonly unknown[] = [],
> = [keyof TModel['entities'][TEntityName]['navigations']] extends [never]
  ? Partial<TModel['entities'][TEntityName]['inputProperties']>
  : Partial<TModel['entities'][TEntityName]['inputProperties']> &
      NavCreateProps<TModel, TEntityName, TDepth>;

/** Typed update payload accepting partial scalar/complex/enum inputs plus navigation binds, null disassociation, and collection replacement. */
export type UpdateInput<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
  TDepth extends readonly unknown[] = [],
> = [keyof TModel['entities'][TEntityName]['navigations']] extends [never]
  ? Partial<TModel['entities'][TEntityName]['inputProperties']>
  : Partial<TModel['entities'][TEntityName]['inputProperties']> &
      NavUpdateProps<TModel, TEntityName, TDepth>;

/** Accepted entity reference inputs for `$ref` operations and entity-typed operation parameters. */
export type EntityRefParam<
  TModel extends ServiceModel,
  TEntityName extends keyof TModel['entities'] & string,
> =
  | EntityKeyInput<TModel, TEntityName>
  | NavBindTuple
  | { readonly '@odata.id': string }
  | BatchRefForTarget<TModel, TEntityName>
  | Partial<TModel['entities'][TEntityName]['inputProperties']>
  | Partial<TModel['entities'][TEntityName]['properties']>;

// ============================================================================
// Internal Helpers
// ============================================================================

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

function isODataIdObject(value: unknown): value is { readonly '@odata.id': string } {
  return (
    isPlainRecord(value) &&
    '@odata.id' in value &&
    typeof value['@odata.id'] === 'string'
  );
}

function isNavBindTuple(value: unknown): value is NavBindTuple {
  if (!Array.isArray(value) || value.length !== 2) {
    return false;
  }
  const [setName, key] = value;
  if (typeof setName !== 'string' || setName.length === 0) {
    return false;
  }
  return (
    typeof key === 'string' ||
    typeof key === 'number' ||
    isPlainRecord(key)
  );
}

function isExactCompositeKeyObject(
  value: Record<string, unknown>,
  entityTypeName: string,
  index: SchemaIndex,
): value is Record<string, string | number> {
  const entityDef = index.getEntityType(entityTypeName);
  if (!entityDef || entityDef.keys.length <= 1) {
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length !== entityDef.keys.length) {
    return false;
  }
  return entityDef.keys.every((k) => {
    const v = value[k.name];
    return typeof v === 'string' || typeof v === 'number';
  });
}

function resolveUniqueEntitySetForType(
  index: SchemaIndex,
  entityTypeName: string,
): string | undefined {
  const entityDef = index.getEntityType(entityTypeName);
  if (entityDef?.abstract) {
    return undefined;
  }
  const sets = index.getEntitySetsForType(entityTypeName);
  return sets.length === 1 ? sets[0] : undefined;
}

function resolveTargetEntitySet(
  index: SchemaIndex,
  fromContainer: string | undefined,
  navName: string,
  targetEntityType: string,
): string | undefined {
  if (fromContainer) {
    return index.resolveNavigationTargetEntitySet(fromContainer, navName, targetEntityType);
  }
  return resolveUniqueEntitySetForType(index, targetEntityType);
}

function resolveTupleBindingSegment(
  tuple: NavBindTuple,
  fallbackTargetEntityType: string,
  index: SchemaIndex,
): string {
  const [entitySet, key] = tuple;
  const setDef = index.getEntitySet(entitySet) ?? index.getSingleton(entitySet);
  const keyEntityType = setDef?.entityType ?? fallbackTargetEntityType;
  return `${entitySet}${formatKeySegment(keyEntityType, key, index)}`;
}

function formatKeyRefSegment(
  entitySet: string,
  key: KeyInput,
  entityTypeName: string,
  index: SchemaIndex,
): string {
  return `${entitySet}${formatKeySegment(entityTypeName, key, index)}`;
}

// ============================================================================
// Entity Create / Update Payload Serialization
// ============================================================================

export type SerializeEntityPayloadOptions = {
  readonly mode: 'create' | 'update';
  readonly entityTypeName: string;
  readonly containerName?: string;
  readonly data: Readonly<Record<string, unknown>>;
  readonly index: SchemaIndex;
  readonly dialect: ResolvedDialectConfig;
};

export type SerializedEntityPayload = {
  readonly body: Record<string, unknown>;
  readonly hasBodyFields: boolean;
  readonly hasBatchRefs: boolean;
  readonly nullNavDeletes: readonly string[];
};

const EMPTY_STRING_ARRAY: readonly string[] = Object.freeze([]);
const DEFAULT_INLINE_DIALECT: ResolvedDialectConfig = {
  preset: 'odata-4.01',
  odataVersion: '4.01',
  odataMaxVersion: '4.01',
  batchPathMode: 'service-relative',
  nullNavMode: 'patch-null',
  defaultHeaders: {},
};

function serializeBindValue(
  entityTypeName: string,
  containerName: string | undefined,
  navName: string,
  navTarget: string,
  value: unknown,
  index: SchemaIndex,
  dialect: ResolvedDialectConfig,
  onBatchRef: () => void,
): { readonly kind: 'bind'; readonly value: string | BatchRef } | { readonly kind: 'deep'; readonly value: Record<string, unknown> } {
  if (isBatchRef(value)) {
    onBatchRef();
    return { kind: 'bind', value };
  }

  if (isODataIdObject(value)) {
    return { kind: 'bind', value: value['@odata.id'] };
  }

  if (isNavBindTuple(value)) {
    return { kind: 'bind', value: resolveTupleBindingSegment(value, navTarget, index) };
  }

  if (typeof value === 'string' || typeof value === 'number') {
    const targetSet = resolveTargetEntitySet(index, containerName, navName, navTarget);
    if (!targetSet) {
      throw new Error(
        `Cannot bind navigation "${navName}" on "${entityTypeName}" using a bare key because target type "${navTarget}" is abstract or has no unique entity set. Pass an explicit [entitySet, key] tuple, BatchRef, or deep-insert object.`,
      );
    }
    return { kind: 'bind', value: formatKeyRefSegment(targetSet, value, navTarget, index) };
  }

  if (isPlainRecord(value)) {
    if (isExactCompositeKeyObject(value, navTarget, index)) {
      const targetSet = resolveTargetEntitySet(index, containerName, navName, navTarget);
      if (!targetSet) {
        throw new Error(
          `Cannot bind navigation "${navName}" on "${entityTypeName}" using a composite key because target type "${navTarget}" is abstract or has no unique entity set. Pass an explicit [entitySet, key] tuple or BatchRef.`,
        );
      }
      return { kind: 'bind', value: formatKeyRefSegment(targetSet, value, navTarget, index) };
    }

    const targetSet = resolveTargetEntitySet(index, containerName, navName, navTarget);
    const explicitODataType =
      typeof value['@odata.type'] === 'string'
        ? value['@odata.type'].replace(/^#/, '')
        : undefined;
    const deepEntityType =
      explicitODataType && index.getEntityType(explicitODataType)
        ? explicitODataType
        : navTarget;
    const nested = serializeEntityPayload({
      mode: 'create',
      entityTypeName: deepEntityType,
      ...(targetSet !== undefined ? { containerName: targetSet } : {}),
      data: value,
      index,
      dialect,
    });
    if (nested.hasBatchRefs) {
      onBatchRef();
    }
    return { kind: 'deep', value: nested.body };
  }

  throw new Error(
    `Unsupported navigation value for "${navName}" on "${entityTypeName}": got ${typeof value}`,
  );
}

/**
 * Serializes a create or update payload into an OData JSON request body using schema `TypeRef`s,
 * `@odata.bind` bindings (supporting bare keys, `[entitySet, key]` tuples, `BatchRef`s, and
 * deep inserts), and dialect-aware null single-navigation handling (`patch-null` vs `delete-ref`).
 */
export function serializeEntityPayload(
  options: SerializeEntityPayloadOptions,
): SerializedEntityPayload {
  const { mode, entityTypeName, containerName, data, index, dialect } = options;
  const entityDef = index.getEntityType(entityTypeName);
  if (!entityDef) {
    throw new Error(`Unknown entity type "${entityTypeName}"`);
  }

  const body: Record<string, unknown> = {};
  let nullNavDeletes: string[] | undefined;
  let hasBodyFields = false;
  let hasBatchRefs = false;
  const markBatchRef = (): void => {
    hasBatchRefs = true;
  };

  for (const key in data) {
    const rawValue = data[key];
    if (rawValue === undefined) {
      continue;
    }

    const navDef = entityDef.navigations[key];
    if (navDef) {
      if (!navDef.collection) {
        if (rawValue === null) {
          if (mode === 'update' && dialect.nullNavMode === 'delete-ref') {
            if (!nullNavDeletes) {
              nullNavDeletes = [key];
            } else {
              nullNavDeletes.push(key);
            }
          } else {
            body[`${key}@odata.bind`] = null;
            hasBodyFields = true;
          }
          continue;
        }

        // Fast-path common single navigation bind shapes without allocating { kind, value }
        if (isBatchRef(rawValue)) {
          hasBatchRefs = true;
          body[`${key}@odata.bind`] = rawValue;
          hasBodyFields = true;
          continue;
        }
        if (typeof rawValue === 'string' || typeof rawValue === 'number') {
          const targetSet = resolveTargetEntitySet(index, containerName, key, navDef.target);
          if (!targetSet) {
            throw new Error(
              `Cannot bind navigation "${key}" on "${entityTypeName}" using a bare key because target type "${navDef.target}" is abstract or has no unique entity set. Pass an explicit [entitySet, key] tuple, BatchRef, or deep-insert object.`,
            );
          }
          body[`${key}@odata.bind`] = formatKeyRefSegment(targetSet, rawValue, navDef.target, index);
          hasBodyFields = true;
          continue;
        }

        const serialized = serializeBindValue(
          entityTypeName,
          containerName,
          key,
          navDef.target,
          rawValue,
          index,
          dialect,
          markBatchRef,
        );
        if (serialized.kind === 'bind') {
          body[`${key}@odata.bind`] = serialized.value;
        } else {
          body[key] = serialized.value;
        }
        hasBodyFields = true;
        continue;
      }

      // Collection navigation
      if (!Array.isArray(rawValue)) {
        throw new Error(
          `Expected array for collection navigation "${key}" on "${entityTypeName}"`,
        );
      }

      if (rawValue.length === 0) {
        body[key] = [];
        hasBodyFields = true;
        continue;
      }

      const items = new Array<ReturnType<typeof serializeBindValue>>(rawValue.length);
      let hasBind = false;
      let hasDeep = false;
      for (let i = 0; i < rawValue.length; i++) {
        const item = serializeBindValue(
          entityTypeName,
          containerName,
          key,
          navDef.target,
          rawValue[i],
          index,
          dialect,
          markBatchRef,
        );
        items[i] = item;
        if (item.kind === 'bind') {
          hasBind = true;
        } else {
          hasDeep = true;
        }
      }

      if (hasBind && !hasDeep) {
        const binds = new Array<string | BatchRef>(items.length);
        for (let i = 0; i < items.length; i++) {
          binds[i] = (items[i] as { readonly kind: 'bind'; readonly value: string | BatchRef }).value;
        }
        body[`${key}@odata.bind`] = binds;
      } else if (hasDeep && !hasBind) {
        const deeps = new Array<Record<string, unknown>>(items.length);
        for (let i = 0; i < items.length; i++) {
          deeps[i] = (items[i] as { readonly kind: 'deep'; readonly value: Record<string, unknown> }).value;
        }
        body[key] = deeps;
      } else {
        const mixed = new Array<unknown>(items.length);
        for (let i = 0; i < items.length; i++) {
          const item = items[i]!;
          mixed[i] = item.kind === 'bind' ? { '@odata.id': item.value } : item.value;
        }
        body[key] = mixed;
      }
      hasBodyFields = true;
      continue;
    }

    const propType = entityDef.properties[key];
    if (propType) {
      body[key] = formatJsonValue(rawValue, propType, index);
      hasBodyFields = true;
      continue;
    }

    // Preserve annotations or extra fields without inspecting '$' prefixes
    body[key] = rawValue;
    hasBodyFields = true;
  }

  return {
    body,
    hasBodyFields,
    hasBatchRefs,
    nullNavDeletes: nullNavDeletes ?? EMPTY_STRING_ARRAY,
  };
}

// ============================================================================
// BatchRef Resolution in Serialized Payloads
// ============================================================================

/**
 * Recursively replaces `BatchRef` instances in a serialized payload (including nested objects,
 * `@odata.bind` values/arrays, and action payloads) using `resolveRef`.
 * Regular strings (such as `"$100 refund"`) are never inspected or modified.
 */
export function resolveBatchRefsInPayload(
  body: Readonly<Record<string, unknown>>,
  resolveRef: (ref: BatchRef) => string,
): Record<string, unknown>;
export function resolveBatchRefsInPayload(
  body: unknown,
  resolveRef: (ref: BatchRef) => string,
): unknown;
export function resolveBatchRefsInPayload(
  body: unknown,
  resolveRef: (ref: BatchRef) => string,
): unknown {
  if (typeof body !== 'object' || body === null) {
    return body;
  }

  if (isBatchRef(body)) {
    return resolveRef(body);
  }

  if (Array.isArray(body)) {
    const len = body.length;
    let next: unknown[] | undefined;
    for (let i = 0; i < len; i++) {
      const item = body[i];
      const resolved =
        typeof item === 'object' && item !== null
          ? resolveBatchRefsInPayload(item, resolveRef)
          : item;
      if (next) {
        next[i] = resolved;
      } else if (resolved !== item) {
        next = body.slice(0, i);
        next.length = len;
        next[i] = resolved;
      }
    }
    return next ?? body;
  }

  if (body instanceof Date) {
    return body;
  }

  const record = body as Record<string, unknown>;
  let next: Record<string, unknown> | undefined;
  for (const key in record) {
    const val = record[key];
    const resolved =
      typeof val === 'object' && val !== null
        ? resolveBatchRefsInPayload(val, resolveRef)
        : val;
    if (next) {
      next[key] = resolved;
    } else if (resolved !== val) {
      next = {};
      for (const prevKey in record) {
        if (prevKey === key) {
          break;
        }
        next[prevKey] = record[prevKey];
      }
      next[key] = resolved;
    }
  }
  return next ?? record;
}

// ============================================================================
// $ref Payload & Entity Reference Resolution
// ============================================================================

/**
 * Serializes an OData `$ref` JSON payload `{ '@odata.id': ... }` handling single and composite keys.
 */
export function serializeRefPayload(
  entitySet: string,
  key: KeyInput,
  baseUrlOrRelative: string | undefined,
  index: SchemaIndex,
): { readonly '@odata.id': string } {
  const setDef = index.getEntitySet(entitySet) ?? index.getSingleton(entitySet);
  const entityTypeName = setDef ? setDef.entityType : entitySet;
  const segment = `${entitySet}${formatKeySegment(entityTypeName, key, index)}`;
  const odataId = baseUrlOrRelative ? normalizePath(baseUrlOrRelative, segment) : segment;
  return { '@odata.id': odataId };
}

function extractEntityKeysFromRecord(
  record: Record<string, unknown>,
  entityTypeName: string,
  index: SchemaIndex,
): KeyInput | undefined {
  const entityDef = index.getEntityType(entityTypeName);
  if (!entityDef || entityDef.keys.length === 0) {
    return undefined;
  }

  if (entityDef.keys.length === 1) {
    const keyName = entityDef.keys[0]!.name;
    const keyVal = record[keyName];
    if (typeof keyVal === 'string' || typeof keyVal === 'number') {
      return keyVal;
    }
    return undefined;
  }

  const composite: Record<string, string | number> = {};
  for (const keyRef of entityDef.keys) {
    const keyVal = record[keyRef.name];
    if (typeof keyVal !== 'string' && typeof keyVal !== 'number') {
      return undefined;
    }
    composite[keyRef.name] = keyVal;
  }
  return composite;
}

/**
 * Resolves an `EntityRefParam` (key, `[entitySet, key]`, `{ '@odata.id' }`, `BatchRef`, or entity record)
 * into an OData ID string or `BatchRef`.
 */
export function resolveEntityRefToODataId(
  ref: unknown,
  targetEntityType: string,
  targetContainerHint: string | undefined,
  baseUrlOrRelative: string | undefined,
  index: SchemaIndex,
): string | BatchRef {
  if (isBatchRef(ref)) {
    return ref;
  }

  if (isODataIdObject(ref)) {
    return ref['@odata.id'];
  }

  if (isNavBindTuple(ref)) {
    const segment = resolveTupleBindingSegment(ref, targetEntityType, index);
    return baseUrlOrRelative ? normalizePath(baseUrlOrRelative, segment) : segment;
  }

  if (typeof ref === 'string' || typeof ref === 'number') {
    const entitySet = targetContainerHint ?? resolveUniqueEntitySetForType(index, targetEntityType);
    if (!entitySet) {
      throw new Error(
        `Cannot resolve entity reference for "${targetEntityType}" from bare key because target is abstract or ambiguous. Pass [entitySet, key], { '@odata.id' }, or BatchRef.`,
      );
    }
    return serializeRefPayload(entitySet, ref, baseUrlOrRelative, index)['@odata.id'];
  }

  if (isPlainRecord(ref)) {
    const extracted = extractEntityKeysFromRecord(ref, targetEntityType, index);
    if (extracted !== undefined) {
      const entitySet =
        targetContainerHint ?? resolveUniqueEntitySetForType(index, targetEntityType);
      if (!entitySet) {
        throw new Error(
          `Cannot resolve entity reference for "${targetEntityType}" because target is abstract or ambiguous. Pass [entitySet, key], { '@odata.id' }, or BatchRef.`,
        );
      }
      return serializeRefPayload(entitySet, extracted, baseUrlOrRelative, index)['@odata.id'];
    }
  }

  throw new Error(`Invalid entity reference value for "${targetEntityType}"`);
}

// ============================================================================
// Action & Function Parameter Serialization
// ============================================================================

function serializeEntityOperationParam(
  rawValue: unknown,
  paramType: EntityTypeRef,
  baseUrlOrRelative: string | undefined,
  index: SchemaIndex,
  onBatchRef: () => void,
  preferODataIdFromKeys = false,
): unknown {
  if (rawValue === null) {
    return null;
  }

  if (isBatchRef(rawValue)) {
    onBatchRef();
    return { '@odata.id': rawValue };
  }

  if (isODataIdObject(rawValue)) {
    return { '@odata.id': rawValue['@odata.id'] };
  }

  if (
    typeof rawValue === 'string' ||
    typeof rawValue === 'number' ||
    isNavBindTuple(rawValue)
  ) {
    const resolved = resolveEntityRefToODataId(
      rawValue,
      paramType.target ?? '',
      undefined,
      baseUrlOrRelative,
      index,
    );
    return { '@odata.id': resolved };
  }

  if (isPlainRecord(rawValue)) {
    const entityTypeName = paramType.target ?? '';
    const entityDef = index.getEntityType(entityTypeName);
    if (entityDef) {
      const keys = entityDef.keys;
      const keySet = new Set(keys.map((k) => k.name));
      const providedKeys = Object.keys(rawValue);
      const isKeysOnly =
        keys.length > 0 &&
        providedKeys.length === keys.length &&
        providedKeys.every((k) => keySet.has(k));

      if (isKeysOnly || (preferODataIdFromKeys && extractEntityKeysFromRecord(rawValue, entityTypeName, index) !== undefined)) {
        const resolved = resolveEntityRefToODataId(
          rawValue,
          entityTypeName,
          undefined,
          baseUrlOrRelative,
          index,
        );
        return { '@odata.id': resolved };
      }

      // Entity payload passed inline (e.g., unbound/new entity parameter)
      const serialized = serializeEntityPayload({
        mode: 'create',
        entityTypeName,
        data: rawValue,
        index,
        dialect: DEFAULT_INLINE_DIALECT,
      });
      if (serialized.hasBatchRefs) {
        onBatchRef();
      }
      return serialized.body;
    }
  }

  throw new Error(
    `Invalid entity parameter value for type "${paramType.target ?? 'unknown'}"`,
  );
}

/**
 * Serializes OData Action POST body parameters according to `RuntimeOperationDef`,
 * transforming entity/navigation references into `{ '@odata.id': ... }` (or inline entities),
 * skipping `undefined` optional parameters, and formatting values via `EdmCodec`.
 */
export function serializeActionBody(
  params: Readonly<Record<string, unknown>> | undefined,
  opDef: RuntimeOperationDef,
  baseUrl: string | undefined,
  index: SchemaIndex,
): { readonly body: Record<string, unknown>; readonly hasBatchRefs: boolean } {
  if (!params) {
    return { body: {}, hasBatchRefs: false };
  }

  const body: Record<string, unknown> = {};
  let hasBatchRefs = false;
  const markBatchRef = (): void => {
    hasBatchRefs = true;
  };

  for (const paramName in opDef.parameters) {
    const paramType = opDef.parameters[paramName]!;
    const rawValue = params[paramName];
    if (rawValue === undefined) {
      continue;
    }
    if (rawValue === null) {
      body[paramName] = null;
      continue;
    }

    if (paramType.kind === 'entity') {
      if (paramType.collection) {
        if (!Array.isArray(rawValue)) {
          throw new Error(`Expected array for collection entity parameter "${paramName}"`);
        }
        const elemType: EntityTypeRef = { ...paramType, collection: false };
        body[paramName] = rawValue.map((item) =>
          serializeEntityOperationParam(item, elemType, baseUrl, index, markBatchRef),
        );
      } else {
        body[paramName] = serializeEntityOperationParam(
          rawValue,
          paramType,
          baseUrl,
          index,
          markBatchRef,
        );
      }
      continue;
    }

    body[paramName] = formatJsonValue(rawValue, paramType, index);
  }

  return { body, hasBatchRefs };
}

/**
 * Serializes an OData Function call segment `OpName(p1=...,p2=...)` (plus parameter-alias
 * query string `?@p=...` when entity, complex, or collection parameters are supplied).
 * Zero-parameter calls serialize cleanly as `OpName()`.
 */
export function serializeFunctionCallSegment(
  opName: string,
  params: Readonly<Record<string, unknown>> | undefined,
  opDef: RuntimeOperationDef,
  index: SchemaIndex,
): string {
  if (!params) {
    return `${opName}()`;
  }

  const argParts: string[] = [];
  const aliasParts: string[] = [];

  for (const paramName in opDef.parameters) {
    const paramType = opDef.parameters[paramName]!;
    const rawValue = params[paramName];
    if (rawValue === undefined) {
      continue;
    }

    if (rawValue === null) {
      argParts.push(`${paramName}=null`);
      continue;
    }

    if (
      paramType.kind === 'entity' ||
      paramType.kind === 'complex' ||
      paramType.collection === true
    ) {
      let aliasValue: unknown;
      if (paramType.kind === 'entity') {
        if (paramType.collection) {
          if (!Array.isArray(rawValue)) {
            throw new Error(`Expected array for collection entity parameter "${paramName}"`);
          }
          const elemType: EntityTypeRef = { ...paramType, collection: false };
          aliasValue = rawValue.map((item) =>
            serializeEntityOperationParam(
              item,
              elemType,
              undefined,
              index,
              () => {
                throw new Error(`BatchRef cannot be used in function URL parameter "${paramName}"`);
              },
              true,
            ),
          );
        } else {
          aliasValue = serializeEntityOperationParam(
            rawValue,
            paramType,
            undefined,
            index,
            () => {
              throw new Error(`BatchRef cannot be used in function URL parameter "${paramName}"`);
            },
            true,
          );
        }
      } else {
        aliasValue = formatJsonValue(rawValue, paramType, index);
      }

      const aliasName = `@${paramName}`;
      argParts.push(`${paramName}=${aliasName}`);
      aliasParts.push(`${aliasName}=${encodeODataUriComponent(JSON.stringify(aliasValue))}`);
      continue;
    }

    const literal = formatUrlLiteral(rawValue, paramType, index);
    argParts.push(`${paramName}=${encodeODataUriComponent(literal)}`);
  }

  const callExpr = `${opName}(${argParts.join(',')})`;
  return aliasParts.length > 0 ? `${callExpr}?${aliasParts.join('&')}` : callExpr;
}
