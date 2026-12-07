#!/usr/bin/env node

/**
 * Takes the README screenshots of SillyBunny from a server that runs already, in the Libadwaita Light and Dark themes at
 * desktop and phone size. Every word of a chat comes from a bundled character card (its greeting and the example
 * responses in its description), read from the card file when the script runs.
 *
 * Usage: node tests/capture-screenshots.js --out <dir> --base-url <url> [--view <name>] [--tone <light|dark>] [--viewport <desktop|mobile>]
 *
 * Start the server on a throwaway data root first (`getServerCommand` in `tests/e2e-servers.js` has the command): the script
 * writes the chats and the in-chat agents that it shows into that server through its routes, and the pages that it opens save
 * their settings (the theme) there. A page cannot save a chat of its own, so a run changes the chats of the server only through
 * the seeding, and a second run leaves them as they were.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';
import { read as readCardImage } from '../src/character-card-parser.js';
import { COLOUR_THRESHOLD } from './helpers/capture-plan.js';
import { holdArtStill, prepareForCapture, stableScreenshot, startClockAtFixedTime } from './helpers/capture-page.js';
import { resetConversations, seedConversation } from './helpers/conversation-seed.js';
import { applyHomeTestSettings } from './helpers/getting-started-state.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { waitForChatQuiet } from './helpers/surfaces/chat-steps.js';
import { characterSearch, openCharacterListView, openPromptList, openSearch } from './helpers/surfaces/list-steps.js';
import { closeOverlays, dismissDialogs, showConversationPage } from './helpers/surfaces/menu-steps.js';
import { openSettingsTab, settle } from './helpers/surfaces/steps.js';
import { PHONE, DESKTOP } from './helpers/matrix.js';
import { THEMES } from './helpers/surface-matrix.js';

const MAINTAINER_PORT = '4444';
let serverOrigin = '';
const refusedRequests = new Set();
const STUB_MODEL = 'stub-model';
const STUB_ENDPOINT = 'http://127.0.0.1:9/v1';
/** The account storage keys `WelcomePage_LastMode` and `WelcomePage_PanelMode`, which `welcome-screen.js` and `sillybunny-chat-mode-memory.js` keep to themselves. */
const ACCOUNT_KEYS_OF_LAST_VISIT = ['WelcomePage_LastMode', 'WelcomePage_PanelMode'];
const BUNDLED_CONTENT = fileURLToPath(new URL('../default/content/', import.meta.url));
const REISEN = 'default_AssistantReisen.png';
const TEWI = 'default_AssistantTewi.png';
/** Where the chats start: before the fixed clock of the capture, so that no date reads as future. */
const SEEDED_AT = Date.UTC(2026, 0, 31, 12, 0, 0);
const MINUTE = 60_000;
const ROLEPLAY_CHAT_FILE = 'Assistant Reisen - 2026-01-31@12h00m00s000ms';

const VIEWPORTS = {
    desktop: { size: DESKTOP, deviceScaleFactor: 2, touch: false },
    mobile: { size: PHONE, deviceScaleFactor: 3, touch: true },
};

const TONES = Object.fromEntries(THEMES.map(theme => [theme.tone, theme.name]));

/**
 * What a bundled card says: its name, its greeting and its example responses, as a map from the line of the user to the
 * answer of the character. The block is a run of pairs, `{{user}}: line` and then `{{char}}: answer` (or `<name>: answer`),
 * with a blank line between pairs; an answer may hold blank lines of its own.
 * @param {string} file The card image in `default/content/`.
 */
function readCard(file) {
    const { data } = JSON.parse(readCardImage(fs.readFileSync(path.join(BUNDLED_CONTENT, file))));
    const block = data.description.replaceAll('\r\n', '\n').match(/<Example_Responses>([\s\S]*?)<\/Example_Responses>/)?.[1] ?? '';
    const answers = new Map();
    for (const pair of block.trim().split(/\n\n(?=\{\{user\}\}: )/)) {
        const [asked, ...rest] = pair.split('\n');
        answers.set(asked.replace('{{user}}: ', '').trim(), rest.join('\n').replace(/^(?:\{\{char\}\}|[^:\n]+): /, '').trim());
    }
    return { avatar: file, name: data.name, greeting: data.first_mes.replaceAll('\r\n', '\n'), answers };
}

/** The lines of an exchange: what the user asks, which is the line the card shows, and what the character answers. */
function exchange(card, question) {
    const answer = card.answers.get(question);
    if (!answer) {
        throw new Error(`${card.name} has no example response to "${question}".`);
    }
    return [{ speaker: 'user', text: question }, { speaker: 'character', text: answer }];
}

/** The chats that the views show: the lines of the cards, with the user lines taken from the example responses that answer them. */
function readChatScripts() {
    const reisen = readCard(REISEN);
    const tewi = readCard(TEWI);
    return {
        reisen,
        tewi,
        roleplay: [
            { speaker: 'character', text: reisen.greeting },
            ...exchange(reisen, 'What\'s a preset?'),
            ...exchange(reisen, 'Thanks, Reisen, you\'re really helpful!'),
        ],
        conversation: [
            ...exchange(tewi, 'Can you help me?'),
            ...exchange(tewi, 'Any advice before I start?'),
            ...exchange(tewi, 'Where\'s Reisen?'),
        ],
        secondConversation: exchange(reisen, 'Where\'s Tewi?'),
    };
}

const fill = (text, user, character) => text.replaceAll('{{user}}', user).replaceAll('{{char}}', character);

/** Sends a request to the server with the CSRF token of the page's session, outside the page, so that the page's own routes do not answer it. */
async function sendToServer(page, route, data) {
    const { token } = await (await page.request.get('/csrf-token')).json();
    const response = await page.request.post(route, { data, headers: { 'X-CSRF-Token': token } });
    if (!response.ok()) {
        throw new Error(`${route} answered ${response.status()}: ${(await response.text()).slice(0, 200)}`);
    }
}

/**
 * Writes the Roleplay chat of Assistant Reisen to the server (`/api/chats/save`) and makes it the chat that the card opens
 * (`/api/characters/last-chat`), so that selecting the character shows it as a saved chat.
 */
async function saveRoleplayChat(page, { reisen, roleplay }, user) {
    const header = { user_name: user, character_name: reisen.name, create_date: '2026-01-31@12h00m00s000ms', chat_metadata: {} };
    const messages = roleplay.map(({ speaker, text }, index) => ({
        name: speaker === 'user' ? user : reisen.name,
        is_user: speaker === 'user',
        is_system: false,
        send_date: new Date(SEEDED_AT + index * MINUTE).toISOString(),
        mes: fill(text, user, reisen.name),
        extra: {},
    }));
    await sendToServer(page, '/api/chats/save', { ch_name: reisen.name, avatar_url: reisen.avatar, file_name: ROLEPLAY_CHAT_FILE, chat: [header, ...messages], force: true });
    await sendToServer(page, '/api/characters/last-chat', { avatar: reisen.avatar, chat: ROLEPLAY_CHAT_FILE });
}

/** The heart on the fourth message of the open thread: the one reaction of the user (see `reaction-model.js`). */
const HEART = { emoji: '\u2764\uFE0F', by: 'user', at: SEEDED_AT };

/**
 * Seeds the Conversation threads through the routes of conversation storage (`seedConversation` of the helper): the open
 * thread with Assistant Tewi, and a second one with Assistant Reisen that is older, so that it is below the first in the list.
 */
async function saveConversationThreads(page, { tewi, reisen, conversation, secondConversation }, user) {
    const toMessages = (card, lines, start) => lines.map(({ speaker, text }, index) => ({
        role: speaker === 'user' ? 'user' : 'character',
        name: speaker === 'user' ? user : card.name,
        mes: fill(text, user, card.name),
        created_at: start + index * MINUTE,
    }));
    await resetConversations(page);
    await seedConversation(page, { avatar: reisen.avatar, chats: [{ messages: toMessages(reisen, secondConversation, SEEDED_AT - 60 * MINUTE) }] });
    const messages = toMessages(tewi, conversation, SEEDED_AT);
    messages[3].extra = { conversation_reactions: [HEART] };
    await seedConversation(page, { avatar: tewi.avatar, chats: [{ messages }] });
}

/** How many agents the Agents page shows, each made from a bundled template with the page's own template picker and Save button. */
const AGENT_COUNT = 5;
const AGENTS_ON = 3;
const AGENT_ROWS = '.ica-agents-editor [data-saved="true"]';
const openAgentsPage = page => openSettingsTab(page, { shell: 'left', tab: 'agents' });

/** The list draws its rows again after a switch, so a click that comes during that is lost and is made again. */
async function switchAgentOn(page, row) {
    const isOn = () => page.locator(AGENT_ROWS).nth(row).getByRole('switch').isChecked();
    for (let attempt = 0; attempt < 5 && !await isOn(); attempt++) {
        await page.locator(AGENT_ROWS).nth(row).getByRole('switch').click({ timeout: 2000 }).catch(() => {});
        await page.waitForFunction(({ selector, index }) => document.querySelectorAll(selector)[index]?.querySelector('input[role="switch"]')?.checked === true, { selector: AGENT_ROWS, index: row }, { timeout: 1500 }).catch(() => {});
    }
    if (!await isOn()) {
        throw new Error(`The switch of agent row ${row} did not turn on.`);
    }
}

/** Makes agents from the first templates of the picker through the editor of the app, which saves them on the server, and switches the first ones on with their own switches. A page that has the agents already makes no more. */
async function saveAgentsFromTemplates(page) {
    await openAgentsPage(page);
    await page.locator('.ica-agents-editor .sb-list-header, .ica-agents-editor .sb-status-page').first().waitFor({ state: 'visible' });
    for (let made = await page.locator(AGENT_ROWS).count(); made < AGENT_COUNT; made++) {
        await page.locator('.ica-agents-editor').getByRole('button', { name: 'Add Agent' }).click();
        await page.getByRole('menuitem', { name: 'New Agent From Template…' }).click();
        await page.locator('.sb-picker__option:not(:has-text("Added"))').first().click();
        await page.locator('.ica-agents-editor').getByRole('button', { name: 'Save', exact: true }).click();
        await page.locator(AGENT_ROWS).nth(made).waitFor({ state: 'visible' });
    }
    for (let row = 0; row < AGENTS_ON; row++) {
        await switchAgentOn(page, row);
    }
}

/** Opens a bundled character in the Roleplay chat the way a click on its card does. */
async function openRoleplayChat(page, avatar, messageCount) {
    await page.evaluate(async (wanted) => {
        const context = window.SillyTavern.getContext();
        const index = context.characters.findIndex(character => character.avatar === wanted);
        if (index < 0) {
            throw new Error(`The bundled character ${wanted} is not on the server.`);
        }
        await context.selectCharacterById(index, { switchMenu: false });
    }, avatar);
    await page.waitForFunction(count => document.querySelectorAll('#chat > .mes').length === count, messageCount);
    await dismissDialogs(page);
    await waitForChatQuiet(page);
    // The greeting's picture changes the height of the chat when it loads, after the app has scrolled to the end.
    await page.evaluate(async () => {
        await Promise.all([...document.querySelectorAll('#chat img')].map(image => image.decode().catch(() => {})));
        const chat = document.getElementById('chat');
        chat.scrollTop = chat.scrollHeight;
    });
}

async function openConversationThread(page, avatar) {
    await page.evaluate(async (wanted) => {
        const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
        await openConversationWorkspaceForAvatar(wanted, { showToast: false, enable: true });
    }, avatar);
    await page.locator('#sheld[data-sb-conversation-mode="on"] #sb_conversation_timeline .sb-conversation-message').first().waitFor({ state: 'visible' });
    await dismissDialogs(page);
    await showConversationPage(page, 'chat');
}

/** Opens a bundled character in the character editor through the shell's character selection. */
async function openCharacterEditor(page, avatar) {
    await page.evaluate(async (wanted) => {
        await window.SillyBunnyShell.openTab('characters', 'characters');
        const app = await import('/script.js');
        const index = app.characters.findIndex(character => character.avatar === wanted);
        app.setCharacterId(index);
        app.select_selected_character(index);
    }, avatar);
    await page.locator('#sb_character_editor_header').waitFor({ state: 'visible' });
    await page.locator('#sb_character_editor_tokens:not([hidden])').waitFor({ state: 'attached', timeout: 10_000 });
}

/**
 * Every view: where it exists, the element that must be on screen once it is open, and the steps that open it.
 * `ready` is also the root that the capture waits on.
 */
const VIEWS = [
    {
        name: 'home',
        viewports: ['desktop', 'mobile'],
        ready: '#chat > .welcomePanel',
        open: async (page) => {
            await page.evaluate(async () => {
                const { openWelcomeScreen } = await import('/scripts/welcome-screen.js');
                await openWelcomeScreen({ force: true });
            });
            // Home stays at its top. The gap between the hero card and the row of tiles lies above the lowest edge that a frame can have
            // at this scroll position, so the row shows as a strip at the bottom; any scroll that hides the strip hides the logo or the hero art.
        },
    },
    {
        name: 'roleplay',
        viewports: ['desktop', 'mobile'],
        ready: '#chat > .mes',
        open: (page, content) => openRoleplayChat(page, REISEN, content.roleplay.length),
    },
    {
        name: 'conversation',
        viewports: ['desktop', 'mobile'],
        ready: '#sb_conversation_timeline .sb-conversation-message',
        open: page => openConversationThread(page, TEWI),
    },
    {
        name: 'settings',
        viewports: ['desktop'],
        ready: '[data-sb-panel="interface"]',
        open: page => openSettingsTab(page, { shell: 'right', tab: 'interface' }),
    },
    {
        name: 'characters',
        viewports: ['desktop'],
        ready: '.sb-character-list .character_select',
        open: page => openCharacterListView(page, 'characters'),
    },
    {
        name: 'characters-grid',
        viewports: ['desktop'],
        ready: 'body.charListGrid .sb-character-list .character_select',
        open: async (page) => {
            await openCharacterListView(page, 'characters');
            // The Sort button is part of the search bar, which closes again once the grid is chosen.
            await openSearch(page, characterSearch);
            await page.locator('.sb-character-list__sort').click();
            await page.locator('.sb-action-menu').last().getByRole('menuitemradio', { name: 'Grid', exact: true }).click();
            await page.locator('body.charListGrid').waitFor();
            await page.locator(characterSearch.toggle).first().evaluate(button => button.click());
            await page.locator(characterSearch.input).first().waitFor({ state: 'hidden' });
        },
    },
    {
        name: 'agents',
        viewports: ['desktop'],
        ready: AGENT_ROWS,
        open: openAgentsPage,
    },
    {
        name: 'prompt-editor',
        viewports: ['desktop'],
        ready: '.sb-prompt-editor .sb-prompt-row:visible',
        open: page => openPromptList(page, 'chat-completion'),
    },
    {
        name: 'character-editor',
        viewports: ['desktop'],
        ready: '#form_create #character_name_pole',
        open: page => openCharacterEditor(page, REISEN),
    },
];

function readOptions() {
    const { values } = parseArgs({
        options: {
            out: { type: 'string' },
            'base-url': { type: 'string' },
            view: { type: 'string' },
            tone: { type: 'string' },
            viewport: { type: 'string' },
        },
        strict: true,
    });
    const problems = [];
    if (!values.out) problems.push('--out <dir> is required.');
    if (!values['base-url']) problems.push('--base-url <url> is required.');
    if (values['base-url'] && new URL(values['base-url']).port === MAINTAINER_PORT) {
        problems.push(`--base-url must not be the maintainer's server (port ${MAINTAINER_PORT}).`);
    }
    if (values.view && !VIEWS.some(view => view.name === values.view)) problems.push(`--view must be one of ${VIEWS.map(view => view.name).join(', ')}.`);
    if (values.tone && !TONES[values.tone]) problems.push(`--tone must be one of ${Object.keys(TONES).join(', ')}.`);
    if (values.viewport && !VIEWPORTS[values.viewport]) problems.push(`--viewport must be one of ${Object.keys(VIEWPORTS).join(', ')}.`);
    if (problems.length) {
        console.error(problems.join('\n'));
        process.exit(1);
    }
    return { out: path.resolve(values.out), baseURL: values['base-url'], view: values.view, tone: values.tone, viewport: values.viewport };
}

/**
 * Makes the page boot as the account of a new user who has closed Welcome and has no model connected: the settings of the
 * boot say so, and nothing the page saves reaches the server.
 */
async function routeNewUserBoot(page) {
    // Only the server under test may be reached, so that nothing leaves the machine; what is refused is listed at the end of the run.
    await page.context().route(url => /^https?:$/.test(url.protocol) && url.origin !== serverOrigin, (route) => {
        refusedRequests.add(route.request().url());
        return route.abort();
    });
    await page.route('**/api/settings/get', async (route) => {
        const data = await fetchJsonOrSkip(route);
        if (!data) return;
        const settings = JSON.parse(data.settings);
        applyHomeTestSettings(settings, { welcome: 'closed', firstRun: false });
        // The list view is a saved setting too, and only the grid view of the Characters window changes it.
        settings.power_user = { ...settings.power_user, charListGrid: false };
        settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'custom', custom_url: STUB_ENDPOINT, custom_model: STUB_MODEL };
        // The app saves the last mode (Roleplay or Conversation) and the display mode of Home in the account. A new user has neither,
        // and a view must not depend on which view ran before it, or on an earlier run.
        for (const key of ACCOUNT_KEYS_OF_LAST_VISIT) {
            delete settings.accountStorage[key];
        }
        await route.fulfill({ json: { ...data, settings: JSON.stringify(settings) } });
    });
    // A connected model without a real one, as `temporary-chat.e2e.js` does it: a Custom endpoint on a closed local port, and a
    // status route that lists one model. The generate route fails, so a message that is sent would reach nothing.
    await page.route('**/api/backends/chat-completions/status', route => route.fulfill({ json: { data: [{ id: STUB_MODEL }] } }));
    await page.route('**/api/backends/chat-completions/generate', route => route.abort());
    await page.route(/\/api\/(?:chats\/(?:group\/)?(?:save|delete|rename)|stats\/(?:update|recreate))$/, route => route.fulfill({ json: {} }));
    await page.route('**/api/characters/last-chat', route => route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: 'OK' }));
}

async function waitForApp(page) {
    await page.waitForFunction(() => {
        try {
            return Boolean(window.SillyTavern?.getContext?.()?.eventSource?.autoFireLastArgs?.has('app_ready'));
        } catch {
            return false;
        }
    }, null, { timeout: 60_000 });
    await page.waitForFunction(() => !document.getElementById('preloader'));
    await page.addStyleTag({ content: '*, *::before, *::after { scroll-behavior: auto !important; }' });
}

async function chooseTheme(page, tone) {
    await page.evaluate((name) => {
        const select = document.querySelector('#themes');
        if (select.value !== name) {
            window.$(select).val(name).trigger('change');
        }
    }, TONES[tone]);
    await page.waitForFunction(wanted => document.documentElement.getAttribute('data-sb-surface-tone') === wanted, tone);
}

/** Takes away what the steps leave on a screen that a person has not touched: toasts of finished Getting Started steps, and the focus of a field. */
async function clearTransients(page) {
    await page.evaluate(() => {
        window.toastr?.clear?.(undefined, { force: true });
        window.toastr?.remove?.();
        document.activeElement?.blur?.();
    });
}

/** What a reader would take for a defect on the screen: placeholder copy, unfilled values, and loading indicators that are shown. */
async function findDefects(page) {
    return page.evaluate(() => {
        const found = [];
        const text = document.body.innerText;
        for (const pattern of [/TODO\(copy\)/, /lorum ipsum/i, /\bundefined\b/, /\[object Object\]/, /\bNaN\b/]) {
            const match = text.match(pattern);
            if (match) found.push(`text "${match[0]}"`);
        }
        // Macro syntax is the content of the prompt editor and the settings pages; only a chat or Home shows it by mistake.
        const chatText = [...document.querySelectorAll('#chat, #sb_conversation_timeline, .welcomePanel')].map(element => element.innerText).join('\n');
        if (/\{\{[^}]*\}\}/.test(chatText)) found.push('an unfilled macro in a chat or on Home');
        const shown = element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
        const busy = [...document.querySelectorAll('[aria-busy="true"], .fa-spin, .fa-spinner, [data-sb-copy-placeholder]')].filter(shown);
        if (busy.length) found.push(`${busy.length} loading or placeholder element(s): ${busy.slice(0, 3).map(element => element.className || element.localName).join(', ')}`);
        return found;
    });
}

async function takeShot(page, file, ready) {
    await closeOverlays(page);
    await clearTransients(page);
    await settle(page, { root: ready });
    const { restore, notes } = await prepareForCapture(page, { root: ready });
    notes.push(...(await findDefects(page)).map(defect => `DEFECT ${defect}`));
    const art = await holdArtStill(page);
    try {
        const { stable, unstableRegion } = await stableScreenshot(page, { threshold: COLOUR_THRESHOLD });
        if (!stable) {
            throw new Error(`${path.basename(file)} kept changing between screenshots (${unstableRegion ?? 'no region'}).`);
        }
        // `stableScreenshot` takes its shots at CSS size to compare them; the file is taken at the device scale of the context.
        const shoot = () => page.screenshot({ animations: 'disabled', caret: 'hide', scale: 'device', type: 'png' });
        let image = await shoot();
        let same = false;
        for (let tries = 0; tries < 4 && !same; tries++) {
            const next = await shoot();
            same = next.equals(image);
            image = next;
        }
        if (!same) {
            throw new Error(`${path.basename(file)} changed between four screenshots at the device scale.`);
        }
        fs.writeFileSync(file, image);
    } finally {
        await art.release();
        await restore();
    }
    return notes;
}

function newContext(browser, { baseURL, viewport, tone }) {
    return browser.newContext({
        baseURL,
        viewport: viewport.size,
        deviceScaleFactor: viewport.deviceScaleFactor,
        hasTouch: viewport.touch,
        isMobile: viewport.touch,
        colorScheme: tone,
        reducedMotion: 'no-preference',
        serviceWorkers: 'block',
        timezoneId: 'UTC',
        locale: 'en-US',
    });
}

/** Puts the chats of the views on the server, from the text of the cards. The same text goes in on every run, so a second run leaves the server as it was. */
async function seedServer(browser, baseURL) {
    const context = await newContext(browser, { baseURL, viewport: VIEWPORTS.desktop, tone: 'light' });
    await startClockAtFixedTime(context);
    const page = await context.newPage();
    await routeNewUserBoot(page);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForApp(page);
    const content = readChatScripts();
    const user = await page.evaluate(() => window.SillyTavern.getContext().name1);
    await saveRoleplayChat(page, content, user);
    await saveConversationThreads(page, content, user);
    await saveAgentsFromTemplates(page);
    await context.close();
    return content;
}

async function main() {
    const options = readOptions();
    serverOrigin = new URL(options.baseURL).origin;
    fs.mkdirSync(options.out, { recursive: true });
    const browser = await chromium.launch({ args: ['--disable-lcd-text'] });
    let failures = 0;
    try {
        const content = await seedServer(browser, options.baseURL);
        for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
            if (options.viewport && options.viewport !== viewportName) continue;
            for (const tone of Object.keys(TONES)) {
                if (options.tone && options.tone !== tone) continue;
                const views = VIEWS.filter(view => view.viewports.includes(viewportName) && (!options.view || options.view === view.name));
                if (!views.length) continue;
                const context = await newContext(browser, { baseURL: options.baseURL, viewport, tone });
                await startClockAtFixedTime(context);
                const page = await context.newPage();
                await routeNewUserBoot(page);
                for (const view of views) {
                    const name = `sillybunny-ui-${view.name}-${viewportName}-${tone}`;
                    try {
                        await page.goto('/', { waitUntil: 'domcontentloaded' });
                        await waitForApp(page);
                        await chooseTheme(page, tone);
                        await view.open(page, content);
                        await page.locator(view.ready).first().waitFor({ state: 'visible' });
                        const notes = await takeShot(page, path.join(options.out, `${name}.png`), view.ready);
                        console.log(`saved ${name}.png${notes.length ? ` (${notes.join('; ')})` : ''}`);
                    } catch (error) {
                        failures++;
                        console.error(`FAILED ${name}: ${error.message}`);
                    }
                }
                await context.close();
            }
        }
    } finally {
        await browser.close();
    }
    if (refusedRequests.size) {
        console.log(`refused ${refusedRequests.size} request(s) to other hosts: ${[...refusedRequests].join(', ')}`);
    }
    process.exit(failures ? 1 : 0);
}

await main();
