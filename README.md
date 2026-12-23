# z.ai MCP Server for Netlify

A Model Context Protocol (MCP) server for Z.ai and deployment-configured
OpenAI-compatible chat and summarization endpoints. It is designed for a
single operator whose agents call models through one authenticated endpoint
without receiving the provider credentials.

The package, repository and MCP identity are `private-model-gateway`, version
`2.0.0` (previously `zai-mcp-server`). Anthropic is planned for 2.1.0 and is not a
runtime provider in this release.

## Private cloud-agent model

This server is a gateway, not a public resale service:

- The operator configures the only provider, model, and endpoint. Callers
  cannot select a provider, model, URL, headers, or arbitrary upstream options.
- Provider API keys stay in the server environment. Hosted callers
  authenticate separately with `MCP_AUTH_TOKEN`. The Netlify function fails
  closed when that token is unset or empty, and every request, including a
  CORS `OPTIONS` preflight, requires a matching bearer token.
- Provider keys are never intentionally returned in tool results, error
  messages, or logs. Tool failures use fixed safe errors.
- Each hosted POST is limited by `MCP_MAX_REQUEST_BYTES`, each tool input by
  `LLM_MAX_INPUT_BYTES`, and each response by the configured output-token
  ceiling. JSON-RPC batches are rejected so one POST cannot fan out provider
  calls.
- This stateless function has **no durable aggregate request or spend
  quota**. Configure provider-side budgets/quotas and, where available,
  platform rate limiting. Treat those external controls as mandatory for a
  hosted deployment.
- Do not embed a long-lived MCP token in public browser code. CORS is not a
  substitute for caller authentication, and CORS preflight cannot carry the
  bearer credential. Use a confidential backend or proxy that authenticates
  to `/mcp`; direct public-browser use is not supported.

## Provider support

| Provider | 2.0.0 status | Credential | Model and endpoint |
| --- | --- | --- | --- |
| Z.ai | Supported | `LLM_ZAI_API_KEY` (legacy `ZAI_API_KEY`) | Defaults to `glm-5.4` at `https://api.z.ai/api/paas/v4/chat/completions` |
| Custom OpenAI-compatible | Supported | Optional `LLM_OPENAI_COMPATIBLE_API_KEY` | Explicit model and base URL or full endpoint required |
| Anthropic native Messages | Planned for 2.1.0 | Not available | `LLM_PROVIDER=anthropic` is rejected; no Anthropic runtime registry entry exists |

Both supported providers use the same OpenAI-compatible chat-completions
adapter. The adapter is not selected by model name.

## Quickstarts

### Running from a repository checkout

The checkout contains the tests, scanner scripts, lockfile and `.env.example`.
Install and run from a checkout:

```sh
npm ci --ignore-scripts --no-audit --no-fund
cp .env.example .env
# Set the provider variables in .env, then:
npm start
```

Run the offline checks from that checkout:

```sh
node --test
node --test consumer-install.test.js
bash scripts/gitleaks-scan.sh public --all
```

### Running from an unpacked tarball

The npm tarball is runtime-only. It does not include tests, `.env.example`, the
lockfile, or the scanner scripts, and it intentionally defines no `test`,
`test:consumer`, or `scan:public` script. Install runtime dependencies without
lifecycle scripts, create your environment file manually, and start:

```sh
npm install --ignore-scripts --no-audit --no-fund
# Create .env with the provider and MCP_AUTH_TOKEN settings, then:
npm start
```

Use a repository checkout for tests, consumer-install verification, and secret
scans. Do not run checkout-only commands from an unpacked tarball.

### Z.ai

```sh
npm ci --ignore-scripts --no-audit --no-fund
cp .env.example .env
# Set LLM_ZAI_API_KEY in .env, then:
npm start
```

The default base is `https://api.z.ai/api/paas/v4`, the default endpoint path
is `/chat/completions`, and the default model is `glm-5.4`. The server starts
without a key; a canonical tool call then returns a safe configuration error
until a key is configured.

### Custom hosted or loopback endpoint

Set `LLM_PROVIDER=openai-compatible`, `LLM_BASE_URL`, and `LLM_MODEL`. A
credential is optional; a keyless custom endpoint receives no `Authorization`
header. For example:

```sh
LLM_PROVIDER=openai-compatible
LLM_BASE_URL=https://gateway.example.com/v1
LLM_MODEL=your-model
# Optional:
LLM_OPENAI_COMPATIBLE_API_KEY=dummy-test-credential-123
```

For a loopback server, HTTP is allowed only for loopback addresses such as
`http://127.0.0.1:8080/v1`, `http://localhost:8080/v1`,
`http://model.localhost:8080/v1`, or `http://[::1]:8080/v1`. Other HTTP
endpoints require the explicit `LLM_ALLOW_INSECURE_HTTP=true` override.

Use `LLM_ENDPOINT_URL` for a complete endpoint instead of base/path joining,
or `LLM_ENDPOINT_PATH` to replace the default `/chat/completions` path. A full
endpoint takes precedence and does not validate an unused base or path.
Credentials in URLs, protocol-relative URLs, encoded separators, dot-segment
traversal, query strings, and fragments are rejected. The upstream client
never follows redirects.

If the custom endpoint does not support temperature, set
`LLM_SUPPORTS_TEMPERATURE=false` and omit `LLM_TEMPERATURE`. Supplying this
setting for Z.ai is an error because the Z.ai profile has fixed bounds.

## Tools and migration

Discovery advertises exactly `llm_chat` then `llm_summarize`:

- `llm_chat`: `message` is required; optional `system_prompt`, `max_tokens`,
  and `temperature` are accepted. Unknown fields are rejected.
- `llm_summarize`: `text` is required; optional `length` is
  `short|medium|long` and optional `style` is
  `bullets|paragraph|technical`. The fixed summary temperature is 0.5 where
  supported.

For compatibility, `zai_chat` and `zai_summarize` map to the canonical tools.
They are not advertised. `LLM_ENABLE_ZAI_TOOL_ALIASES=false` disables them;
unset/empty or any other value leaves them enabled.

`zai_search` is retired in 2.0.0. It is never advertised and always returns
fixed migration guidance to `web_search_prime` or a separately configured
search MCP, before provider configuration or network access.
`ZAI_DISABLE_CUSTOM_SEARCH` has no effect and cannot restore search. This
local removal does not complete the external retirement gates: production
consumer inventory, owner sign-off, staged 1.x disablement, observation, and
separate cutover approval remain required. See the
[official-server guide](docs/official-mcp-servers.md#retirement-checklist).

### 1.x to 2.0.0 migration table

| 1.x setting or call | 2.0.0 behavior |
| --- | --- |
| `ZAI_API_KEY` | Legacy alias for `LLM_ZAI_API_KEY`; canonical value wins with a fixed conflict warning |
| `ZAI_BASE_URL` | Legacy alias for `LLM_BASE_URL`; the exact retired base `https://api.z.ai` or `https://api.z.ai/` migrates to the documented Z.ai base |
| `ZAI_MODEL` | Legacy alias for `LLM_MODEL`; with the retired base, exact model `claude-3-sonnet-20240229` migrates to `glm-5.4` |
| `ZAI_MAX_TOKENS` | Legacy alias for `LLM_MAX_TOKENS` |
| `ZAI_TEMPERATURE` | Legacy alias for `LLM_TEMPERATURE` |
| `ZAI_DISABLE_CUSTOM_SEARCH` | Ignored; it cannot restore search |
| `zai_chat` | Unlisted compatibility alias for `llm_chat`; disable with `LLM_ENABLE_ZAI_TOOL_ALIASES=false` |
| `zai_summarize` | Unlisted compatibility alias for `llm_summarize`; disable with `LLM_ENABLE_ZAI_TOOL_ALIASES=false` |
| `zai_search` | Retired; returns fixed guidance to use `web_search_prime` or a separate search MCP without provider configuration or network access |

## Configuration

Environment values are read per request. Canonical `LLM_*` values take
precedence over in-scope legacy aliases; a conflict produces a fixed warning
without values. Custom-provider mode never reads `ZAI_*` aliases or
`OPENAI_API_KEY`.

| Setting | Scope and default | Purpose |
| --- | --- | --- |
| `LLM_PROVIDER` | `zai` | `zai` or `openai-compatible`; `anthropic` is rejected |
| `LLM_ZAI_API_KEY` | Z.ai, required | Canonical Z.ai credential; alias `ZAI_API_KEY` |
| `LLM_OPENAI_COMPATIBLE_API_KEY` | Custom, optional | Custom credential; no alias |
| `LLM_BASE_URL` | Provider default/none | Base URL; Z.ai alias `ZAI_BASE_URL` |
| `LLM_ENDPOINT_URL` | Unset | Full endpoint override |
| `LLM_ENDPOINT_PATH` | `/chat/completions` | Relative endpoint path |
| `LLM_MODEL` | `glm-5.4` for Z.ai; required for custom | Model; Z.ai alias `ZAI_MODEL` |
| `LLM_MAX_TOKENS` | `4000` | Operator output ceiling; Z.ai alias `ZAI_MAX_TOKENS`; Z.ai range `1..131072`, custom `1..9007199254740991` |
| `LLM_TEMPERATURE` | `0.7` | Chat default; Z.ai alias `ZAI_TEMPERATURE`; Z.ai `0..1`, custom `0..2` |
| `LLM_SUPPORTS_TEMPERATURE` | Custom only | Exact `false` disables temperature; supplying it for Z.ai is an error |
| `LLM_MAX_INPUT_BYTES` | `131072` | Tool input limit, `1024..1048576` |
| `LLM_REQUEST_TIMEOUT_MS` | `60000` | Header/body timeout, `1000..600000` |
| `LLM_ALLOW_INSECURE_HTTP` | `false` | Exact `true` permits non-loopback HTTP |
| `LLM_ENABLE_ZAI_TOOL_ALIASES` | Enabled | Exact `false` disables compatibility aliases |
| `MCP_AUTH_TOKEN` | Hosted, required | Caller bearer token, independent of provider keys |
| `MCP_MAX_REQUEST_BYTES` | `262144` | Hosted actual-byte preflight limit, `1024..1048576` |

Integer settings use digits only; exponent, hexadecimal, fractional, and
out-of-range values are rejected. `LLM_MAX_INPUT_BYTES` accepts equality. The
upstream response limit is fixed at 1 MiB of decoded bytes, and redirects are
never followed.

### Retired Z.ai template migration

When the effective Z.ai base is exactly `https://api.z.ai` or
`https://api.z.ai/`, it is migrated to the documented base and a fixed
warning is emitted. If the model is also exactly
`claude-3-sonnet-20240229`, it is migrated to `glm-5.4`. Other models and
custom gateways are preserved, and arbitrary paths are never rewritten. A
full endpoint override still receives the model migration but keeps its URL.

## Runtime support

- Node.js `>=18.14.1` remains the compatibility target. Node 18 is past its
  upstream support window; test it explicitly before using it.
- Node 24 is the Netlify/build runtime and the recommended production
  runtime.
- Install from this repository or an approved locally built/release tarball.
  Do not install the unrelated historical public npm package; npm publication
  remains unapproved.
- `@hono/node-server` stays on the `^1.19.20` range. The 1.x line supports
  Node `>=18.14.1`, and the consumer-install test verifies the selected
  resolution. No incompatible 1.x release is known, so the range is retained
  to receive patch fixes rather than pinning an exact version without evidence.

## Local stdio and hosted Netlify setup

### Local stdio

```sh
cp .env.example .env
# Edit .env; loading is local to main() and does not validate at startup.
npm start
```

Use an MCP client's stdio configuration with `node /absolute/path/to/index.js`.
Local stdio does not require `MCP_AUTH_TOKEN`; hosted callers do.

### Netlify

The Functions v2 handler maps to `/mcp` through `config.path`; no redirect is
needed. Each POST creates a fresh stateless server and transport, returns
JSON, and closes them. There are no session IDs. GET/DELETE return 405 after
authentication, and `OPTIONS` preflight also requires a valid bearer token.
Set `MCP_AUTH_TOKEN` to a strong random secret, for example one generated
outside the repository with `openssl rand -hex 32`, and set the provider
variables server-side.

Example Streamable HTTP client configuration (replace the reserved example
URL and placeholder only in your private client configuration):

```json
{
  "mcpServers": {
    "private-llm": {
      "type": "http",
      "url": "https://example.com/mcp",
      "headers": { "Authorization": "Bearer <MCP_AUTH_TOKEN>" }
    }
  }
}
```

### Netlify release runbook

No Netlify project, deploy setting, or external environment is changed by
this repository. When a project is created later:

1. Start with automatic production publishing disabled. Enable a production
   deploy only after the manifest and artifact audit pass.
2. Keep provider credentials out of preview deployments. Previews must not
   receive `LLM_ZAI_API_KEY`, `LLM_OPENAI_COMPATIBLE_API_KEY`, or legacy
   `ZAI_API_KEY` values.
3. Keep the intentional `public/` publish directory containing only the
   minimal public asset. Review the function manifest and archive contents
   before release; tests/fixtures/specs/local state must remain outside the
   deploy artifacts.
4. Keep `MCP_AUTH_TOKEN` separate from provider credentials and distribute it
   only through the client's secure configuration mechanism. Rotate it
   independently of provider keys.
5. Re-check provider budgets, quotas, and platform rate limits before enabling
   hosted traffic.

The external-AI PR review workflow is disabled. Re-enabling it requires
separate approval, trusted-base execution, data minimization, and documented
Z.ai recipient/data-flow/retention terms.

## Synthetic smoke procedure

Offline tests are not live-provider or production evidence. For a synthetic
local smoke test:

1. Start a loopback OpenAI-compatible mock that returns a fixed synthetic
   response and records only synthetic headers/bodies.
2. Start stdio with `LLM_PROVIDER=openai-compatible`,
   `LLM_BASE_URL=http://127.0.0.1:<port>/v1`, and a synthetic model. Use a
   loopback or reserved example host, not a private gateway.
3. Call `llm_chat` and `llm_summarize` with synthetic text. Confirm the exact
   two-tool discovery, request path, model, and limits. Do not capture real
   keys or private output.
4. For a hosted smoke, send an authenticated `tools/list` and one synthetic
   tool call to the reserved-origin test harness. Confirm 401 without a
   caller token, 500 when the server token is unset, no session header, and no
   credential in output. Keep provider responses out of issues and logs.

Live provider smoke, production observation, consumer inventory/sign-off, and
cutover are external gates and are not performed by this repository's tests.

## Development and verification

```sh
node --test
node --test consumer-install.test.js
bash scripts/gitleaks-scan.sh public --all
```

`node --test` runs offline `node:test` suites, including loopback transports
and scanner tests. `bash scripts/gitleaks-scan.sh public --all` requires Linux
x86_64 with bash, Git, Node.js, curl, `sha256sum`, GNU tar, and standard POSIX
utilities; it downloads Gitleaks 8.30.1 and verifies its pinned SHA-256. Other
platforms must run the scan in CI or a Linux container.

Use the MCP Inspector for manual local checks:

```sh
npx @modelcontextprotocol/inspector node index.js
```

## Repository structure

```
├── index.js                 # MCP factory, tool dispatch, stdio entry point
├── config.js                # Pure environment/provider configuration
├── providers.js             # Static provider profiles and shared adapter
├── tools.js                 # Canonical schemas, classification, validation
├── upstream.js              # Shared bounded upstream transport
├── errors.js                # Fixed safe errors
├── metadata.cjs             # CommonJS package metadata bridge
├── netlify/functions/mcp.js # Authenticated stateless HTTP boundary
├── fixtures/                # Test-only adapters and loopback helpers
├── docs/official-mcp-servers.md
├── netlify.toml
├── package.json
└── .env.example
```

## License

MIT License.

## Author

Richard Hewitt

## Support

For issues with this server, create an issue in this repository without
credentials, private endpoints, request bodies, or provider responses. For
Z.ai API questions, consult the Z.ai documentation.

## Contributing

Contributions are welcome. Keep changes offline-testable, preserve the
required CI check names, and do not commit secrets or private operational
data.
