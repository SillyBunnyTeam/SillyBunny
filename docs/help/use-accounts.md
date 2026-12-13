---
description: Give each person on your server a separate login with separate data
---

With *accounts*, each person logs in and gets separate characters, chats, and settings. Turn accounts on when you share one SillyBunny server with family or friends. SillyBunny starts with accounts off, because most people run it for themselves.

## Before You Start

Back up your data first. We also recommend reading the [SillyTavern Multi-User page](https://docs.sillytavern.app/administration/multi-user/). A password only gives basic privacy. The server stores every chat as plain text, so whoever runs the server can read it.

## Steps

1. Open **Customize ▸ Data & Security**, then select **config.yaml Editor**.
2. Change `enableUserAccounts: false` to `enableUserAccounts: true`.
3. Select **Save & Restart**.
4. Once the page loads again, open **Customize ▸ Data & Security**, then select **Admin Panel**.
5. Select **New User**. Type a name, a handle, and a password, then select **Create**.

To set your own password, select **Account**, then select **Change Password**. We recommend doing this first.

An admin can create accounts, turn them off, and reset their passwords in **Admin Panel**. A normal user cannot update SillyBunny, edit `config.yaml`, or install an extension for everyone.

## Troubleshooting

- If you forget a password, select **Forgot password?** on the login page. The server writes a recovery code in its console.
- Only an admin can see **Admin Panel** and **config.yaml Editor**. The first account, `default-user`, is an admin.
