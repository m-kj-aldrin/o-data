#!/usr/bin/env node
import { generateSchema } from './parser.js';

function parseArgs(argv: readonly string[]): { readonly help: boolean; readonly configPath?: string } {
  let help = false;
  let configPath: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--config' || arg === '-c') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error(`Missing file path after ${arg}.`);
      }
      configPath = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('--config=')) {
      const value = arg.slice('--config='.length);
      if (!value) {
        throw new Error('Missing file path after --config=.');
      }
      configPath = value;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    }
    if (configPath !== undefined) {
      throw new Error(`Unexpected extra argument: ${arg}`);
    }
    configPath = arg;
  }

  return help ? { help } : configPath !== undefined ? { help: false, configPath } : { help: false };
}

async function main(): Promise<void> {
  const { help, configPath } = parseArgs(process.argv.slice(2));
  if (help) {
    console.log('Usage: o-data [--config <path> | <config-path>]');
    return;
  }
  const outputFile = await generateSchema(configPath);
  console.log(`Generated schema: ${outputFile}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
