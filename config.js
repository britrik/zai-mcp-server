import { configError } from './errors.js';
import { providerDefinitions } from './providers.js';

const ZAI_DEFAULT_BASE = 'https://api.z.ai/api/paas/v4';
const RETIRED_ZAI_BASES = new Set(['https://api.z.ai', 'https://api.z.ai/']);
const RETIRED_ZAI_MODEL = 'claude-3-sonnet-20240229';
const DEFAULT_ENDPOINT_PATH = '/chat/completions';
const MAX_RESPONSE_INPUT_BYTES = 1048576;

const WARNING_ALIAS = (canonical, alias) =>
  `Configuration warning: ${canonical} overrides ${alias}.`;
const WARNING_NON_DEFAULT_CREDENTIAL =
  'Configuration warning: provider credential is used with a non-default base URL.';
const WARNING_RETIRED_BASE =
  'Configuration warning: retired Z.ai base URL setting (LLM_BASE_URL/ZAI_BASE_URL) was migrated to the documented default.';
const WARNING_RETIRED_MODEL =
  'Configuration warning: retired Z.ai model setting (LLM_MODEL/ZAI_MODEL) was migrated to the current default.';

const URL_CONSTRAINT =
  'must be an absolute HTTP(S) URL without credentials, query, fragment, or dot segments';
const PATH_CONSTRAINT =
  'must be a relative path without scheme, authority, query, fragment, or dot segments';
const INTEGER_CONSTRAINT = 'must be a decimal integer in the supported range';

function readValue(env, name) {
  const value = env[name];
  return value === undefined || value === '' ? undefined : value;
}

function readScoped(env, canonical, alias) {
  const canonicalValue = readValue(env, canonical);
  const aliasValue = alias === undefined ? undefined : readValue(env, alias);
  if (canonicalValue !== undefined && aliasValue !== undefined && canonicalValue !== aliasValue) {
    return { value: canonicalValue, warning: WARNING_ALIAS(canonical, alias) };
  }
  return { value: canonicalValue !== undefined ? canonicalValue : aliasValue, warning: undefined };
}

function parseInteger(value, variable, { min, max }) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw configError(variable, INTEGER_CONSTRAINT);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw configError(variable, INTEGER_CONSTRAINT);
  }
  return parsed;
}

function parseTemperature(value, variable, min, max) {
  if (value === undefined) return undefined;
  if (value.trim() === '' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) {
    throw configError(variable, `must be a finite number from ${min} through ${max}`);
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw configError(variable, `must be a finite number from ${min} through ${max}`);
  }
  return parsed;
}

function resolveProvider(env) {
  const raw = readValue(env, 'LLM_PROVIDER');
  const provider = raw === undefined ? 'zai' : raw;
  if (provider !== 'zai' && provider !== 'openai-compatible') {
    throw configError('LLM_PROVIDER', 'must be zai or openai-compatible');
  }
  return provider;
}

function resolveMaxOutputTokens(env, provider, warnings) {
  const definition = providerDefinitions[provider];
  const canonical = 'LLM_MAX_TOKENS';
  const alias = provider === 'zai' ? 'ZAI_MAX_TOKENS' : undefined;
  const selected = readScoped(env, canonical, alias);
  if (selected.warning) warnings.push(selected.warning);
  const parsed = parseInteger(selected.value, canonical, {
    min: 1,
    max: definition.providerMaxOutputTokens,
  });
  return parsed === undefined ? definition.maxOutputTokens : parsed;
}

function resolveTemperature(env, provider, warnings) {
  const supportsSetting = readValue(env, 'LLM_SUPPORTS_TEMPERATURE');
  if (provider === 'zai') {
    if (supportsSetting !== undefined) {
      throw configError('LLM_SUPPORTS_TEMPERATURE', 'is not supported for zai');
    }
  }

  const definition = providerDefinitions[provider];
  let supported = definition.temperature.supported;
  let { min, max } = definition.temperature;
  if (provider === 'openai-compatible' && supportsSetting === 'false') {
    supported = false;
  }

  const canonical = 'LLM_TEMPERATURE';
  const alias = provider === 'zai' ? 'ZAI_TEMPERATURE' : undefined;
  const selected = readScoped(env, canonical, alias);
  if (selected.warning) warnings.push(selected.warning);
  const explicit = selected.value !== undefined;
  if (!supported && explicit) {
    throw configError(canonical, 'is not supported when LLM_SUPPORTS_TEMPERATURE is false');
  }

  const parsed = parseTemperature(selected.value, canonical, min, max);
  return {
    supported,
    min,
    max,
    value: parsed === undefined ? 0.7 : parsed,
    explicit,
  };
}

export function loadProviderProfile(env) {
  const warnings = [];
  const provider = resolveProvider(env);
  const maxOutputTokens = resolveMaxOutputTokens(env, provider, warnings);
  const temperature = resolveTemperature(env, provider, warnings);
  const definition = providerDefinitions[provider];

  return {
    provider,
    maxOutputTokens,
    providerMaxOutputTokens: definition.providerMaxOutputTokens,
    temperature: Object.freeze({ ...temperature }),
    warnings,
  };
}

function validateRawPathSegments(rawPath, variable, constraint) {
  for (const segment of rawPath.split('/')) {
    let decoded = segment;
    // Decode until stable so nested encodings cannot smuggle traversal or
    // separator markers past the checked decoder. Once a later decode is no
    // longer possible, the last valid decoding is the stable form.
    for (let depth = 0; ; depth += 1) {
      let next;
      try {
        next = decodeURIComponent(decoded);
      } catch {
        if (depth === 0) {
          throw configError(variable, constraint);
        }
        break;
      }
      if (next === '.' || next === '..' || next.includes('/') || next.includes('\\')) {
        throw configError(variable, constraint);
      }
      if (next === decoded) {
        break;
      }
      decoded = next;
    }
  }
}

function parseAbsoluteHttpUrl(value, variable, constraint = URL_CONSTRAINT) {
  if (
    typeof value !== 'string' ||
    /[\s\u0000-\u001F\u007F-\u009F]/.test(value) ||
    value.includes('\\') ||
    value.includes('?') ||
    value.includes('#') ||
    /%2f|%5c/i.test(value)
  ) {
    throw configError(variable, constraint);
  }
  const match = /^([A-Za-z][A-Za-z\d+.-]*):\/\/([^/?#]+)([/?#][\s\S]*)?$/.exec(value);
  if (!match || match[2].includes('@')) {
    throw configError(variable, constraint);
  }
  const scheme = match[1].toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    throw configError(variable, constraint);
  }
  const remainder = match[3] || '';
  if (remainder.startsWith('?') || remainder.startsWith('#')) {
    throw configError(variable, constraint);
  }
  validateRawPathSegments(remainder, variable, constraint);

  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw configError(variable, constraint);
  }
  if (
    (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.hostname === '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw configError(variable, constraint);
  }
  return parsed;
}

function validateEndpointPath(value, variable = 'LLM_ENDPOINT_PATH') {
  if (
    typeof value !== 'string' ||
    /[\s\u0000-\u001F\u007F-\u009F]/.test(value) ||
    value.includes('\\') ||
    /%2f|%5c/i.test(value) ||
    value.includes('?') ||
    value.includes('#') ||
    /^[A-Za-z][A-Za-z\d+.-]*:/.test(value) ||
    value.startsWith('//')
  ) {
    throw configError(variable, PATH_CONSTRAINT);
  }
  validateRawPathSegments(value, variable, PATH_CONSTRAINT);
  return value;
}

function isLoopbackHostname(hostname) {
  const normalized = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
  if (normalized === '::1') return true;
  if (normalized === 'localhost') return true;
  if (normalized.endsWith('.localhost') && normalized.length > '.localhost'.length) {
    return true;
  }
  const parts = normalized.split('.');
  return parts.length === 4 &&
    parts.every((part) => /^\d+$/.test(part) && Number(part) <= 255) &&
    Number(parts[0]) === 127;
}

function enforceProtocolPolicy(url, allowInsecureHttp, variable) {
  if (url.protocol === 'https:') return;
  if (url.protocol !== 'http:') {
    throw configError(variable, URL_CONSTRAINT);
  }
  if (allowInsecureHttp || isLoopbackHostname(url.hostname)) return;
  throw configError(
    variable,
    'must use HTTPS unless it is loopback or LLM_ALLOW_INSECURE_HTTP is true',
  );
}

function joinEndpoint(base, endpointPath) {
  const basePath = base.pathname.replace(/\/+$/, '');
  const suffix = endpointPath.replace(/^\/+/, '');
  const joined = new URL(base.origin);
  joined.pathname = `${basePath}/${suffix}`;
  return joined;
}

function resolveCredential(env, provider, warnings) {
  const definition = providerDefinitions[provider];
  const canonical = definition.credentialVariable;
  const alias = provider === 'zai' ? 'ZAI_API_KEY' : undefined;
  const selected = readScoped(env, canonical, alias);
  if (selected.warning) warnings.push(selected.warning);
  const credential = selected.value;
  if (credential !== undefined) {
    if (credential.trim() === '') {
      throw configError(canonical, 'must not be whitespace-only');
    }
    if (credential !== credential.trim()) {
      throw configError(canonical, 'must not have leading or trailing whitespace');
    }
    if (/[\r\n\0]/.test(credential)) {
      throw configError(canonical, 'must not contain CR, LF, or NUL');
    }
  }
  if (definition.credentialRequired && credential === undefined) {
    throw configError(canonical, 'is required');
  }
  return credential;
}

function resolveModel(env, provider, warnings) {
  const definition = providerDefinitions[provider];
  const canonical = 'LLM_MODEL';
  const alias = provider === 'zai' ? 'ZAI_MODEL' : undefined;
  const selected = readScoped(env, canonical, alias);
  if (selected.warning) warnings.push(selected.warning);
  const model = selected.value !== undefined ? selected.value : definition.defaultModel;
  if (model === undefined || model === '') {
    throw configError(canonical, 'is required');
  }
  if (model.trim() === '') {
    throw configError(canonical, 'must not be whitespace-only');
  }
  return model;
}

function resolveBase(env, provider, warnings) {
  const definition = providerDefinitions[provider];
  const canonical = 'LLM_BASE_URL';
  const alias = provider === 'zai' ? 'ZAI_BASE_URL' : undefined;
  const selected = readScoped(env, canonical, alias);
  if (selected.warning) warnings.push(selected.warning);
  return selected.value !== undefined ? selected.value : definition.defaultBase;
}

export function loadConfig(env) {
  const profile = loadProviderProfile(env);
  const warnings = [...profile.warnings];
  const { provider } = profile;
  const definition = providerDefinitions[provider];

  const credential = resolveCredential(env, provider, warnings);
  let model = resolveModel(env, provider, warnings);
  let base = resolveBase(env, provider, warnings);

  const fullEndpoint = readValue(env, 'LLM_ENDPOINT_URL');
  const allowInsecureHttp = readValue(env, 'LLM_ALLOW_INSECURE_HTTP') === 'true';
  const maxInputBytes = parseInteger(readValue(env, 'LLM_MAX_INPUT_BYTES'), 'LLM_MAX_INPUT_BYTES', {
    min: 1024,
    max: MAX_RESPONSE_INPUT_BYTES,
  }) ?? 131072;
  const requestTimeoutMs = parseInteger(
    readValue(env, 'LLM_REQUEST_TIMEOUT_MS'),
    'LLM_REQUEST_TIMEOUT_MS',
    { min: 1000, max: 600000 },
  ) ?? 60000;

  const retiredBase = provider === 'zai' && base !== undefined && RETIRED_ZAI_BASES.has(base);
  if (retiredBase) {
    warnings.push(WARNING_RETIRED_BASE);
    base = ZAI_DEFAULT_BASE;
    if (model === RETIRED_ZAI_MODEL) {
      model = definition.defaultModel;
      warnings.push(WARNING_RETIRED_MODEL);
    }
  }

  let endpointUrl;
  if (fullEndpoint !== undefined) {
    endpointUrl = parseAbsoluteHttpUrl(fullEndpoint, 'LLM_ENDPOINT_URL').toString();
  } else {
    if (base === undefined) {
      throw configError('LLM_BASE_URL', 'is required when LLM_ENDPOINT_URL is not set');
    }
    const parsedBase = parseAbsoluteHttpUrl(base, 'LLM_BASE_URL');
    const rawPath = readValue(env, 'LLM_ENDPOINT_PATH') ?? definition.defaultEndpointPath;
    const endpointPath = validateEndpointPath(rawPath);
    endpointUrl = joinEndpoint(parsedBase, endpointPath).toString();
  }

  const parsedEndpoint = new URL(endpointUrl);
  enforceProtocolPolicy(
    parsedEndpoint,
    allowInsecureHttp,
    fullEndpoint !== undefined ? 'LLM_ENDPOINT_URL' : 'LLM_BASE_URL',
  );

  if (credential !== undefined) {
    const defaultDestination = provider === 'zai'
      ? `${ZAI_DEFAULT_BASE}${definition.defaultEndpointPath}`
      : undefined;
    if (provider !== 'zai' || endpointUrl !== defaultDestination) {
      warnings.push(WARNING_NON_DEFAULT_CREDENTIAL);
    }
  }

  const providerConfig = Object.freeze({
    provider,
    credential,
    model,
    maxOutputTokens: profile.maxOutputTokens,
    providerMaxOutputTokens: profile.providerMaxOutputTokens,
    temperature: Object.freeze({ ...profile.temperature }),
  });

  return {
    provider,
    credential,
    model,
    endpointUrl,
    maxOutputTokens: profile.maxOutputTokens,
    providerMaxOutputTokens: profile.providerMaxOutputTokens,
    maxInputBytes,
    temperature: Object.freeze({ ...profile.temperature }),
    requestTimeoutMs,
    allowInsecureHttp,
    aliasesEnabled: isZaiToolAliasEnabled(env),
    warnings,
    providerConfig,
  };
}

export function loadMcpHttpConfig(env) {
  const maxRequestBytes = parseInteger(
    readValue(env, 'MCP_MAX_REQUEST_BYTES'),
    'MCP_MAX_REQUEST_BYTES',
    { min: 1024, max: 1048576 },
  ) ?? 262144;
  return { maxRequestBytes };
}

export function isZaiToolAliasEnabled(env) {
  const value = readValue(env, 'LLM_ENABLE_ZAI_TOOL_ALIASES');
  return value === undefined || value !== 'false';
}
