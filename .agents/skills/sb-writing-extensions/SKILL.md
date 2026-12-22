---
name: sb-writing-extensions
description: Write or change a UI extension for SillyBunny - a bundled extension in public/scripts/extensions/, a third-party extension, or an in-chat agent template. Use for manifest.json, lifecycle hooks, getContext(), extension settings and stored data, events, prompt interceptors and injection, templates, function tools, generating text from an extension, and extension compatibility with SillyTavern. Not for server plugins.
---

# Writing Extensions

SillyBunny runs SillyTavern's extensions and ships its own. Read the documents below in this order. They are the rules; this skill holds none of its own.

## Read

1. [.agents/sillytavern-skills/st-writing-extensions/SKILL.md](../../sillytavern-skills/st-writing-extensions/SKILL.md): the shape of an extension, hooks, the context, storage, prompt changes and text generation in SillyTavern. Its links to SillyTavern's `AGENTS.md` files and to `st-ui-text` name files that SillyBunny does not ship; read [AGENTS.md](../../../AGENTS.md) and `sb-ui-text` instead.
2. [SillyTavern's Writing UI Extensions page](https://docs.sillytavern.app/for-contributors/writing-extensions/) for the full extension API.
3. [docs/PRODUCT.md § Program Structure](../../../docs/PRODUCT.md#program-structure): bundled extensions, third-party extensions and in-chat agents.
4. [AGENTS.md § Hard rules](../../../AGENTS.md#hard-rules) and [docs/CONTRIBUTING.md § Code Rules](../../../docs/CONTRIBUTING.md#code-rules): SillyTavern's extensions keep working, SillyBunny code in its own files, the `SillyBunny:` marker.
5. [docs/SECURITY.md § Trusted Input](../../../docs/SECURITY.md#trusted-input) and [§ Agent Guidance](../../../docs/SECURITY.md#agent-guidance).
6. For an interface that SillyBunny builds: [docs/DESIGN.md § 8. Components](../../../docs/DESIGN.md#8-components), [docs/DIALOGS.md](../../../docs/DIALOGS.md), and `sb-ui-text`.
7. [docs/LESSONS.md](../../../docs/LESSONS.md#find-the-lessons-for-your-change), then [Adapters for upstream controls and extensions](../../../docs/lessons/upstream-adapters-and-extensions.md) and [Start-up requests and lazy loading](../../../docs/lessons/startup-and-lazy-loading.md).
8. The ledger entries where SillyBunny differs, in [docs/UPSTREAM-TOUCH-LEDGER.md](../../../docs/UPSTREAM-TOUCH-LEDGER.md):
   - [extension boot lifecycle](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsextensionsjs---extension-boot-lifecycle);
   - [extension module URLs](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsextensionsjs---extension-module-urls);
   - [script retry, discovery guard and save resilience](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsextensionsjs---script-retry-discovery-guard-reinstallxss-hardening-and-save-resilience);
   - [Bundled Extras](../../../docs/UPSTREAM-TOUCH-LEDGER.md#srcserver-startupjs-srcendpointsthemesjs-publicscriptsextensionsjs-and-publicscriptspower-userjs---bundled-extras) and [bundled global extensions without `.git`](../../../docs/UPSTREAM-TOUCH-LEDGER.md#srcendpointsextensionsjs---bundled-global-extensions-without-git);
   - [group speaker control and extension turn routing](../../../docs/UPSTREAM-TOUCH-LEDGER.md#publicscriptsgroup-chatsjs-publicscriptjs-publicscriptsst-contextjs-and-publicscriptseventsjs---group-speaker-control-and-extension-turn-routing), which adds to `getContext()`;
   - [In-Chat Agents expressions and connection profiles](../../../docs/UPSTREAM-TOUCH-LEDGER.md#in-chat-agents-expressions-and-connection-profiles).
9. For an in-chat agent template: [AGENTS.md § Commands](../../../AGENTS.md#commands) and [§ Repo map](../../../AGENTS.md#repo-map).

## Steps

1. Find the extension API in `st-writing-extensions` (Read 1 and 2), and the SillyBunny difference in Read 8.
2. For a bundled extension, build its interface by Read 6. For a change to an upstream-origin file, add the marker and the ledger entry (Read 4).
3. Check the change against the lessons (Read 7) and Read 5.
4. Test it as `st-writing-extensions` § Check and `sb-testing` say.
5. For a changed in-chat agent template, run `npm run agents:bump-template-versions`.
6. Run the checks in [AGENTS.md § Before you finish](../../../AGENTS.md#before-you-finish).
