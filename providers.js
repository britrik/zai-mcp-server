import { SafeError, configError, invalidResponse, protocolError } from './errors.js';

const ZAI_DEFAULT_BASE = 'https://api.z.ai/api/paas/v4';
const ZAI_DEFAULT_MODEL = 'glm-5.4';
const ZAI_PROVIDER_MAX_OUTPUT_TOKENS = 131072;

export const providerDefinitions = Object.freeze({
  zai: Object.freeze({
    id: 'zai',
    credentialVariable: 'LLM_ZAI_API_KEY',
    credentialAliases: Object.freeze(['ZAI_API_KEY']),
    credentialRequired: true,
    defaultBase: ZAI_DEFAULT_BASE,
    defaultModel: ZAI_DEFAULT_MODEL,
    defaultEndpointPath: '/chat/completions',
    providerMaxOutputTokens: ZAI_PROVIDER_MAX_OUTPUT_TOKENS,
    maxOutputTokens: 4000,
    temperature: Object.freeze({ supported: true, min: 0, max: 1 }),
  }),
  'openai-compatible': Object.freeze({
    id: 'openai-compatible',
    credentialVariable: 'LLM_OPENAI_COMPATIBLE_API_KEY',
    credentialAliases: Object.freeze([]),
    credentialRequired: false,
    defaultBase: undefined,
    defaultModel: undefined,
    defaultEndpointPath: '/chat/completions',
    providerMaxOutputTokens: Number.MAX_SAFE_INTEGER,
    maxOutputTokens: 4000,
    temperature: Object.freeze({ supported: true, min: 0, max: 2 }),
  }),
});

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requireModel(providerConfig) {
  if (typeof providerConfig.model !== 'string' || providerConfig.model.length === 0) {
    throw configError('LLM_MODEL', 'is required');
  }
}

const openAICompatibleAdapter = Object.freeze({
  id: 'openai-compatible',
  allowedProviderHeaders: Object.freeze([]),

  capabilities(capabilityProfile) {
    if (!isPlainObject(capabilityProfile)) {
      throw protocolError();
    }
    const { provider, maxOutputTokens, providerMaxOutputTokens, temperature } = capabilityProfile;
    const maxTokens = Math.min(providerMaxOutputTokens, maxOutputTokens);
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) {
      throw protocolError();
    }

    let capabilityTemperature;
    if (provider === 'zai') {
      capabilityTemperature = { supported: true, min: 0, max: 1 };
    } else if (provider === 'openai-compatible') {
      if (temperature?.supported === false) {
        capabilityTemperature = { supported: false };
      } else {
        capabilityTemperature = { supported: true, min: 0, max: 2 };
      }
    } else {
      throw new SafeError(
        'CONFIG_INVALID',
        'Server configuration error: LLM_PROVIDER must be zai or openai-compatible',
      );
    }

    return { maxTokens, temperature: capabilityTemperature };
  },

  validateConfig(providerConfig) {
    if (!isPlainObject(providerConfig)) {
      throw protocolError();
    }
    requireModel(providerConfig);
    if (providerConfig.provider === 'zai') {
      if (typeof providerConfig.credential !== 'string' || providerConfig.credential.length === 0) {
        throw configError('LLM_ZAI_API_KEY', 'is required');
      }
    } else if (providerConfig.provider !== 'openai-compatible') {
      throw new SafeError(
        'CONFIG_INVALID',
        'Server configuration error: LLM_PROVIDER must be zai or openai-compatible',
      );
    }
  },

  providerHeaders() {
    return {};
  },

  buildBody(operation, providerConfig) {
    if (!isPlainObject(operation) || !isPlainObject(providerConfig)) {
      throw protocolError();
    }
    const messages = [];
    if (operation.systemPrompt !== undefined && operation.systemPrompt !== '') {
      messages.push({ role: 'system', content: operation.systemPrompt });
    }
    messages.push({ role: 'user', content: operation.userMessage });

    const body = {
      model: providerConfig.model,
      messages,
      max_tokens: operation.maxTokens,
    };
    if (operation.temperature !== undefined) {
      body.temperature = operation.temperature;
    }
    body.stream = false;
    return body;
  },

  parseResponse(payload) {
    const content = payload?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || content.trim() === '') {
      throw invalidResponse();
    }
    return content;
  },
});

export function getProviderAdapter(provider) {
  if (provider !== 'zai' && provider !== 'openai-compatible') {
    throw new SafeError(
      'CONFIG_INVALID',
      'Server configuration error: LLM_PROVIDER must be zai or openai-compatible',
    );
  }
  return openAICompatibleAdapter;
}
