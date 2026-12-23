# Official Z.ai MCP servers

Prefer the official servers for new clients using the capabilities listed below (oss-radar #37). Keep existing custom chat and summarization clients available. In 2.0.0 those custom capabilities use the canonical names `llm_chat` and `llm_summarize`; the old `zai_chat` and `zai_summarize` names remain compatibility aliases, not separate tools.

## Services and tools

| Server | Tools | Endpoint / launch |
| --- | --- | --- |
| Web Search | `web_search_prime` | `https://api.z.ai/api/mcp/web_search_prime/mcp` |
| Web Reader | `webReader` | `https://api.z.ai/api/mcp/web_reader/mcp` |
| Zread | `search_doc`, `get_repo_structure`, `read_file` | `https://api.z.ai/api/mcp/zread/mcp` |
| Local vision | See below | `npx -y @z_ai/mcp-server@0.1.6` |

The published vision package **0.1.6** registers these tools:

- `ui_to_artifact`: convert UI screenshots into code, prompts, specs or descriptions.
- `extract_text_from_screenshot`: OCR screenshot text.
- `diagnose_error_screenshot`: diagnose errors shown in screenshots.
- `understand_technical_diagram`: interpret architecture and other diagrams.
- `analyze_data_visualization`: interpret charts and dashboards.
- `ui_diff_check`: compare UI screenshots.
- `analyze_image`: general image analysis.
- `analyze_video`: video analysis.

The official vision documentation instead calls the last two `image_analysis`
and `video_analysis`. Use the actual tool names exposed by your installed version;
the names above were checked against the published 0.1.6 package.

For Web Search, confirm the name in `tools/list` before calling it. The
official server advertised `web_search_prime` with required argument
`search_query` during the December 2026 preflight. A client may add a
namespace. The custom tool instead accepts `query`.

## Client configuration

Use **Streamable HTTP** for the remote servers and an
`Authorization: Bearer <Coding Plan API key>` header. Do **not** use the legacy
SSE `?Authorization=` URL form: credentials in URLs can leak through logs and
history. The following Claude Code-style `mcpServers` configuration adds the
official servers without replacing your existing custom-server entry. Client
configuration formats vary; use a client that supports Streamable HTTP.

```json
{
  "mcpServers": {
    "official-zai-search": {
      "type": "http",
      "url": "https://api.z.ai/api/mcp/web_search_prime/mcp",
      "headers": { "Authorization": "Bearer <CODING_PLAN_API_KEY>" }
    },
    "official-zai-reader": {
      "type": "http",
      "url": "https://api.z.ai/api/mcp/web_reader/mcp",
      "headers": { "Authorization": "Bearer <CODING_PLAN_API_KEY>" }
    },
    "official-zai-zread": {
      "type": "http",
      "url": "https://api.z.ai/api/mcp/zread/mcp",
      "headers": { "Authorization": "Bearer <CODING_PLAN_API_KEY>" }
    },
    "official-zai-vision": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@z_ai/mcp-server@0.1.6"],
      "env": {
        "Z_AI_API_KEY": "<CODING_PLAN_API_KEY>",
        "Z_AI_MODE": "ZAI"
      }
    }
  }
}
```

Vision requires **Node >=22 per the official docs**, although package metadata
declares >=18. Its environment names (`Z_AI_API_KEY`, `Z_AI_MODE`) differ from
this custom server's `ZAI_*` configuration. Keep real keys out of source control;
use your client's secure configuration mechanism.

## Coverage

| Custom tool | Official equivalent | Compatibility |
| --- | --- | --- |
| `llm_chat` (canonical; `zai_chat` compatibility alias) | Not covered | No generic text-chat tool in these official MCP servers. |
| `llm_summarize` (canonical; `zai_summarize` compatibility alias) | Not covered | No arbitrary-text summarization tool; `webReader` retrieves pages rather than replacing summarization. |
| `zai_search` | `web_search_prime` | Retired in 2.0.0. The old functional comparison was not drop-in: tool name, arguments and results differ. |

`llm_chat` and `llm_summarize` are the only names advertised by 2.0.0.
`zai_chat` and `zai_summarize` are accepted compatibility aliases while
`LLM_ENABLE_ZAI_TOOL_ALIASES` is not exactly `false`; they are not separate
canonical tools. `zai_search` is always retired and
`ZAI_DISABLE_CUSTOM_SEARCH` cannot restore it.

## Migrating a public search client

Check the [supported tools list](https://docs.z.ai/devpack/tool/others) and
[usage policy](https://docs.z.ai/devpack/usage-policy) before adding a hub.
The plan is subscriber-only. Never share a personal Coding Plan key through
a multi-user hub. If the hub's eligibility is unclear, leave it unchanged
and use a supported personal client such as Claude Code.

For a public query, the MCP `tools/call` parameters for the tool seen in
discovery look like this.

```json
{
  "name": "web_search_prime",
  "arguments": { "search_query": "MDN fetch API Response.ok" }
}
```

Use the name and input schema from the client's own discovery response.
Do not copy custom `limit` or `filters` fields blindly. If they restrict
the search to a particular collection, preserve the original workflow until
you can enforce the same restriction. Keep private queries out of public
search even when a filter is available.

## Access, cost and privacy

- These MCP services are **GLM Coding Plan only**, available across plan tiers.
  Use a **Coding Plan key**, not a standard API key: obtain it from Personal
  Coding Plan or Team Coding Plan → My Plan. A paid standard API account alone
  does not establish MCP entitlement. Follow the supported-client usage policy.
- Current documented Web Search, Web Reader and Zread costs are **1.2 credits
  per call**, deducted from plan credits. Vision uses model/token-based credit
  accounting, not the flat remote-tool rate. Quotas and pricing can change;
  check the current plan documentation before rollout.
- Remote servers are proprietary hosted services: availability, access policy
  and pricing remain dependencies on Z.ai. No open-source implementation
  license is stated for these remote services. The local npm package declares
  **Apache-2.0**, which does not license the hosted services.
- Queries, URLs and other remote tool inputs go to Z.ai. **Do not send private
  payloads to remote search/reader**, including secrets, confidential text,
  internal URLs or token-bearing links. Zread is intended for public repositories.
  Local vision transport does not mean offline inference: selected images/video
  content are sent to Z.ai for analysis.

## Check the configuration offline

From this repository, pass a Claude Code-style JSON file with a top-level
`mcpServers` map to the checker. It reads standard input only. It never starts
a configured command or sends data to a provider.

```sh
node check-official.js < .mcp.json
```

In PowerShell use `Get-Content -Raw .mcp.json | node check-official.js`.

The output contains only four fixed service names and their states.

- `configured` means the entry matches the documented template. The checker
  cannot confirm authentication, plan access or tool availability.
- `disabled` means the entry has `disabled: true`.
- `invalid` means a recognized entry differs from the template. The example
  placeholders above and unexpanded variable references produce this result.
  Keep secrets in your client's credential manager.
- `missing` means no exact URL or pinned vision launch matched. Alternate
  versions, aliases behind a proxy, query strings and project scopes are
  outside this check.

For duplicates, configured wins over invalid, then disabled, then missing.
Exit code 1 indicates an invalid aggregate state. Code 2 indicates unreadable
input or a missing server map. Code 0 allows absent or disabled services.
Review the reported states before rollout.

## Retirement checklist

1. Inventory client configurations, hub registrations and scheduled jobs. Record each owner, tool name and last verified use. Exclude credentials, request bodies and private query text. An empty local inventory cannot establish that a hosted endpoint is unused.
2. For public search, migrate the argument from `query` to `search_query` and check result parsing against a saved public fixture. Confirm that no private-index workflow depends on the old behavior. Never route private material to a public search provider.
3. Keep `llm_chat` and `llm_summarize` available, including the
   `zai_chat`/`zai_summarize` compatibility aliases for existing clients,
   until each consumer has a tested replacement or its owner confirms
   retirement. Web Reader retrieves pages. It cannot replace arbitrary-text
   summarization.
4. Retain the custom endpoint and its existing authentication settings. Keep a rollback copy of each client configuration in its original secure store. Restore it if a client loses required functionality. Restoring a client cannot fix the upstream 404.
5. Obtain separate approval before changing the deployed service. On a 1.x
   staging deployment only, `ZAI_DISABLE_CUSTOM_SEARCH=true` can hide search
   and a restart applies the flag; reverting the flag and restarting restores
   1.x discovery. The flag has no effect in 2.0.0, where `zai_search` is
   always retired and returns fixed migration guidance. Retire the endpoint
   only after the owner inventory and usage review show no remaining
   dependencies.

The custom Netlify endpoint uses its own `MCP_AUTH_TOKEN`. Official remote services use separate Coding Plan credentials. Never reuse one token for the other.

## Pre-2.0 search comparison worksheet (historical evidence)

This worksheet is retained as **pre-2.0 evidence only**. It describes the
retired 1.x `zai_search` implementation and cannot be run against 2.0.0,
where `zai_search` is always retired. Do not treat the historical procedure or
fictional example as current behavior or as a completed relevance
comparison.

Use a clean client session with no project context. Confirm both tools are
available and the plan allows the trial before spending credits. Use only
the public queries below. Record no credentials, response bodies, account
details or error text.

Use direct tool calls in a supported client. Before week 1, try Q1 once per
tool and require at least one result from each. If either fails, stop and
check access and response format. Only an empty `results` array counts as
an empty custom search. Record a missing list, a non-array value or even
one malformed hit as `error`. The tool rejects the whole list to preserve
ranks. Discovery alone cannot verify the response format.

| ID | Query text | Target page |
| --- | --- | --- |
| Q1 | Python argparse add_argument nargs | [argparse](https://docs.python.org/3/library/argparse.html) |
| Q2 | MDN fetch API Response.ok | [Response.ok](https://developer.mozilla.org/en-US/docs/Web/API/Response/ok) |
| Q3 | PostgreSQL CREATE INDEX CONCURRENTLY | [CREATE INDEX](https://www.postgresql.org/docs/current/sql-createindex.html) |
| Q4 | Kubernetes Deployment rolling update strategy | [Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/) |

The December 2026 preflight found the Q1 target through official search.
The custom upstream route `/v1/search` returned HTTP 404. Keep the paired
trial on hold until both tools pass preflight. A failed request cannot
establish comparative relevance.

Number weeks 1–4 from the first trial week. Each week run each query through
custom search (`zai_search`) and official search (`web_search_prime`) back to
back. Use identical text, default result counts, no filters and the same
client timeout. In odd weeks start with custom for Q1 and Q3 and official
for Q2 and Q4. Reverse the order in even weeks. Allow for 2 preflight calls
plus 16 measured pairs (32 calls). Disable retries. Record any extra calls
separately with preflight costs and never substitute them for a planned call.

| Week | ID | Tool | Order | Outcome | Rank | Elapsed ms | Charge and unit |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Q1 | zai_search | 1 | success | miss | 450 | unknown |

The example row is fictional. Replace it with one row per measured attempt.

- Order is 1 or 2 within the pair. Time from tool dispatch to the complete
  response or timeout, excluding model inference.
- Use `success` for a nonempty response, `empty` for no results, `timeout` for
  a client timeout, `platform` for a confirmed hosting failure (including a
  function cutoff), or `error` for any other failure. Avoid guessing the cause.
- A hit is the first matching rank (1–3). Compare the linked host and path,
  ignoring fragments, query strings, trailing slashes and locale or version
  segments. Record `miss` for every other attempt, including failures.
- Use the applicable provider's per-call usage record and its displayed unit.
  Enter `unknown` if the charge cannot be attributed. Never substitute a list
  price or compare custom API billing numerically with Coding Plan credits.

Per tool, report hits and successes divided by measured attempts, median
elapsed time for successes only (`N/A` if none), observed charges by unit
and count of unknown charges. Flag each week/ID missing either tool's row.
Check whether hosted processing and retention suit the public workload.
The two services may search different collections. Public documentation
discovery does not establish private-index parity.

## Sources

- [Web Search MCP](https://docs.z.ai/devpack/mcp/search-mcp-server)
- [Web Reader MCP](https://docs.z.ai/devpack/mcp/reader-mcp-server)
- [Zread MCP](https://docs.z.ai/devpack/mcp/zread-mcp-server)
- [Vision MCP, environment and Node requirements](https://docs.z.ai/devpack/mcp/vision-mcp-server)
- [Official npm package and license](https://www.npmjs.com/package/@z_ai/mcp-server)
- [Published 0.1.6 artifact (actual tool registrations)](https://registry.npmjs.org/@z_ai/mcp-server/-/mcp-server-0.1.6.tgz)
- [Plan access and credit pricing](https://docs.z.ai/devpack/overview)
- [MCP entitlement FAQ](https://docs.z.ai/devpack/faq)
- [API key types](https://docs.z.ai/devpack/notice/api-key-management)
- [Usage policy](https://docs.z.ai/devpack/usage-policy)
