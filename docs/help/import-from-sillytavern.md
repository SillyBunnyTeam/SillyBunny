---
description: Import your characters, chats, themes, and settings over from SillyTavern
---

SillyBunny is a fork of SillyTavern, and it reads and writes the same data. This means you can bring a whole SillyTavern setup with you, including your characters, chats, presets, lorebooks, themes, and settings. Don't worry about your SillyTavern install, as exporting and importing does not affect it. Feel free to keep using both!

## Before You Start

We suggest backing up your SillyBunny data first. Be mindful that a full import replaces any files that have the same name.

## Steps

If SillyTavern is on the same computer, import from its folder:

1. Open **Customize ▸ Data & Security**.
2. Under **Import & Restore**, type your SillyTavern folder's path in **Import From Folder Path**. You can give the install folder, its `data` folder, or one user's folder.
3. Select **Import Folder**.

In the Android app, select **Import Folder**, then choose your SillyTavern folder. If you use Termux, open the menu in Android's folder picker and select **Termux** first.

If SillyTavern is on a different computer, import from a backup:

1. In SillyTavern, download a backup of your data.
2. In SillyBunny, select **Import Backup ZIP**, then choose the file.

SillyBunny reloads the page once the import finishes.

If you'd like to bring your third-party extensions along too, select **Sync Extensions**. SillyBunny shows you a report of what it copied.

## Troubleshooting

- If you see **Multiple SillyTavern user folders were found.**, type one user folder's path instead.
- Please note that if you use multi-user accounts, only an admin account can import from a folder. Every account can import a backup ZIP.
- Keep in mind that SillyTavern has no modes outside Roleplay. Your imported chats will collectively show there.
