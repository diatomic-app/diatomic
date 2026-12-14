# Hosted Diatomic MCP server

The four stateless design tools (`design_scale`, `component_render`, `component_check`,
`design_export`) over MCP's Streamable HTTP transport at `/mcp`, on Cloudflare Workers. This is
the URL Claude's and ChatGPT's app directories connect to. No files, shell, network or state.

- `pnpm --filter @diatomic-app/mcp-worker dev` runs it locally on workerd.
- `pnpm --filter @diatomic-app/mcp-worker check` bundles it without deploying (CI does this).
- Deploying makes it public: run the **Hosted MCP** workflow by hand with "deploy" ticked, or
  `pnpm --filter @diatomic-app/mcp-worker deploy`. Then uncomment the `mcp.diatomic.app` route
  in `wrangler.jsonc`.

Limits: 60 requests a minute per IP (Workers rate limiting). Logs: method, tool name, status
and duration only, which is what [the privacy policy](https://diatomic.app/privacy) promises.
Set `OPENAI_APPS_CHALLENGE` before submitting to ChatGPT.
