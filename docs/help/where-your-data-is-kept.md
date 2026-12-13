---
description: Find the data folder, the folder of each user, the settings file, and your API keys
---

SillyBunny keeps all of your data in one folder, on the computer that runs the server. Your browser keeps nothing. To explain what this means for you: you can open SillyBunny from any device and find the same characters and chats. It also means that a copy of this one folder is a complete backup!

## How It Works

The *data folder* is `data`, inside the SillyBunny folder. Each user has a folder inside it. If you don't use accounts, your folder is `default-user`.

| In your folder | Contents |
|---|---|
| `characters` | Character cards |
| `chats`, `group chats` | Roleplay chats |
| `conversations` | Conversations |
| `worlds` | Lorebooks |
| `backgrounds`, `themes` | Backgrounds and themes |
| `extensions` | The extensions that you installed |
| `backups` | Automatic backups |
| `settings.json` | Your settings |
| `secrets.json` | Your API keys |

`config.yaml`, in the SillyBunny folder, holds the settings of the server. If you'd like to keep your data somewhere else, change the value `dataRoot` in it.

With Docker, the data folder is `docker/data`, and `config.yaml` sits in `docker/config`.

The Android app keeps its data in its own private storage on your device.

## Where to Find It

If you'd like to edit `config.yaml` inside the program, open **Customize ▸ Data & Security**, then select **config.yaml Editor**. Please note that only an admin can see it, and that most changes apply after a restart.
