<h1 align="center"><img src="website/assets/brand.png" width="72" alt=""><br>hi harness</h1>

<p align="center"><strong>A desktop assistant that follows up on the goals you give it.</strong></p>

<p align="center">
  <a href="https://hi-harness.com/">Website</a> ·
  <a href="docs/guides/first-goal.md">Try your first goal</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="docs/zh/guides/first-goal.md">First goal in Chinese</a>
</p>

## See a goal through

Suppose you are shipping on Friday. In the main chat, give your assistant a goal and one concrete task:

> Help me track Friday’s release. Add a task to verify the installer checksum.

Open the goal’s conversation and ask it to publish a progress update. When you return, **Tasks → Updates** shows the outstanding check and links back to the goal.

[![Example progress update for Friday release. The installer checksum still needs verification and the task is open.](docs/assets/first-goal/published-update.png)](docs/guides/first-goal.md)

To have the assistant check again on Friday afternoon, give it a time and timezone in the same conversation. Keep the local service running for the scheduled check. You can try the whole example before connecting an inbox. [Follow the illustrated walkthrough](docs/guides/first-goal.md) · [Schedule a check-in](docs/guides/schedules.md)

## Quick start

On a Mac with the Xcode Command Line Tools, Node.js 22.19 or later, and pnpm 10.32.1, run these commands from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

This starts the local service and opens the desktop app. If you already have a release DMG and its matching checksum, follow [Install on macOS](docs/guides/install.md). The installer targets Apple silicon and macOS 14 or later.

1. Complete account and assistant setup in the desktop app.
2. [Choose a runtime and model](docs/guides/runtime-model.md). Use an existing Codex setup, choose the bundled Pi runtime with a model you can access, or connect OpenClaw or OpenCode.
3. Send “Reply with the word ready.” Once you get a reply, try the Friday release example above.

## Using hi harness

| If you want to…                        | Start here                                                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| See what changed while you were away   | [Goals and tasks](docs/guides/goals.md) · [Scheduled check-ins](docs/guides/schedules.md)                                  |
| Follow changes to a Feishu document    | [Connect a message source](docs/guides/sources.md)                                                                         |
| Review an action or a saved preference | [Approvals and permissions](docs/guides/approvals.md) · [Memory and history](docs/guides/memory.md)                        |
| Find out why nothing happened          | [My assistant does not reply](docs/troubleshooting/no-reply.md) · [A goal did not react](docs/troubleshooting/no-event.md) |

## Building with hi harness

| If you are building…        | Start here                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| A client for goals or tasks | [Follow a request](docs/developers/request.md) traces a goal from an API call to its saved progress.                       |
| A plugin or message source  | [Build your first plugin](docs/developers/plugin.md) explains manifests, host permissions and a bundled example.           |
| A runtime integration       | [Use the Harness Adapter](docs/developers/adapter.md) covers driver selection, session ownership and runtime capabilities. |

[SDK and protocol reference](docs/reference/sdk.md) · [Runtime support](docs/reference/runtimes.md) · [Run from source](docs/developers/source-dev.md)

<details>
<summary>Build the macOS package</summary>

On an Apple silicon Mac with Xcode Command Line Tools, Swift 6.2 or later on your path, and the official standalone Node.js 22.x distribution (22.22.3 or later), run:

```sh
pnpm package:mac:unsigned
```

The DMG and checksum are written to `.runtime/macos-dist/unsigned/`. For distribution, configure a Developer ID signing identity, use `pnpm package:mac:signed`, and notarize the result. The public build uses manual updates by default. To reproduce the install, full checks, DMG build and checksum verification on Apple silicon, run `bash scripts/build/verify-macos.sh`. [Release configuration](distributions/public/config/desktop-release.json) · [Distribution build notes (Chinese)](distributions/public/BUILD.md)

</details>

## Contributing

Branch from the current maintenance branch. Run `pnpm check` and the tests covering your change, then describe what changed and how someone else can verify it. For the full workspace build and test suite, run `pnpm check:full`. Native coverage depends on the host platform. [Contribution guide](docs/developers/contribute.md)
