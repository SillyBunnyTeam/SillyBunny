---
description: Learn what a preset is, and how presets, templates, and the prompt fit together
---

A model *preset* tells your model how to write and gives it unique instructions. Please note that presets do not hold your character, your persona, or your chat. Once you know which part of SillyBunny supplies which part of the prompt, you'll be able to more easily identify where to change something.

## How It Works

SillyBunny builds each prompt from five parts: your preset, the character card, your persona, World Info, and the chat history. The preset generally supplies the instructions and the rules, and the other four supply the content.

Keep in mind that what a preset holds depends on your backend type:

| Backend type | What the preset holds |
|---|---|
| **Chat Completions** | Your sampling settings and the list of prompts, with their order |
| **Text Completions** | Your sampling settings only |

With **Text Completions**, the System Prompt, the Instruct Template, and the Context Template stand separately from the preset. You can save, upload, and modify each one on its own.

**Preset API/Sampler Linking** decides what else changes when you select a preset. A preset can bring its own model and its own sampling settings along, or leave yours alone. As a tip: leave yours alone if you switch presets often and want to keep one model active at a time.

## Where to Find It

| Tab | Contents |
|---|---|
| **Backend ▸ Presets** | The preset list, the reply length, and the context size |
| **Backend ▸ Sampling** | Temperature and the other sampling settings |
| **Backend ▸ Editor** | The text and the order of your preset's prompts |
| **Backend ▸ Formatting** | Settings not tied to a preset: token counts, stopping strings, and text cleanup |

If you can only take away two settings from **Backend ▸ Presets**, make them these. **Context Size (tokens)** sets how much your model reads, and **Max Response Length (tokens)** sets how much it writes. These are the most important settings you'll want to change.
