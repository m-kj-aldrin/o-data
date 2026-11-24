import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ParserConfig } from './config.js';
import { emitSchemaModule } from './emit.js';
import { filterCsdlModel } from './filter.js';
import { finalizeCsdlModel } from './finalize.js';
import { parseCsdl } from './parse.js';

const DEFAULT_CONFIG_CANDIDATES = [
  'odata-parser.config.js',
  'odata-parser.config.mjs',
  'odata-parser.config.cjs',
  'odata-parser.config.ts',
] as const;

export const GENERATED_SCHEMA_FILENAME = 'generated-o-data-schema.ts';

/**
 * Pure in-memory 4-pass CSDL compiler:
 * 1. Parse all `<Schema>` elements (`parseCsdl`)
 * 2. Apply selection, excludeFilters, selectionMode, and mask rules (`filterCsdlModel`)
 * 3. Perform inheritance closure, cascade pruning, dead-type GC & invariant checks (`finalizeCsdlModel`)
 * 4. Emit deterministic flat TypeScript schema module (`emitSchemaModule`)
 */
export function compileCsdl(xml: string, config?: Partial<ParserConfig>): string {
  const raw = parseCsdl(xml);
  const fullConfig: ParserConfig = {
    inputPath: config?.inputPath ?? '',
    outputPath: config?.outputPath ?? '',
    ...config,
  };
  const filtered = filterCsdlModel(raw, fullConfig);
  const finalized = finalizeCsdlModel(filtered);
  return emitSchemaModule(finalized);
}

function resolveConfigFilePath(configPath?: string): string {
  const cwd = process.cwd();
  if (configPath !== undefined && configPath.trim() !== '') {
    const resolved = path.resolve(cwd, configPath);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Config file not found: ${resolved}`);
    }
    return resolved;
  }

  for (const candidate of DEFAULT_CONFIG_CANDIDATES) {
    const candidatePath = path.join(cwd, candidate);
    if (fs.existsSync(candidatePath)) {
      return candidatePath;
    }
  }

  throw new Error(
    'Config file not found. Provide a config path or create odata-parser.config.js / odata-parser.config.ts in the current directory.',
  );
}

function unwrapLoadedConfig(mod: unknown): ParserConfig {
  let value: unknown = mod;
  if (value && typeof value === 'object' && 'default' in value) {
    value = (value as { default: unknown }).default;
    if (value && typeof value === 'object' && 'default' in value) {
      value = (value as { default: unknown }).default;
    }
  }
  if (!value || typeof value !== 'object') {
    throw new Error('Config module must export a ParserConfig object as default export.');
  }
  const cfg = value as Partial<ParserConfig>;
  if (typeof cfg.inputPath !== 'string' || cfg.inputPath.trim() === '') {
    throw new Error('Config must specify a non-empty string "inputPath".');
  }
  if (typeof cfg.outputPath !== 'string' || cfg.outputPath.trim() === '') {
    throw new Error('Config must specify a non-empty string "outputPath".');
  }
  return cfg as ParserConfig;
}

/**
 * Loads a parser config file, compiles its CSDL XML input, writes
 * `<outputPath>/generated-o-data-schema.ts`, and returns the written file path.
 */
export async function generateSchema(configPath?: string): Promise<string> {
  const resolvedConfigPath = resolveConfigFilePath(configPath);

  let loadedModule: unknown;
  try {
    loadedModule = await import(pathToFileURL(resolvedConfigPath).href);
  } catch (error) {
    throw new Error(
      `Failed to load config file "${resolvedConfigPath}": ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  const config = unwrapLoadedConfig(loadedModule);
  const configDir = path.dirname(resolvedConfigPath);
  const inputFile = path.resolve(configDir, config.inputPath);

  if (!fs.existsSync(inputFile)) {
    throw new Error(`CSDL input file not found: ${inputFile}`);
  }

  const xml = fs.readFileSync(inputFile, 'utf8');
  const emitted = compileCsdl(xml, config);

  const outputDir = path.resolve(configDir, config.outputPath);
  fs.mkdirSync(outputDir, { recursive: true });
  const outputFile = path.join(outputDir, GENERATED_SCHEMA_FILENAME);
  fs.writeFileSync(outputFile, emitted, 'utf8');

  return outputFile;
}
