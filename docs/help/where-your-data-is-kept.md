---
description: The data folder, the folder of each user, the settings file and where your API keys are
---

SillyBunny keeps all your data in one folder on the computer that runs the server. Your browser keeps no data.

## How It Works

The data folder is `data`, inside the SillyBunny folder. Each user has a folder inside it. If you do not use accounts, your folder is `default-user`.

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

`config.yaml`, in the SillyBunny folder, holds the settings of the server. The value `dataRoot` in it sets the data folder.

With Docker, the data folder is `docker/data`, and `config.yaml` is in `docker/config`.

## Where to Find It

To edit `config.yaml` in the program, open **Customize ▸ Data & Security**, then select **config.yaml Editor**. Only an admin sees it. Most changes apply after a restart.
