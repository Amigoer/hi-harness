# Choose a runtime and model

A runtime executes the agent and its tools. A model supplies its responses. Both need to be available before a chat can complete.

## Pick a starting point

| Your setup                             | First action                                                                       | Check                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| You already use Codex on this Mac      | Select Codex in the runtime settings and check the local installation and sign-in. | A model is available to the conversation.        |
| You want to use Pi                     | Select an available Pi CLI on the service host and add a reachable model.          | The configured model appears as a choice.        |
| You have an OpenClaw or OpenCode setup | Configure its runtime connection before choosing it for a conversation.            | The target runtime reports that it is available. |

## Add a custom model

1. Open **Custom models**, choose **Add model**, and select a provider. The built-in presets are grouped under **Global providers**, **China providers**, **Coding & Token plans**, and **Routers & gateways**. Codex lists 17 presets that support the Responses API, and Pi lists all 29. To connect another OpenAI-compatible endpoint, choose **Custom compatible service** and enter its base URL and protocol if prompted.
2. For providers with multiple sites, choose the one that issued your key. For Alibaba Cloud Model Studio, select Beijing, Singapore, or Virginia. Leave **Workspace ID** blank to use the shared endpoint, or enter it to use your workspace endpoint. For MiniMax Coding or Token Plan, choose **MiniMax** and enter your plan key.
3. Enter your **API key**, choose **Verify key and get models**, select a model, and choose **Save model**.

OpenRouter, Alibaba Cloud Coding Plan, NVIDIA NIM, Hugging Face, and Ollama Cloud have public model catalogs. An invalid key can still load the list and will return an error when you send a message. You can use Claude through OpenRouter or through **Custom compatible service** with a compatible endpoint that offers Claude.

Providers such as Zhipu GLM use a separate endpoint for Codex that falls outside this dialog’s preset setup. In Pi, select the Zhipu GLM preset directly.

The saved example below shows the model ID and protocol for a custom compatible service.

![Custom models shows Release assistant, its model ID, Chat Completions protocol and a sample provider address.](../assets/model/example.png)

_Check the model ID and protocol on the saved row. A saved row alone does not test connectivity._

## Verify the selection

If Models reports an unavailable assistant, check the connection or choose another assistant there. Closing Settings dismisses the warning from the chat view.

Select the model for the conversation. In the main chat, send “Reply with the word ready.” After a reply, continue to [Track your first goal](first-goal.md). If it stalls, check [My assistant does not reply](../troubleshooting/no-reply.md) before changing connector permissions.

## Check background usage

Open **Model usage → Background quota** in Settings to see the current cycle's usage, quota, and next reset. Use the refresh button to check immediately, or expand the usage breakdown for the remaining tokens and source totals. Save changes to the daily quota or reset time with **Save budget**. Changes to **Background savings prompts** take effect immediately. The quota applies to automatic background work across assistants on the same local account.
