// ============================================================================
// OData Server Dialect Configuration & Resolution (Decision 7)
// ============================================================================

export type DialectPreset = 'odata-4.01' | 'odata-4.0' | 'dynamics';

export type DialectConfig = {
  odataVersion: '4.0' | '4.01';
  odataMaxVersion?: '4.0' | '4.01';
  batchPathMode: 'service-relative' | 'host-relative' | 'absolute';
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
  readonly batchPathMode: 'service-relative' | 'host-relative' | 'absolute';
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

function pushUniquePreferToken(tokens: string[], rawToken: string): void {
  const token = rawToken.trim();
  if (token.length === 0) {
    return;
  }
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === token) {
      return;
    }
  }
  tokens.push(token);
}

function appendPreferTokens(tokens: string[], value: string): void {
  if (value.indexOf(',') === -1) {
    pushUniquePreferToken(tokens, value);
    return;
  }

  let tokenStart = 0;
  let inQuotes = false;
  let escaped = false;
  const len = value.length;

  for (let i = 0; i < len; i++) {
    const ch = value.charCodeAt(i);
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === 92 /* '\\' */ && inQuotes) {
      escaped = true;
      continue;
    }
    if (ch === 34 /* '"' */) {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === 44 /* ',' */ && !inQuotes) {
      pushUniquePreferToken(tokens, value.slice(tokenStart, i));
      tokenStart = i + 1;
    }
  }

  if (tokenStart < len) {
    pushUniquePreferToken(tokens, value.slice(tokenStart));
  }
}

/**
 * Merges multiple header sources case-insensitively.
 * Multiple `Prefer` headers are merged by comma-joining rather than overwriting.
 */
export function mergeRequestHeaders(...headerSources: HeaderSource[]): Record<string, string> {
  const lowers: string[] = [];
  const keys: string[] = [];
  const vals: string[] = [];
  const preferTokens: string[] = [];

  const recordHeader = (key: string, value: string): void => {
    const lower = key.toLowerCase();
    if (lower === 'prefer') {
      appendPreferTokens(preferTokens, value);
      return;
    }
    for (let i = 0; i < lowers.length; i++) {
      if (lowers[i] === lower) {
        keys[i] = key;
        vals[i] = value;
        return;
      }
    }
    lowers.push(lower);
    keys.push(key);
    vals.push(value);
  };

  for (let s = 0; s < headerSources.length; s++) {
    const source = headerSources[s];
    if (!source) {
      continue;
    }
    if (source instanceof Headers) {
      for (const [key, value] of source.entries()) {
        recordHeader(key, value);
      }
    } else {
      for (const key in source) {
        const value = source[key];
        if (value !== undefined) {
          recordHeader(key, value);
        }
      }
    }
  }

  const merged: Record<string, string> = {};
  for (let i = 0; i < keys.length; i++) {
    merged[keys[i]!] = vals[i]!;
  }
  if (preferTokens.length > 0) {
    merged['Prefer'] = preferTokens.length === 1 ? preferTokens[0]! : preferTokens.join(', ');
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
