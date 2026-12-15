# Antigravity Driver

Implements the `DriverPort` contract for Google Antigravity CLI (`agy`) using its Agent Client Protocol (`agy acp`) stdio JSON-RPC server and an authenticated loopback HTTP MCP bridge for SDK extension tools.

## Boundaries

- Depends only on `@hi-harness/harness-adapter` within the hi harness workspace.
- Configuration and plugin types are exported from `./contract`.
- Native capability declarations, model catalog discovery, streaming updates, mid-turn steering, permission requests, cancellation, and session resume map directly to `agy acp`.
- With a Runtime-managed key, the driver selects `gemini-api-key` through ACP before opening or resuming a session. The host’s settings, permission rules and session directory stay in use.
- Catalog requests use `GOOGLE_GEMINI_BASE_URL` or the default Gemini API endpoint. Discovery preserves native IDs and probes additional Gemini API chat IDs on a temporary ACP session. Incomplete pages are retried on the next discovery.
- The driver maps `ask` to `default` and `auto` to `accept-edits`. For `full`, it uses native Auto when available and grants one-time ACP approvals even when the peer only supports the default mode.
- Prompt attachments support `resource_link` blocks and `image` blocks when the peer advertises `promptCapabilities.image`.
