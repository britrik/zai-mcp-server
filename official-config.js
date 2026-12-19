/** Offline inspection of the four client entries documented in docs/official-mcp-servers.md. */
const endpoints = new Map([
  ['https://api.z.ai/api/mcp/web_search_prime/mcp', 'search'],
  ['https://api.z.ai/api/mcp/web_reader/mcp', 'reader'],
  ['https://api.z.ai/api/mcp/zread/mcp', 'zread'],
]);
const priority = ['missing', 'disabled', 'invalid', 'configured'];

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasBearerHeader(headers) {
  if (!isObject(headers)) return false;
  const names = Object.keys(headers).filter((name) => name.toLowerCase() === 'authorization');
  if (names.length !== 1) return false;
  const value = headers[names[0]];
  return typeof value === 'string' && /^Bearer +[a-z0-9._~+/-]+=*$/i.test(value);
}

function isVisionLaunch({ command, args }) {
  return command === 'npx' && Array.isArray(args) && args.length === 2 &&
    args[0] === '-y' && args[1] === '@z_ai/mcp-server@0.1.6';
}

function matchesTemplate(server, service) {
  if ('disabled' in server && server.disabled !== false) return false;
  if (service !== 'vision') {
    return server.type === 'http' && !('command' in server) && hasBearerHeader(server.headers);
  }
  const key = server.env?.Z_AI_API_KEY;
  return server.type === 'stdio' && !('url' in server) && server.env?.Z_AI_MODE === 'ZAI' &&
    typeof key === 'string' && /^[a-z0-9._~+/-]+=*$/i.test(key);
}

/**
 * Inspect the global server map without executing commands or resolving secrets.
 * @param {unknown} configuration Parsed client JSON.
 * @returns {Record<string, string>} Fixed service names and template states only.
 */
export function inspectOfficialServers(configuration) {
  if (!isObject(configuration) || !isObject(configuration.mcpServers)) {
    throw new TypeError('Expected an mcpServers object.');
  }
  const result = { search: 'missing', reader: 'missing', zread: 'missing', vision: 'missing' };
  for (const server of Object.values(configuration.mcpServers)) {
    if (!isObject(server)) continue;
    const service = endpoints.get(server.url) ?? (isVisionLaunch(server) ? 'vision' : undefined);
    if (!service) continue;
    const state = server.disabled === true ? 'disabled' :
      matchesTemplate(server, service) ? 'configured' : 'invalid';
    if (priority.indexOf(state) > priority.indexOf(result[service])) result[service] = state;
  }
  return result;
}
