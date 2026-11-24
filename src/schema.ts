export type {
  ComplexTypeRef,
  EdmBinary,
  EdmDate,
  EdmDateTimeOffset,
  EdmDuration,
  EdmGeographyPrimitiveName,
  EdmGeometryPrimitiveName,
  EdmGuid,
  EdmNumericPrimitiveName,
  EdmPrimitiveName,
  EdmTimeOfDay,
  EntityModel,
  EntityParamRef,
  EntityRefBrand,
  EntityTypeFromEntitySet,
  EntityTypeRef,
  EnumTypeRef,
  FilterPropDescriptor,
  FilterPropKind,
  NavigationModel,
  OperationModel,
  PrimitiveTypeRef,
  RuntimeComplexTypeDef,
  RuntimeEntitySetDef,
  RuntimeEntityTypeDef,
  RuntimeEnumDef,
  RuntimeKeyRef,
  RuntimeNavigationDef,
  RuntimeOperationDef,
  RuntimeSchema,
  RuntimeSingletonDef,
  ServiceModel,
  TypedSchema,
  TypeRef,
} from './schema/types.js';

export type {
  DefineComplexTypeInput,
  DefineEntitySetInput,
  DefineEntityTypeInput,
  DefineEnumInput,
  DefineInlineOperationInput,
  DefineNavigationInput,
  DefineOperationInput,
  DefineSingletonInput,
  DeriveServiceModel,
  SchemaDefinitionInput,
} from './schema/builders.js';

export { createSchema, defineSchema } from './schema/builders.js';

export type { ResolvedComplexType, ResolvedEntityType } from './schema/index-cache.js';

export { getSchemaIndex, SchemaIndex } from './schema/index-cache.js';
