---
description: Connect to a model on your own computer using programs like KoboldCpp, llama.cpp, or Ollama
---

You can run a model on your own computer and connect SillyBunny to it. A *local model* doesn't charge you for each request, and your chats never leave your machine. They also inherently provide maximum privacy, as nothing leaves your machine. In exchange, your memory and your graphics card set hard limits on how large and how fast the model can be. Keep in mind that a local model can still refuse a request or make mistakes, just like an online one.

## Before You Start

Install a model server, then start it with a model of your choice. Please note that SillyBunny doesn't install the server for you, and you're on your own with its setup. Take note of the URL that the server shows when it starts.

## Steps

1. Open **Backend ▸ Connections**.
2. Set **Backend Type** to **Text Completions**.
3. Select **Source**, then pick your server. For example: **KoboldCpp**, **llama.cpp**, or **Ollama**.
4. Type your server's URL. The box shows an example for each Source, such as `http://127.0.0.1:5001` for KoboldCpp.
5. Select **Connect**.
6. Open **Backend ▸ Presets**, then set **Context (tokens)** to the context size that you gave your server. Be mindful that the two values need to match, or your server will cut off part of your prompt.

> **Note:** A server that speaks the OpenAI format should also work with **Chat Completions**. Select the Source **Custom (OpenAI-compatible)**, then type the backend's URL, with /v1 at the end of it. This is recommended if you want minimal setup hassle on your end.

Many local models expect their prompt in a specific format. If using **Text Completions**, once you connect, pick the Instruct Template and the Context Template that match your model. Your model's page should tell you which ones to use.

## Troubleshooting

- Check that your server is running, and that the URL and the port are both correct.
- If SillyBunny runs in Docker, type `host.docker.internal` in the URL instead of `127.0.0.1`. Inside Docker containers, `127.0.0.1` points at the container, not at your computer.
- If you run a model from a different machine, be mindful of its URL, as it will differ depending on your machine's IP address and/or hostname.
- If your model writes your lines for you or repeats role names, your templates likely don't match your model. Try a different Instruct Template.
