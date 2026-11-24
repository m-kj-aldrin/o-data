// ============================================================================
// OData Server Dialect Configuration & Resolution (Decision 7)
// ============================================================================

export type DialectPreset = 'odata-4.01' | 'odata-4.0' | 'dynamics';

export type DialectConfig = {
  odataVersion: '4.0' | '4.01';
  odataMaxVersion?: '4.0' | '4.01';
  batchPathMode: 'service-relative' | 'host-relative';
  nullNavMode: 'patch-null' | 'delete-ref';
  defaultHeaders?: Record<string, string>;
};

export type DialectInput =
  | DialectPreset
  | (Partial<DialectConfig> & { preset?: DialectPreset });

export type ResolvedDialectConfig = {
  readonly preset: DialectPreset;
  readonly odataVersion: '4.0' | '4.01';
  readonly odataMaxVersion: '4.0' | '4.01';
  readonly batchPathMode: 'service-relative' | 'host-relative';
  readonly nullNavMode: 'patch-null' | 'delete-ref';
  readonly defaultHeaders: Record<string, string>;
};

export type HeaderSource =
  | Readonly<Record<string, string | undefined>>
  | Headers
  | undefined;

const DIALECT_PRESETS: Record<
  DialectPreset,
  Omit<ResolvedDialectConfig, 'preset' | 'defaultHeaders'>
> = {
  'odata-4.01': {
    odataVersion: '4.01',
    odataMaxVersion: '4.01',
    batchPathMode: 'service-relative',
    nullNavMode: 'patch-null',
  },
  'odata-4.0': {
    odataVersion: '4.0',
    odataMaxVersion: '4.0',
    batchPathMode: 'service-relative',
    nullNavMode: 'delete-ref',
  },
  dynamics: {
    odataVersion: '4.0',
    odataMaxVersion: '4.0',
    batchPathMode: 'host-relative',
    nullNavMode: 'patch-null',
  },
};

function splitCommaSeparatedHeader(value: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;
  let escaped = false;

  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (ch === ',' && !inQuotes) {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        tokens.push(trimmed);
      }
      current = '';
      continue;
    }
    current += ch;
  }

  const trimmed = current.trim();
  if (trimmed.length > 0) {
    tokens.push(trimmed);
  }

  return tokens;
}

/**
 * Merges multiple header sources case-insensitively.
 * Multiple `Prefer` headers are merged by comma-joining rather than overwriting.
 */
export function mergeRequestHeaders(...headerSources: HeaderSource[]): Record<string, string> {
  const entries = new Map<string, { key: string; value: string }>();
  const preferTokens: string[] = [];
  const seenPrefer = new Set<string>();

  for (const source of headerSources) {
    if (!source) {
      continue;
    }

    const pairs: Iterable<[string, string | undefined]> =
      source instanceof Headers ? source.entries() : Object.entries(source);

    for (const [key, value] of pairs) {
      if (value === undefined) {
        continue;
      }
      const lower = key.toLowerCase();
      if (lower === 'prefer') {
        for (const token of splitCommaSeparatedHeader(value)) {
          if (!seenPrefer.has(token)) {
            seenPrefer.add(token);
            preferTokens.push(token);
          }
        }
      } else {
        entries.set(lower, { key, value });
      }
    }
  }

  const merged: Record<string, string> = {};
  for (const { key, value } of entries.values()) {
    merged[key] = value;
  }
  if (preferTokens.length > 0) {
    merged['Prefer'] = preferTokens.join(', ');
  }

  return merged;
}

/**
 * Resolves a dialect preset or partial configuration into a complete `ResolvedDialectConfig`.
 * Defaults to `'odata-4.01'`.
 */
export function resolveDialect(input?: DialectInput): ResolvedDialectConfig {
  const preset: DialectPreset =
    typeof input === 'string' ? input : (input?.preset ?? 'odata-4.01');
  const base = DIALECT_PRESETS[preset];
  const overrides = typeof input === 'object' && input !== null ? input : undefined;

  const odataVersion = overrides?.odataVersion ?? base.odataVersion;
  const odataMaxVersion =
    overrides?.odataMaxVersion ??
    (overrides?.odataVersion !== undefined ? overrides.odataVersion : base.odataMaxVersion);
  const batchPathMode = overrides?.batchPathMode ?? base.batchPathMode;
  const nullNavMode = overrides?.nullNavMode ?? base.nullNavMode;

  const defaultHeaders = mergeRequestHeaders(
    {
      'OData-Version': odataVersion,
      'OData-MaxVersion': odataMaxVersion,
    },
    overrides?.defaultHeaders,
  );

  return {
    preset,
    odataVersion,
    odataMaxVersion,
    batchPathMode,
    nullNavMode,
    defaultHeaders,
  };
}
