---
description: Find the data folder, the folder of each user, the settings file, and your API keys
---

SillyBunny keeps all of your data in one folder, on the computer that runs the server. Your browser keeps nothing. This means that you can open SillyBunny from any device and find the same characters and chats. It also means that a copy of this one folder is a complete backup.

## How It Works

The *data folder* is `data`, inside the SillyBunny folder. Each user has a folder inside it. If you do not use accounts, your folder is `default-user`.

| In your folder | What it holds |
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

`config.yaml`, in the SillyBunny folder, holds the settings of the server. The value `dataRoot` in it sets the data folder, in case you want to keep your data somewhere else.

With Docker, the data folder is `docker/data`, and `config.yaml` sits in `docker/config`.

The Android app keeps its data in its own private storage on your device.

## Where to Find It

To edit `config.yaml` inside the program, open **Customize ▸ Data & Security**, then select **config.yaml Editor**. Only an admin can see it. Most changes apply after a restart.
