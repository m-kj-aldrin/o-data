export type {
  ExcludeFilters,
  MaskRules,
  ParserConfig,
  SelectionMode,
} from './parser/config.js';
export { defineConfig } from './parser/config.js';

export type {
  CsdlComplexTypeDef,
  CsdlDroppedAncestors,
  CsdlEntitySetDef,
  CsdlEntityTypeDef,
  CsdlEnumDef,
  CsdlModel,
  CsdlOperationDef,
  CsdlSchemaInfo,
  CsdlSingletonDef,
} from './parser/parse.js';
export { parseCsdl } from './parser/parse.js';

export { filterCsdlModel } from './parser/filter.js';

export type { FinalizedCsdlModel } from './parser/finalize.js';
export { finalizeCsdlModel } from './parser/finalize.js';

export { emitSchemaModule } from './parser/emit.js';

export {
  compileCsdl,
  GENERATED_SCHEMA_FILENAME,
  generateSchema,
} from './parser/index.js';
