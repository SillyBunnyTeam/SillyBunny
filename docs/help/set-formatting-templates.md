---
description: Select the Instruct Template, Context Template, and System Prompt for a Text Completions model
---

A Text Completions model expects its prompt in a specific format, with special markers around each turn. The *Instruct Template* adds those markers. The *Context Template* arranges your character, your persona, and your World Info inside the prompt. Get these right, and a local model behaves. Get them wrong, and even a good model writes nonsense. **Chat Completions** does not use these templates at all, because the service formats the prompt for you.

## Before You Start

Find out which format your model uses. The page of the model usually names it, for example ChatML, Llama 3, or Mistral.

## Steps

1. Open **Backend ▸ Presets**.
2. Under **Instruct Template**, turn on **Enable Instruct Mode**.
3. Select the template that matches your model.
4. Under **Context Template**, select the template with the same name.
5. Under **System Prompt**, select a system prompt of your choice. This holds the main instructions for your model.

For more detail about templates, read the [SillyTavern Instruct Mode page](https://docs.sillytavern.app/usage/core-concepts/instructmode/).

## Troubleshooting

- If your model writes your lines, repeats role names, or ignores instructions, the template does not match. Try a different one.
- If you cannot see these groups, your **Backend Type** is not **Text Completions**.
