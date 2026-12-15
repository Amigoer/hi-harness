# Antigravity Driver

Implements the `DriverPort` contract for Google Antigravity CLI (`agy`) using its Agent Client Protocol (`agy acp`) stdio JSON-RPC server and an authenticated loopback HTTP MCP bridge for SDK extension tools.

## Boundaries

- Depends only on `@hi-harness/harness-adapter` within the hi harness workspace.
- Configuration and plugin types are exported from `./contract`.
- Native capability declarations, model catalog discovery, streaming updates, mid-turn steering, permission requests, cancellation, and session resume map directly to `agy acp`.
- A Runtime-managed Gemini API key uses a private `--gemini-dir` with the Gemini provider. Discovery preserves native IDs and probes additional Gemini API chat IDs on its own temporary ACP session.
- The driver maps `ask` to `default` and `auto` to `accept-edits`. For `full`, it uses native Auto when available and grants one-time ACP approvals even when the peer only supports the default mode.
- Prompt attachments support `resource_link` blocks and `image` blocks when the peer advertises `promptCapabilities.image`.
