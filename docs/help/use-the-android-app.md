---
description: Install SillyBunny on an Android phone or tablet, update it, and keep your data safe
---

The *Android app* runs the full SillyBunny server on your phone or tablet. You do not need a computer at all, and you get the same features as everywhere else. The app sets everything up for you the first time that you open it.

## Before You Start

You need Android 10 or later, a 64-bit ARM device, and about 1.34 GB of free storage. Most phones from recent years qualify. Stay connected to the internet during the setup, because the app downloads SillyBunny itself.

## Steps

1. Download the app from the [SillyBunny releases page](https://github.com/SillyBunnyTeam/SillyBunny/releases/latest).
2. Open the file that you downloaded. If Android asks, allow your browser to install apps.
3. Open **SillyBunny**. The first screen shows **Set up SillyBunny**.
4. Give the permissions that the app asks for:
    - **Notifications** shows you the progress of the setup and the state of the server.
    - **Background use** stops Android from pausing the server when you switch apps.
    - **Local network** lets you connect to a model server on your Wi-Fi. You can skip it otherwise.
5. Wait for the setup to finish. SillyBunny then opens inside the app.

To update the app, select the gear in the title bar. Then open **Updates** and select **Check for app updates**. SillyBunny updates itself whenever the server starts, because **Auto-update SillyBunny** starts turned on.

> **Note:** Android does not back up the data of the app, and it does not copy the data to a new phone. If you uninstall the app, Android deletes your data. Use **Download Backup** in **Customize ▸ Data & Security** first!

## Troubleshooting

- If you see **Not enough free storage**, free up the amount that the message shows, then try again.
- If the server does not start, select **Use Node.js** on the error screen.
- If you see **App update required**, update the app first. SillyBunny waits with its own update until you do.
- If an update breaks SillyBunny, select the gear, then open **Maintenance** and select **Repair installation…**. The repair downloads a fresh copy and keeps your data.
