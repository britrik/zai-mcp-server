# z.ai MCP Server for Netlify

A Model Context Protocol (MCP) server that integrates with z.ai API, designed for easy deployment on Netlify.

## Recommended setup

Start with the [official MCP servers](docs/official-mcp-servers.md) for public web search, page reading, GitHub research and vision. For public search use `web_search_prime` with `search_query`. The [December 2026 check](docs/official-mcp-servers.md#search-comparison-worksheet) confirmed HTTP 404 on the custom search upstream at `/v1/search`. That request returned no results to compare for relevance.

The official MCP tools lack equivalents for `zai_chat` and `zai_summarize`. Keep existing client configurations intact while checking the [retirement checklist](docs/official-mcp-servers.md#retirement-checklist).

**Check the upstream contract before relying on legacy chat or summaries.** The [chat](index.js#L217-L218) and [summary](index.js#L272-L273) handlers both use `/v1/chat/completions`. The [default model](index.js#L30-L31) is `claude-3-sonnet-20240229` unless `ZAI_MODEL` is set. The [request builder](index.js#L55) appends the path directly to `ZAI_BASE_URL`, so omit the trailing slash to avoid a double slash. The [standard Z.ai Chat Completion API](https://docs.z.ai/api-reference/llm/chat-completion) documents `/api/paas/v4/chat/completions` and GLM models. Changing the base URL alone leaves the hardcoded suffix in place. An existing compatible gateway may handle these requests. Successful MCP discovery alone cannot confirm that it does.

## Custom service features

- **Chat Completion**: Conversational AI with z.ai's models
- **Search**: Legacy integration with an unresolved upstream error
- **Summarization**: Text summarization with customizable styles
- **Netlify Ready**: Authenticated, stateless Streamable HTTP deployment
- **Operations**: Error handling, validation, and environment configuration

## Custom service setup

### 1. Deploy to Netlify

1. Use this repository as a template or fork it
2. Connect your repository to Netlify
3. Set environment variables in Netlify dashboard:
   - `ZAI_API_KEY`: Your z.ai API key
   - `MCP_AUTH_TOKEN`: A strong random secret required for callers of `/mcp`
   - `ZAI_BASE_URL`: (Optional) Custom API base URL
   - `ZAI_MODEL`: (Optional) Default model to use

4. Deploy! Your MCP server will be available at: `https://your-site.netlify.app/mcp`

### 2. Local Development

```bash
# Clone your repository
git clone https://github.com/your-username/zai-mcp-server
cd zai-mcp-server

# Install dependencies
npm install

# Set up environment variables
cp .env.example .env
# Edit .env with your z.ai API key

# Run the server
npm run dev
```

## Tools Available

### zai_chat
Send messages to z.ai for conversational AI responses.

**Parameters:**
- `message` (required): The message to send
- `system_prompt`: Optional system prompt for context
- `temperature`: Randomness in responses (0-1)
- `max_tokens`: Maximum response length

### zai_search
Search using z.ai's search capabilities.

**Parameters:**
- `query` (required): Search query
- `limit`: Maximum number of results (default: 10)
- `filters`: Search filter criteria

### zai_summarize
Summarize text using z.ai.

**Parameters:**
- `text` (required): Text to summarize
- `length`: Summary length (short/medium/long)
- `style`: Summary style (bullets/paragraph/technical)

## Configuration

### Environment Variables

**Required:**
- `ZAI_API_KEY`: Your z.ai API key

**Optional:**
- `ZAI_BASE_URL`: API base URL (default: https://api.z.ai)
- `ZAI_MODEL`: Default model (default: claude-3-sonnet-20240229)
- `ZAI_MAX_TOKENS`: Default max tokens (default: 4000)
- `ZAI_TEMPERATURE`: Default temperature (default: 0.7)
- `ZAI_DISABLE_CUSTOM_SEARCH`: Set to exactly `true` to omit `zai_search` from
  tool discovery and reject calls with guidance to use the official `web_search_prime`
  tool. Defaults to off; restart the server (or redeploy Netlify) after changing it.

## Integration with Poke

1. After deploying to Netlify, your MCP server URL will be: `https://your-site.netlify.app/mcp`
2. Add this URL to your Poke MCP connections
3. Start using z.ai through Poke!

## Repository Structure

```
├── index.js                 # Main MCP server implementation
├── netlify/
│   └── functions/
│       └── mcp.js          # Netlify serverless function
├── netlify.toml            # Netlify configuration
├── package.json            # Dependencies and scripts
├── .env.example            # Environment variable template
└── README.md               # This file
```

## Development

### Running Locally

The server runs using stdio transport for local MCP client connections:

```bash
npm start
```

### Local security checks

`npm run scan:public` requires Linux x86_64 with bash, Git, Node.js, curl,
`sha256sum`, GNU tar and standard POSIX utilities. It downloads Gitleaks 8.30.1
and verifies its pinned SHA-256 before scanning. On other platforms, run the
scan in CI or a Linux x86_64 container; the script fails closed rather than
pretending to scan.

### Testing with MCP Inspector

You can test the server locally using the MCP Inspector tool:

```bash
npx @modelcontextprotocol/inspector node index.js
```

## Deployment

### Netlify Deployment

This repository is configured for automatic deployment on Netlify:

1. **Automatic Builds**: Netlify will automatically install dependencies and deploy
2. **Serverless Functions**: The MCP server runs as a Netlify function
3. **Environment Variables**: Configure in Netlify dashboard under Site Settings → Environment Variables
4. **Custom Domain**: Optional - set up a custom domain in Netlify

The Functions v2 handler maps directly to `/mcp` using `config.path`; no redirect
is needed. Each POST creates a fresh server and transport, returns JSON, and
closes them after the response. There are no session IDs or persistent SSE
connections. GET and DELETE return 405 after authentication. OPTIONS preflight
does not require authentication.

Set `MCP_AUTH_TOKEN` in Netlify's function environment to a strong random secret
(for example, generate one with `openssl rand -hex 32`). This token authenticates
your MCP clients; it is **not** your upstream `ZAI_API_KEY` or an official-server
Coding Plan key. Without it the function fails closed with a configuration error
(500); missing or incorrect bearer credentials return 401. Local stdio does not
require `MCP_AUTH_TOKEN`. Never commit real tokens.

Connect using a Streamable HTTP-capable client, for example this Claude Code-style
configuration (replace the placeholder securely in your client configuration):

```json
{
  "mcpServers": {
    "custom-zai": {
      "type": "http",
      "url": "https://your-site.netlify.app/mcp",
      "headers": { "Authorization": "Bearer <MCP_AUTH_TOKEN>" }
    }
  }
}
```

### Testing Your Deployment

After deployment, test your MCP server:

```bash
curl https://your-site.netlify.app/mcp \
  -H "Authorization: Bearer ${MCP_AUTH_TOKEN}" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"curl","version":"1.0.0"}}}'
```

Export `MCP_AUTH_TOKEN` in your shell first using the same secret configured in
Netlify. The response should contain the server's capabilities and no
`Mcp-Session-Id` header. Send `tools/list` in a separate authenticated POST;
stateless requests do not need a session from the initialization response.

## Usage Examples

### Using zai_chat

```json
{
  "tool": "zai_chat",
  "arguments": {
    "message": "What is the capital of France?",
    "temperature": 0.7,
    "max_tokens": 1000
  }
}
```

### Using zai_search

```json
{
  "tool": "zai_search",
  "arguments": {
    "query": "latest developments in AI",
    "limit": 5
  }
}
```

### Using zai_summarize

```json
{
  "tool": "zai_summarize",
  "arguments": {
    "text": "Your long text here...",
    "length": "medium",
    "style": "paragraph"
  }
}
```

## Troubleshooting

### Common Issues

**Server won't start locally:**
- Check that `ZAI_API_KEY` is set in your `.env` file
- Verify Node.js version is 18 or higher: `node --version`
- Ensure dependencies are installed: `npm install`

**Netlify deployment fails:**
- Check build logs in Netlify dashboard
- Verify environment variables are set correctly
- Ensure `package.json` and `netlify.toml` are committed

**API errors:**
- Verify your z.ai API key is valid
- Check `ZAI_BASE_URL` is correct
- Review API rate limits

## License

MIT License - feel free to use and modify as needed.

## Author

Richard Hewitt

## Support

For issues with this MCP server template, please create an issue in this repository.
For z.ai API questions, consult the z.ai documentation.

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.
