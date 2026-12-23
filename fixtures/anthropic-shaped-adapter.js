import { SafeError, configError, invalidResponse, protocolError } from '../errors.js';

/**
 * Test-only Anthropic Messages-shaped adapter.
 *
 * This file is deliberately outside the runtime registry and npm allowlist.
 * `workspaceId` is a non-secret test-only providerConfig extension and is the
 * sole source of the workspace header.
 */
export function createAnthropicShapedAdapter() {
  return Object.freeze({
    id: 'anthropic-shaped',
    allowedProviderHeaders: Object.freeze(['anthropic-version', 'anthropic-workspace-id']),

    capabilities(profile) {
      const maxTokens = Math.min(profile.providerMaxOutputTokens, profile.maxOutputTokens);
      if (!Number.isSafeInteger(maxTokens) || maxTokens < 1) throw protocolError();
      return { maxTokens, temperature: { supported: false } };
    },

    validateConfig(providerConfig) {
      if (typeof providerConfig.model !== 'string' || providerConfig.model.length === 0) {
        throw configError('LLM_MODEL', 'is required');
      }
    },

    providerHeaders(providerConfig) {
      const headers = { 'anthropic-version': '2026-10-21' };
      if (providerConfig.workspaceId !== undefined) {
        if (
          typeof providerConfig.workspaceId !== 'string' ||
          /[\r\n\0]/.test(providerConfig.workspaceId)
        ) {
          throw protocolError();
        }
        headers['anthropic-workspace-id'] = providerConfig.workspaceId;
      }
      return headers;
    },

    buildBody(operation, providerConfig) {
      const body = {
        model: providerConfig.model,
        max_tokens: operation.maxTokens,
        messages: [{ role: 'user', content: operation.userMessage }],
        stream: false,
      };
      if (operation.systemPrompt !== undefined && operation.systemPrompt !== '') {
        body.system = operation.systemPrompt;
      }
      return body;
    },

    parseResponse(payload) {
      if (payload?.stop_reason === 'refusal') {
        throw new SafeError(
          'UPSTREAM_REFUSAL',
          'Provider declined to complete the request.',
        );
      }
      if (!Array.isArray(payload?.content)) throw invalidResponse();
      const text = payload.content
        .filter((block) => block?.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n');
      if (text.trim() === '') throw invalidResponse();
      return text;
    },
  });
}
