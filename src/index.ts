export type { OdataClientOptions } from './core/client.js';
export { OdataClient } from './core/client.js';

export type {
  DialectConfig,
  DialectInput,
  DialectPreset,
  HeaderSource,
  ResolvedDialectConfig,
} from './core/dialect.js';
export { mergeRequestHeaders, resolveDialect } from './core/dialect.js';

export type {
  CollectionResult,
  NextPageBuilder,
  NextPageFetcher,
  ODataError,
  ODataFailure,
  ODataMeta,
  ODataResult,
  ODataSuccess,
  ResponseParseKind,
  ResponseParseSpec,
  ResponseParseSpecObject,
} from './core/response.js';
export {
  createPaginateIterable,
  paginate,
  parseCollectionResponse,
  parseODataResponse,
} from './core/response.js';

export type {
  BatchBuilder,
  BatchOptions,
  PreparedBatch,
  QueuedBatchItem,
  ResolveBatchOutput,
} from './core/batch.js';
export {
  BatchExecutor,
  buildBatchRequest,
  executeBatch,
  prepareBatch,
} from './core/batch.js';

export type {
  BatchRef,
  CreateInput,
  EntityKeyInput,
  EntityRefParam,
  NavBindTuple,
  SerializedEntityPayload,
  SerializeEntityPayloadOptions,
  UpdateInput,
} from './core/payload.js';
export {
  BATCH_REF_SYMBOL,
  createBatchRef,
  isBatchRef,
  resolveBatchRefsInPayload,
  resolveEntityRefToODataId,
  serializeActionBody,
  serializeEntityPayload,
  serializeFunctionCallSegment,
  serializeRefPayload,
} from './core/payload.js';

export type {
  CollectionQueryObject,
  CreateResult,
  ExpandOptionsMap,
  MutationOperationOptions,
  MutationQueryOptions,
  OrderByClause,
  OrderByInput,
  OrderDirection,
  PreferOptions,
  QueryOperationOptions,
  QueryResultItem,
  RequestOptions,
  SingleQueryObject,
  UpdateResult,
} from './core/query.js';
export {
  buildOperationHeaders,
  buildPreferHeader,
  normalizePath,
  serializeQueryString,
} from './core/query.js';

export type {
  FilterBuilder,
  FilterComparisonOp,
  FilterExpr,
  FilterNode,
} from './core/filter.js';
export {
  createFilterBuilder,
  extractFilterNode,
  FILTER_EXPR_SYMBOL,
  isFilterExpr,
  serializeFilter,
} from './core/filter.js';

export type {
  KeyForEntity,
  OperationCallOptions,
  OperationResult,
  RefResource,
  ResourceRoot,
} from './core/resources.js';
export {
  CollectionRefResource,
  CollectionResource,
  createResourceRoot,
  EntityResource,
  NavigationCollectionResource,
  NavigationSingleResource,
  SingleRefResource,
  SingletonResource,
} from './core/resources.js';

export type {
  BatchOperation,
  ExecReturn,
  Executor,
  ExtractResultData,
  HttpMethod,
  Operation,
  OperationContext,
} from './core/operation.js';
export {
  buildOperationRequest,
  createNextPageBuilder,
  DirectExecutor,
} from './core/operation.js';

export type { KeyInput } from './core/codec.js';
export {
  encodeODataUriComponent,
  formatJsonValue,
  formatKeySegment,
  formatUrlLiteral,
} from './core/codec.js';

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

export type { ResolvedComplexType, ResolvedEntityType } from './schema/index-cache.js';
export { getSchemaIndex, SchemaIndex } from './schema/index-cache.js';
