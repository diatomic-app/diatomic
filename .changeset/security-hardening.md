---
"@diatomic-app/design": patch
"@diatomic-app/cli": patch
"@diatomic-app/agent": patch
---

Security hardening across the hosted Cloudflare MCP Worker, MCP App view, brand URL fetcher, and local preview server: enforce request body size limits, POST-only `/mcp`, security headers, and CPU limits on Cloudflare Workers; add a strict CSP meta tag and surface color validation to the MCP App view; block SSRF to private/loopback/metadata IPs with redirect validation, timeouts, and download size caps in `studyBrandSource`; and enforce `Sec-Fetch-Site` + `X-Content-Type-Options: nosniff` in the preview server.
