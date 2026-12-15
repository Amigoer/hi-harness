# Runtime support

Compare the drivers selected in the hi harness build.

## Desktop choices

Codex can reuse a working local setup. The Pi driver connects to a compatible Pi CLI and needs an accessible model. OpenClaw requires a Gateway connection. For OpenCode, select **Set as runtime** to connect the default CLI on the Runtime host. A private single-owner desktop also reuses that user’s OpenCode sign-in and settings.

## Available actions

Driver selection makes a runtime available for configuration. Its live capabilities determine whether a particular session supports an action. Inspect them before relying on that action in an integration.

## Bundled drivers

| Driver      | What you provide                                                               | Reference module                      |
| ----------- | ------------------------------------------------------------------------------ | ------------------------------------- |
| Codex       | A working Codex setup and authentication for the intended account.             | `packages/harness-driver-codex`       |
| Pi          | A compatible Pi CLI on the service host and a reachable model.                 | `packages/harness-driver-pi`          |
| OpenClaw    | A reachable Gateway and the agent/profile binding required by the integration. | `packages/harness-driver-openclaw`    |
| OpenCode    | A compatible OpenCode CLI on the Runtime host or a configured endpoint.        | `packages/harness-driver-opencode`    |
| Antigravity | An installed Antigravity CLI (`agy`) and an authenticated local session.       | `packages/harness-driver-antigravity` |
| Claude Code | An installed Claude Code CLI (`claude`) and an authenticated local session.    | `packages/harness-driver-claude-code` |
| Gemini CLI  | An installed Gemini CLI (`gemini`) and an authenticated local session.         | `packages/harness-driver-gemini`      |

The build selection is in `distributions/public/harness.build.json`. Check the active driver’s capability response for the session and runtime version you actually use.

## Gemini CLI credentials

When you save a Gemini API key, the Runtime checks it against the Gemini model catalog before replacing the previous key. A failed check keeps the previous key. This check does not send a chat message. To verify a model response, send a message in a Gemini conversation.

With a saved key, the Runtime uses a separate Gemini CLI home for settings and session history. Clearing the saved key restores the normal CLI environment. A native Google sign-in can work without a saved key. Settings shows an unverified sign-in when it cannot confirm that login.
