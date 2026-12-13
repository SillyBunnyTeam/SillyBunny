---
description: Change token counting, stopping strings, text cleanup, and reasoning traces
---

The **Formatting** tab controls how SillyBunny counts tokens, where a reply stops, and how SillyBunny cleans up the text before you see it. The default settings should suit most setups. If you notice replies run on too long, end in half a sentence, or show reasoning that you would rather hide, feel free to adjust the settings found here.

## Steps

1. Open **Backend ▸ Formatting**.
2. Change a setting. The table below shows what each group holds.

| Group | Contents |
|---|---|
| **Tokenizer & Padding** | How SillyBunny counts tokens. This group does not show with **Chat Completions**. |
| **Stopping Strings** | **Custom Stopping Strings** ends a reply as soon as your model writes any of the strings that you enter here. |
| **Reply Prefix** | **Start Reply With** puts your own text at the beginning of every new reply, which can steer how your model begins its text. |
| **Text Cleanup** | **Collapse Consecutive Newlines** removes empty lines. **Trim Incomplete Sentences** removes a half-finished sentence from the end of a reply. Note that it leaves a reply alone when that reply hits the reply limit. |
| **Reasoning** | How SillyBunny finds and shows your model's reasoning, and whether it first shows the reasoning opened or closed. |
| **Add to Prompts** | How much earlier reasoning SillyBunny sends back to your model. This can be useful if you want the past reasoning traces to affect future replies. |
| **Rendering** | What text shows as plain text instead of Markdown. |

For more detail, read the [SillyTavern Advanced Formatting page](https://docs.sillytavern.app/usage/core-concepts/advancedformatting/).

## Troubleshooting

- **Trim Incomplete Sentences** doesn't trim a reply that stops at the length limit - it only tidies up replies that end on their own. Raise your reply length instead.
- Note that token counts are only estimates when the tokenizer does not match your model. Leave a little room below your model's limit to be safe.
