// ============================================================================
// Edm Primitive Representation & Aliases (Decision 2)
// ============================================================================

/** OData `Edm.Date` output/input string alias (`YYYY-MM-DD`). */
export type EdmDate = string;

/** OData `Edm.DateTimeOffset` ISO-8601 output string alias. */
export type EdmDateTimeOffset = string;

/** OData `Edm.TimeOfDay` string alias (`HH:MM:SS[.fffffff]`). */
export type EdmTimeOfDay = string;

/** OData `Edm.Duration` ISO-8601 duration string alias. */
export type EdmDuration = string;

/** OData `Edm.Guid` UUID string alias. */
export type EdmGuid = string;

/** OData `Edm.Binary` base64 string alias. */
export type EdmBinary = string;

/** Numeric OData 4.01 primitive type names mapped to `number`. */
export type EdmNumericPrimitiveName =
  | 'Edm.Byte'
  | 'Edm.SByte'
  | 'Edm.Int16'
  | 'Edm.Int32'
  | 'Edm.Int64'
  | 'Edm.Single'
  | 'Edm.Double'
  | 'Edm.Decimal';

/** Spatial OData 4.01 Geography primitive type names. */
export type EdmGeographyPrimitiveName =
  | 'Edm.Geography'
  | 'Edm.GeographyPoint'
  | 'Edm.GeographyLineString'
  | 'Edm.GeographyPolygon'
  | 'Edm.GeographyMultiPoint'
  | 'Edm.GeographyMultiLineString'
  | 'Edm.GeographyMultiPolygon'
  | 'Edm.GeographyCollection';

/** Spatial OData 4.01 Geometry primitive type names. */
export type EdmGeometryPrimitiveName =
  | 'Edm.Geometry'
  | 'Edm.GeometryPoint'
  | 'Edm.GeometryLineString'
  | 'Edm.GeometryPolygon'
  | 'Edm.GeometryMultiPoint'
  | 'Edm.GeometryMultiLineString'
  | 'Edm.GeometryMultiPolygon'
  | 'Edm.GeometryCollection';

/** Full OData 4.01 `Edm.*` primitive type union. */
export type EdmPrimitiveName =
  | 'Edm.String'
  | 'Edm.Boolean'
  | EdmNumericPrimitiveName
  | 'Edm.Date'
  | 'Edm.DateTimeOffset'
  | 'Edm.TimeOfDay'
  | 'Edm.Duration'
  | 'Edm.Guid'
  | 'Edm.Binary'
  | 'Edm.Stream'
  | EdmGeographyPrimitiveName
  | EdmGeometryPrimitiveName
  | 'Edm.Untyped';

// ============================================================================
// Runtime Type References & Schema IR (Decision 4)
// ============================================================================

export type PrimitiveTypeRef = {
  readonly kind: 'primitive';
  readonly type: EdmPrimitiveName;
  readonly nullable?: boolean;
  readonly collection?: boolean;
};

export type EnumTypeRef = {
  readonly kind: 'enum';
  readonly target: string;
  readonly nullable?: boolean;
  readonly collection?: boolean;
};

export type ComplexTypeRef = {
  readonly kind: 'complex';
  readonly target: string;
  readonly nullable?: boolean;
  readonly collection?: boolean;
};

export type EntityTypeRef = {
  readonly kind: 'entity';
  readonly target: string;
  readonly nullable?: boolean;
  readonly collection?: boolean;
};

/** Discriminated union of all runtime schema type references. */
export type TypeRef =
  | PrimitiveTypeRef
  | EnumTypeRef
  | ComplexTypeRef
  | EntityTypeRef;

/** Entity key property reference in `RuntimeSchema`. */
export type RuntimeKeyRef = {
  readonly name: string;
  readonly type: TypeRef;
};

/** Navigation property definition in `RuntimeSchema`. */
export type RuntimeNavigationDef = {
  readonly target: string;
  readonly collection: boolean;
  readonly nullable?: boolean;
};

/** Action or function definition in `RuntimeSchema`. */
export type RuntimeOperationDef = {
  readonly kind: 'action' | 'function';
  readonly name: string;
  readonly namespace?: string;
  readonly isBound: boolean;
  readonly bindingParameterName?: string;
  readonly bindingEntityType?: string;
  readonly bindingCollection?: boolean;
  readonly parameters: Readonly<Record<string, TypeRef>>;
  readonly returnType?: TypeRef;
};

/** Enum type definition in `RuntimeSchema`. */
export type RuntimeEnumDef = {
  readonly isFlags: boolean;
  readonly members: Readonly<Record<string, number>>;
  readonly namespace?: string;
};

/** Complex type definition in `RuntimeSchema`. */
export type RuntimeComplexTypeDef = {
  readonly baseType?: string;
  readonly properties: Readonly<Record<string, TypeRef>>;
  readonly navigations?: Readonly<Record<string, RuntimeNavigationDef>>;
};

/** Entity type definition in `RuntimeSchema`. */
export type RuntimeEntityTypeDef = {
  readonly baseType?: string;
  readonly abstract?: boolean;
  readonly keys: readonly RuntimeKeyRef[];
  readonly properties: Readonly<Record<string, TypeRef>>;
  readonly navigations: Readonly<Record<string, RuntimeNavigationDef>>;
};

/** EntitySet definition in `RuntimeSchema`. */
export type RuntimeEntitySetDef = {
  readonly entityType: string;
  readonly navigationBindings?: Readonly<Record<string, string>>;
};

/** Singleton definition in `RuntimeSchema`. */
export type RuntimeSingletonDef = {
  readonly entityType: string;
  readonly navigationBindings?: Readonly<Record<string, string>>;
};

/** Compact runtime metadata IR consumed by `SchemaIndex`, `EdmCodec`, and `OdataClient`. */
export type RuntimeSchema = {
  readonly namespace: string;
  readonly alias?: string;
  readonly enums: Readonly<Record<string, RuntimeEnumDef>>;
  readonly complexTypes: Readonly<Record<string, RuntimeComplexTypeDef>>;
  readonly entityTypes: Readonly<Record<string, RuntimeEntityTypeDef>>;
  readonly entitySets: Readonly<Record<string, RuntimeEntitySetDef>>;
  readonly singletons: Readonly<Record<string, RuntimeSingletonDef>>;
  readonly actions: readonly RuntimeOperationDef[];
  readonly functions: readonly RuntimeOperationDef[];
  readonly actionImports: Readonly<Record<string, string>>;
  readonly functionImports: Readonly<Record<string, string>>;
};

// ============================================================================
// Compile-Time ServiceModel Contract (Decision 4 & 6)
// ============================================================================

/** Categorized property kinds used to constrain filter operators in `FilterBuilder`. */
export type FilterPropKind =
  | 'string'
  | 'number'
  | 'boolean'
  | 'date'
  | 'datetimeoffset'
  | 'timeofday'
  | 'duration'
  | 'guid'
  | 'binary'
  | 'enum'
  | 'complex'
  | 'untyped';

/** Per-property filter descriptor capturing kind, accepted input type, and nullability. */
export type FilterPropDescriptor<
  TKind extends FilterPropKind = FilterPropKind,
  TInput = unknown,
  TNullable extends boolean = boolean
> = {
  readonly kind: TKind;
  readonly input: TInput;
  readonly nullable: TNullable;
};

/** Typed signature descriptor for an OData action or function. */
export type OperationModel<
  TParams = Record<string, unknown>,
  TReturn = unknown
> = {
  readonly params: TParams;
  readonly returnType: TReturn;
};

/** Compile-time navigation metadata for an entity type. */
export type NavigationModel = {
  readonly target: string;
  readonly collection: boolean;
  readonly nullable: boolean;
};

/** Structural marker allowing branded `BatchRef<TTarget>` values in entity parameters. */
export type EntityRefBrand<TTarget extends string = string> = {
  readonly __odataBatchRef: TTarget;
};

/** Accepted input values when passing an entity reference as an operation parameter. */
export type EntityParamRef<
  TTarget extends string = string,
  TKey = string | number,
  TInput = object
> =
  | TKey
  | readonly [string, TKey]
  | { readonly '@odata.id': string }
  | EntityRefBrand<TTarget>
  | TInput;

/**
 * Compile-time model for a single flattened entity type.
 *
 * Uses `object` for `properties`, `inputProperties`, and operation `params` constraints so
 * pre-resolved `interface` declarations from generated schemas satisfy `EntityModel` directly.
 */
export type EntityModel = {
  readonly properties: object;
  readonly inputProperties: object;
  readonly filterProps: Record<string, FilterPropDescriptor>;
  readonly keys: Record<string, string | number>;
  readonly singleKey: string | number;
  readonly navigations: Record<string, NavigationModel>;
  readonly entityActions: Record<string, OperationModel<object, unknown>>;
  readonly collectionActions: Record<string, OperationModel<object, unknown>>;
  readonly entityFunctions: Record<string, OperationModel<object, unknown>>;
  readonly collectionFunctions: Record<string, OperationModel<object, unknown>>;
};

/**
 * Root compile-time service contract pairing a `TypedSchema` with `OdataClient`.
 */
export type ServiceModel = {
  readonly entities: Record<string, EntityModel>;
  readonly entitySets: Record<string, string>;
  readonly singletons: Record<string, string>;
  readonly unboundActions: Record<string, OperationModel<object, unknown>>;
  readonly unboundFunctions: Record<string, OperationModel<object, unknown>>;
  readonly enums: Record<string, Record<string, number>>;
  readonly complexTypes: Record<string, object>;
};

/** Paired runtime metadata and phantom compile-time `ServiceModel`. */
export type TypedSchema<TModel extends ServiceModel = ServiceModel> = {
  readonly runtime: RuntimeSchema;
  readonly _model?: TModel;
};

/** Canonical helper resolving an EntitySet name to its EntityType name in `TModel`. */
export type EntityTypeFromEntitySet<
  TModel extends ServiceModel,
  TSet extends keyof TModel['entitySets'] & string
> = TModel['entitySets'][TSet];
