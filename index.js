#!/usr/bin/env node

/**
 * z.ai MCP Server
 *
 * Provider-neutral Model Context Protocol server for Z.ai and
 * deployment-configured OpenAI-compatible chat/summarization endpoints.
 *
 * @author Richard Hewitt
 * @license MIT
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import dotenv from 'dotenv';
import fetch from 'node-fetch';
import {
  isZaiToolAliasEnabled,
  loadConfig,
  loadProviderProfile,
} from './config.js';
import { toSafeError, toolNotFound } from './errors.js';
import metadata from './metadata.cjs';
import { getProviderAdapter } from './providers.js';
import {
  classifyToolName,
  listTools,
  searchMigrationResult,
  toolErrorResult,
  toolTextResult,
  validateAndBuildOperation,
} from './tools.js';
import { executeCompletion } from './upstream.js';

function capabilityProfileFrom(profile) {
  return {
    provider: profile.provider,
    maxOutputTokens: profile.maxOutputTokens,
    providerMaxOutputTokens: profile.providerMaxOutputTokens,
    temperature: {
      supported: profile.temperature.supported,
      min: profile.temperature.min,
      max: profile.temperature.max,
      value: profile.temperature.value,
      explicit: profile.temperature.explicit,
    },
  };
}

/**
 * Create an MCP server. Environment values are resolved per request; no
 * provider credential, model, or URL is required at startup.
 *
 * @param {Object} [options]
 * @param {Object} [options.env] Environment object reference.
 * @param {Function} [options.fetchImpl] Upstream fetch implementation.
 * @param {Object} [options.logger] Logger with an error method.
 * @param {Function} [options.adapterFor] Static adapter lookup seam.
 * @returns {Server} Configured MCP server instance.
 */
export function createMCPServer({
  env = process.env,
  fetchImpl = fetch,
  logger = console,
  adapterFor = getProviderAdapter,
} = {}) {
  const server = new Server(
    {
      name: metadata.name,
      version: metadata.version,
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      const profile = loadProviderProfile(env);
      const adapter = adapterFor(profile.provider);
      for (const warning of profile.warnings) {
        logger.error(warning);
      }
      const capabilities = adapter.capabilities(capabilityProfileFrom(profile));
      return { tools: listTools(capabilities) };
    } catch (error) {
      const safe = toSafeError(error);
      throw new McpError(
        ErrorCode.InternalError,
        `Error [${safe.code}]: ${safe.message}`,
      );
    }
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      const { name, arguments: args } = request.params;
      const classification = classifyToolName(name, isZaiToolAliasEnabled(env));

      if (classification.kind === 'search') {
        return searchMigrationResult();
      }
      if (classification.kind === 'unknown') {
        return toolErrorResult(toolNotFound());
      }

      const config = loadConfig(env);
      for (const warning of config.warnings) {
        logger.error(warning);
      }
      const adapter = adapterFor(config.provider);
      const operation = validateAndBuildOperation(classification.canonicalName, args, config);
      const text = await executeCompletion({ config, adapter, operation, fetchImpl });
      return toolTextResult(text);
    } catch (error) {
      return toolErrorResult(error);
    }
  });

  return server;
}

/**
 * Start the stdio server. Provider configuration is deliberately not
 * validated here; individual tool calls resolve it after classification.
 */
async function main() {
  try {
    dotenv.config();
    const server = createMCPServer({ env: process.env, fetchImpl: fetch, logger: console });
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error('z.ai MCP Server running on stdio');
  } catch (error) {
    const safe = toSafeError(error);
    console.error(`Failed to start server: ${safe.code}: ${safe.message}`);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
