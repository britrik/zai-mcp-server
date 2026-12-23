import { invalidArguments, toSafeError, toolNotFound } from './errors.js';

const SEARCH_MIGRATION = 'Error [TOOL_RETIRED]: zai_search has been removed. Use web_search_prime for Z.ai or a separately configured search MCP for other providers.';

const chatProperties = (capabilities) => {
  const properties = {
    message: {
      type: 'string',
      minLength: 1,
      description: 'The message to send to the configured language model.',
    },
    system_prompt: {
      type: 'string',
      description: 'Optional system prompt that sets context for the conversation.',
    },
    max_tokens: {
      type: 'integer',
      minimum: 1,
      maximum: capabilities.maxTokens,
      description: 'Maximum number of tokens in the response.',
    },
  };
  if (capabilities.temperature.supported) {
    properties.temperature = {
      type: 'number',
      minimum: capabilities.temperature.min,
      maximum: capabilities.temperature.max,
      description: 'Sampling temperature within the provider-supported range.',
    };
  }
  return properties;
};

const summaryProperties = () => ({
  text: {
    type: 'string',
    minLength: 1,
    description: 'The text to summarize.',
  },
  length: {
    type: 'string',
    enum: ['short', 'medium', 'long'],
    description: 'Desired summary length (default: medium).',
  },
  style: {
    type: 'string',
    enum: ['bullets', 'paragraph', 'technical'],
    description: 'Summary style (default: paragraph).',
  },
});

export function listTools(capabilities) {
  return [
    {
      name: 'llm_chat',
      description: 'Send a message to the configured language model and return its response.',
      inputSchema: {
        type: 'object',
        properties: chatProperties(capabilities),
        required: ['message'],
        additionalProperties: false,
      },
    },
    {
      name: 'llm_summarize',
      description: 'Summarize text with the configured language model.',
      inputSchema: {
        type: 'object',
        properties: summaryProperties(),
        required: ['text'],
        additionalProperties: false,
      },
    },
  ];
}

export function classifyToolName(name, aliasesEnabled) {
  if (name === 'llm_chat' || name === 'llm_summarize') {
    return { kind: 'canonical', canonicalName: name };
  }
  if (name === 'zai_search') {
    return { kind: 'search', canonicalName: undefined };
  }
  if (aliasesEnabled) {
    if (name === 'zai_chat') return { kind: 'alias', canonicalName: 'llm_chat' };
    if (name === 'zai_summarize') return { kind: 'alias', canonicalName: 'llm_summarize' };
  }
  return { kind: 'unknown', canonicalName: undefined };
}

export function searchMigrationResult() {
  return {
    content: [{ type: 'text', text: SEARCH_MIGRATION }],
    isError: true,
  };
}

export function toolErrorResult(error) {
  const safe = toSafeError(error);
  return {
    content: [{ type: 'text', text: `Error [${safe.code}]: ${safe.message}` }],
    isError: true,
  };
}

export function toolTextResult(text) {
  return { content: [{ type: 'text', text }] };
}

function assertKnownFields(args, allowed) {
  for (const key of Object.keys(args)) {
    if (!allowed.includes(key)) {
      throw invalidArguments('only the documented fields are accepted');
    }
  }
}

function requireNonemptyString(value, field) {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidArguments(`${field} must be a nonempty string`);
  }
  return value;
}

function optionalString(value, field) {
  if (value !== undefined && typeof value !== 'string') {
    throw invalidArguments(`${field} must be a string`);
  }
  return value;
}

function optionalEnum(value, field, allowed) {
  if (value !== undefined && !allowed.includes(value)) {
    throw invalidArguments(`${field} must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

function resolveMaxTokens(args, config) {
  if (!Object.hasOwn(args, 'max_tokens')) {
    return config.maxOutputTokens;
  }
  const value = args.max_tokens;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > config.maxOutputTokens
  ) {
    throw invalidArguments(`max_tokens must be an integer from 1 through ${config.maxOutputTokens}`);
  }
  return value;
}

function resolveChatTemperature(args, config) {
  if (!Object.hasOwn(args, 'temperature')) {
    return config.temperature.supported ? config.temperature.value : undefined;
  }
  if (!config.temperature.supported) {
    throw invalidArguments('temperature is not supported by the configured provider');
  }
  const value = args.temperature;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < config.temperature.min ||
    value > config.temperature.max
  ) {
    throw invalidArguments(
      `temperature must be a number from ${config.temperature.min} through ${config.temperature.max}`,
    );
  }
  return value;
}

function enforceInputBytes(bytes, maxInputBytes) {
  if (bytes > maxInputBytes) {
    throw invalidArguments(`input exceeds LLM_MAX_INPUT_BYTES (${maxInputBytes})`);
  }
}

export function validateAndBuildOperation(canonicalName, args, config) {
  if (args === undefined) args = {};
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw invalidArguments('arguments must be an object');
  }

  if (canonicalName === 'llm_chat') {
    assertKnownFields(args, ['message', 'system_prompt', 'max_tokens', 'temperature']);
    const message = requireNonemptyString(args.message, 'message');
    const systemPrompt = optionalString(args.system_prompt, 'system_prompt');
    const maxTokens = resolveMaxTokens(args, config);
    const temperature = resolveChatTemperature(args, config);

    const bytes = Buffer.byteLength(message, 'utf8') +
      (systemPrompt === undefined ? 0 : Buffer.byteLength(systemPrompt, 'utf8'));
    enforceInputBytes(bytes, config.maxInputBytes);

    return {
      kind: 'chat',
      userMessage: message,
      systemPrompt: systemPrompt === '' ? undefined : systemPrompt,
      maxTokens,
      temperature,
    };
  }

  if (canonicalName === 'llm_summarize') {
    assertKnownFields(args, ['text', 'length', 'style']);
    const text = requireNonemptyString(args.text, 'text');
    const length = optionalEnum(args.length, 'length', ['short', 'medium', 'long']) ?? 'medium';
    const style = optionalEnum(args.style, 'style', ['bullets', 'paragraph', 'technical']) ?? 'paragraph';

    enforceInputBytes(Buffer.byteLength(text, 'utf8'), config.maxInputBytes);

    return {
      kind: 'summary',
      systemPrompt: `You are a summarization assistant. Create a ${length} summary in ${style} format.`,
      userMessage: `Please summarize the following text:\n\n${text}`,
      maxTokens: config.maxOutputTokens,
      temperature: config.temperature.supported ? 0.5 : undefined,
    };
  }

  throw toolNotFound();
}
