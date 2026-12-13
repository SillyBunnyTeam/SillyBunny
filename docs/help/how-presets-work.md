---
description: Learn what a preset holds, and how presets, templates, and the prompt fit together
---

A *preset* tells your model how to write. Please note that it doesn't hold your character, your persona, or your chat. Once you know which part of SillyBunny supplies which part of the prompt, you'll know where to look when a reply goes wrong.

## How It Works

SillyBunny builds each prompt from five parts: your preset, the character card, your persona, World Info, and the chat history. To explain: the preset supplies the instructions and the rules, and the other four supply the content.

Keep in mind that what a preset holds depends on your backend type:

| Backend type | What the preset holds |
|---|---|
| **Chat Completions** | Your sampling settings and the list of prompts, with their order |
| **Text Completions** | Your sampling settings only |

With **Text Completions**, the System Prompt, the Instruct Template, and the Context Template stand apart from the preset. You pick each one on its own.

**Preset API/Sampler Linking** decides what else changes when you select a preset. A preset can bring its own model and its own sampling settings along, or leave yours alone. As a tip: leave yours alone if you switch presets often and want to keep one model.

## Where to Find It

| Tab | Contents |
|---|---|
| **Backend ▸ Presets** | The preset list, the reply length, and the context size |
| **Backend ▸ Sampling** | Temperature and the other sampling settings |
| **Backend ▸ Editor** | The text and the order of your prompts |
| **Backend ▸ Formatting** | Token counts, stopping strings, and text cleanup |

If you only remember two settings from **Backend ▸ Presets**, make it these. **Context Size (tokens)** sets how much your model reads, and **Max Response Length (tokens)** sets how much it writes.
