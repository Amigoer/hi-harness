# Build your first plugin

Start with the bundled debug tools extension. Its status endpoint lets you check the full path from registration to a running plugin without a model call or an external account.

## Three contracts to understand

| Contract     | What the plugin supplies                                                                            | What the host controls                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Manifest     | Stable `id`, `kind`, `version`, `contractVersion`, implementation level and requested capabilities. | Which plugin definitions are present in the distribution.                                                  |
| Registration | The definition and its factory, `create(context)`.                                                  | Grants, initial enablement and any writable storage collections. Declaring a capability does not grant it. |
| Runtime      | Registered handlers or tools. A plugin with background work supplies a lifecycle with `stop()`.     | The scoped context, cancellation and the lifetime of the instance.                                         |

## Verify the example

Run the local development service. In plugin settings, enable **Debug tools** for the assistant you are testing. From an authenticated client, read `GET /v1/plugins/debug-tools/http/status`. The SDK equivalent is `pluginRequest('debug-tools', 'GET', '/status')`.

An example response immediately after startup, using the default prompt prefix:

```json
{ "fixture": true, "promptPrefix": "[DEBUG PLUGIN]", "reads": 0, "writes": 0 }
```

The counters belong to this plugin instance. A changed counter is fine. For a first edit, add an example field to the response body, rebuild, reopen the service and read the same endpoint. Finding the field verifies that the host loaded your change.

## Add a forward-facing pose to a Pet

Set the optional `pet.lookForward` to a zero-based index in the main atlas or to the path of a standalone PNG or GIF such as `assets/forward.gif`. Include a standalone image in the package with the same canvas size as the Pet. The desktop displays this pose while the pointer is over the center. When the field is omitted in either schema version, the desktop plays the current action.

## Add a message source

A channel plugin has a different boundary. It converts an upstream item into an `Event`, then uses the supplied channel context to publish it and save a checkpoint. Use a stable `request_id` for the same source item. An event receipt contains `eventId` and a status of `persisted` or `duplicate`. Advance the source checkpoint after durable acknowledgement. Preserve the source position if the result is unknown.

The Composio channel installs its CLI on first connection. It supports Windows x64, macOS arm64 and x64, and Linux arm64 and x64.

The public distribution connects Gmail through Composio. For example, a search for Gmail in `GET /v1/channel-applications?search=gmail` returns the Gmail toolkit with `pluginId` set to `composio` and `applicationId` set to `gmail`.

The installed Windows desktop app offers **Windows notifications** during setup when paired with a local Runtime. The native picker merges apps from `shell:AppsFolder`, saved selections and, when access is granted, sources visible in Notification Center. It matches apps by AppUserModelID (AUMID), so users can choose a registered app before its first notification. Saving a nonempty selection requests access if needed. The catalog stays on the device. Only new notification previews from selected apps can reach the channel.

| Reference module                            | What to inspect                                                 |
| ------------------------------------------- | --------------------------------------------------------------- |
| `packages/contracts/src/plugin.ts`          | Manifest kinds and capability names.                            |
| `packages/plugin-sdk/src/api.ts`            | Factory, lifecycle, channel context and registration contracts. |
| `plugins/extensions/devtools/src/index.ts`  | A small HTTP extension and its returned status body.            |
| `plugins/channels/feishu/`                  | Chat, document and mail tools with separate collectors.         |
| `distributions/public/plugin-packages.json` | Plugin selection and host grants in the hi harness build.       |

## Receive events from a script

In **Settings → Connections → Add connection**, select **Webhook**. Name the channel, optionally choose an image, then select **Create** and **Copy URL**. Create a separate channel for each source. Editing its name or icon keeps the same URL. Anyone with the URL can send events to that channel. Keep it private and use a reachable HTTPS Gateway for remote senders.

Set `WEBHOOK_URL` to the copied address and send any JSON value. In **Activity**, each event shows its channel name and icon. If the payload has a `title` and `text`, they appear first. Otherwise you can read the JSON preview. Open the event details to view and copy the full JSON.

```sh
curl --json '{"event_id":"build-184","project":"Atlas","status":"failed"}' "$WEBHOOK_URL"
```

Each POST creates one event with the original JSON as its body. An optional nonempty string `event_id` deduplicates retries within that connection. The response contains one receipt with `eventId` and `persisted` or `duplicate`. The assistant processes the event asynchronously under its current event routing settings. Disconnect to stop receiving events. Copy the URL again if the Gateway address or port changes.

## Connect the browser extension

The desktop app includes the optional hi harness for Chrome connection. On first use, choose **Settings → Connections → Browser Side Chat → Connect** on the Mac, then select that instance in the extension. This gives the selected agent one tool, `get_browser_state`. Use `read` for the active tab, `read_viewport` for the visible text, and `read` with `includeContent: true` for a saved full-page snapshot. Chrome starts a Native Messaging helper to reach the selected instance. The sidebar sends messages and reads history through the Client SDK and Gateway. Sending asks for the saved message receipt, and history refreshes through the usual conversation updates. The plugin handles browser grants and page capture. Main handles task feedback. A previously paired instance restores access in the background. Native runtimes read the tool schema from the installed catalog. Starting or stopping the desktop service and opening Main Chat do not wait for the browser connection.

Browsing recap reports from a paired extension use the standard Channel ingestion path. The source connects when the extension submits a recap. Users manage the browser grant through Browser Side Chat in Connections.
