import { settingsReady } from '../script.js';
import { event_types, eventSource } from './events.js';
import { getContext } from './extensions.js';
import { custom_endpoint_presets, getEndpointSecretId, isCustomConnectionTransition, oai_settings, selected_custom_endpoint_preset } from './openai.js';
import { NO_KEY_LABEL, getServerWithoutPort, isNoKeyEntry, isSameServer } from './openai-preset-utils.js';
import { SECRET_KEYS, clearTypedSecret, hasTypedSecret, rotateSecret, secret_state, writeSecret } from './secrets.js';
import { notifyNoServerKey } from './sillybunny-connection-notices.js';
import { prepareConnection } from './sillybunny-connection-state.js';
import { settleNotices } from './sillybunny-request-errors.js';
import { SERVER_INPUTS, textgen_types, textgenerationwebui_settings } from './textgen-settings.js';
import { accountStorage } from './util/AccountStorage.js';

// The servers of one source share one list of stored keys, and each request gets the active one. A server that replaces another one must not get
// the key of the other one. SillyBunny remembers which key each server was used with: a known server gets its key back, and a new one gets none.

const STORAGE_KEY = 'Connections_ServerKeys';
/** Remembered servers of one key. A tunnel gives a home server a new address at each start, so the list has an end. */
export const SERVER_LIMIT = 50;

/**
 * @typedef {object} ServerConnection The connection of a source whose server the user sets
 * @property {string} api Main API of the source
 * @property {string} source Chat Completion source or Text Completion type
 * @property {string} key Stored key that the servers of the source share. Both KoboldCpp APIs have the same one.
 * @property {string} url Server URL
 */

/** @typedef {[url: string, id: string]} ServerKey A server URL, and the ID of a stored key that was used with it */

/** @returns {{ servers: ServerConnection[], live: ServerConnection | undefined }} The connections as they are now, and the one in use */
export function readServers() {
    const chat = (/** @type {string} */ source, /** @type {string} */ key, /** @type {string | undefined} */ url) => ({ api: 'openai', source, key, url: url ?? '' });
    const text = Object.entries(textgen_types)
        .filter(([name, type]) => SERVER_INPUTS[type] && SECRET_KEYS[name])
        .map(([name, type]) => ({ api: 'textgenerationwebui', source: type, key: SECRET_KEYS[name], url: textgenerationwebui_settings.server_urls?.[type] ?? '' }));
    const servers = [
        chat('custom', SECRET_KEYS.CUSTOM, oai_settings.custom_url),
        chat('koboldcpp', SECRET_KEYS.KOBOLDCPP, oai_settings.koboldcpp_url),
        chat('azure_openai', SECRET_KEYS.AZURE_OPENAI, oai_settings.azure_base_url),
        ...text,
    ];
    const { mainApi } = getContext();
    const source = mainApi === 'openai' ? oai_settings.chat_completion_source : textgenerationwebui_settings.type;
    return { servers, live: servers.find(server => server.api === mainApi && server.source === source) };
}

const getActive = (/** @type {string | undefined} */ key) => secret_state[key]?.find(entry => entry.active);

export const hasStoredKey = (/** @type {string} */ key) => Boolean(secret_state[key]?.some(entry => !isNoKeyEntry(entry)));

/** A managed Custom connection names its key, or none, in each request, so the active key is not for it. */
export const isManaged = (/** @type {ServerConnection} */ { source }) => source === 'custom' && Boolean(oai_settings.custom_provider_state?.active);

/** @returns {string} ID of the key that the selected endpoint profile names in the requests to its Custom server, an empty string for another server */
const getNamedKey = (/** @type {ServerConnection} */ { source }) => source === 'custom' ? getEndpointSecretId() : '';

/** An endpoint profile that still names a deleted key would keep the key that the user chooses next from its server. */
function forgetKey(id) {
    for (const preset of custom_endpoint_presets) {
        if (preset.secretId === id) preset.secretId = '';
    }
}

/** @returns {Record<string, ServerKey[]>} By the name of the stored key, the last used one first */
const readMemory = () => JSON.parse(accountStorage.getItem(STORAGE_KEY)) ?? {};

const getEntry = (/** @type {string} */ key, /** @type {string | undefined} */ id) => secret_state[key]?.find(entry => entry.id === id);

const isUsable = (/** @type {string} */ key) => (/** @type {ServerKey} */ [url, id]) => Boolean(getServerWithoutPort(url) && getEntry(key, id));

/** @returns {ServerKey[]} The remembered servers of a key whose own key is still stored */
const readRemembered = (/** @type {string} */ key) => (readMemory()[key] ?? []).filter(isUsable(key));

/**
 * @param {ServerConnection} server
 * @returns {ServerKey[]} The servers of the source with the key of each one, the last used one first. An endpoint profile of Custom names a
 *   server and its key too.
 */
function readServerKeys({ source, key }) {
    const endpoints = source === 'custom' ? custom_endpoint_presets.map(({ url, secretId }) => /** @type {ServerKey} */ ([url, secretId])) : [];
    return [...readRemembered(key), ...endpoints.filter(isUsable(key))];
}

/** @type {Map<string, string>} ID of the active key when a server got it last, by the name of the stored key. If another one is active, it was chosen since. */
const settled = new Map();

function remember(/** @type {ServerConnection} */ server) {
    const memory = readMemory();
    const { id } = getActive(server.key);
    const others = (memory[server.key] ?? []).filter(([url, other]) => getEntry(server.key, other) && (other !== id || !isSameServer(url, server.url)));
    /** @type {ServerKey} */
    const used = [server.url, id];
    memory[server.key] = [used, ...others].slice(0, SERVER_LIMIT);
    accountStorage.setItem(STORAGE_KEY, JSON.stringify(memory));
    settled.set(server.key, id);
}

/**
 * Finds the key that a server was used with. Another port of one host is the same server, unless that address had a key of its own.
 * @param {ServerKey[]} serverKeys
 * @param {string} url Server URL
 * @param {string} [activeId] Comes first when the host had several keys
 * @returns {string | undefined} Key ID
 */
function findUsedKey(serverKeys, url, activeId) {
    const onHost = serverKeys.filter(([other]) => getServerWithoutPort(other) === getServerWithoutPort(url));
    const used = onHost.find(([other]) => isSameServer(other, url)) ?? onHost.find(([, id]) => id === activeId) ?? onHost[0];
    return used?.[1];
}

/**
 * @param {ServerConnection} server
 * @returns {{ id: string } | undefined} The stored key that a server was used with, undefined when it gets none
 */
function findKey(server) {
    const active = getActive(server.key);
    const serverKeys = readServerKeys(server);
    const isUnused = !isNoKeyEntry(active) && !serverKeys.some(([, id]) => id === active.id);
    // Nothing tells which server an unused key is for, as after an update. It stays, unless SillyBunny remembers another one for the server:
    // settings that come back from a backup or another device do not bring the active key along.
    const known = isUnused ? readRemembered(server.key) : serverKeys;
    return getEntry(server.key, findUsedKey(known, server.url, active.id)) ?? (isUnused ? active : undefined);
}

/**
 * Finds the key for a connection profile that records a server and no key. Only the same address counts, because the profile does not say that
 * another port is the same server.
 * @param {string} key Stored key
 * @param {string} url Server URL
 * @returns {string | undefined} ID of the key that the server was used with last, undefined when it had none
 */
export function findRememberedKey(key, url) {
    const id = readRemembered(key).find(([other]) => isSameServer(other, url))?.[1];
    return isNoKeyEntry(getEntry(key, id)) ? undefined : id;
}

/**
 * Makes a stored key, or the empty one, active. It starts no reconnect and keeps a typed key, which is for the new server.
 * @param {string} key Stored key
 * @param {string | undefined} id
 * @param {string} [except] ID of an empty key that does not count, because it is about to be deleted
 */
export async function activate(key, id, except) {
    if (!id) return activateNoKey(key, { except, reconnect: false });
    await rotateSecret(key, id, { reconnect: false });
    if (getActive(key)?.id !== id) throw new Error('The key of the server did not become active.');
}

/**
 * Makes an empty key active, because no request can make a stored key inactive. Rejects when it is not active afterwards.
 * @param {string} key Stored key
 * @param {{ except?: string, reconnect?: boolean }} [options]
 */
export async function activateNoKey(key, { except, reconnect = true } = {}) {
    const stored = secret_state[key].find(entry => isNoKeyEntry(entry) && entry.id !== except);
    if (stored) await rotateSecret(key, stored.id, { reconnect });
    else await writeSecret(key, '', NO_KEY_LABEL, { allowEmpty: true });
    // A failed rotation reports nothing, so the key state is the proof.
    const active = getActive(key);
    if (!isNoKeyEntry(active) || active.id === except) throw new Error('The empty key did not become active.');
}

/** @type {{ key: string, url: string, close: () => void } | null} The open notice that a server gets no key */
let notice = null;

/** Save binds the empty key to an endpoint profile and keeps the notice, because the press of Save can be what ends the typing of the address. */
function closeStaleNotice() {
    const { live } = readServers();
    // The one from before a load of the page.
    settleNotices();
    if (!notice || hasNoKey(live, notice)) return;
    notice.close();
    notice = null;
}

/** Whether the connection still goes to the server of a notice, and without a key. */
const hasNoKey = (/** @type {ServerConnection | undefined} */ live, /** @type {{ key: string, url: string }} */ { key, url }) => live?.key === key && isSameServer(live.url, url) && isNoKeyEntry(getActive(key));

/**
 * What the notice does, also after a load of the page.
 * @param {{ key: string, url: string, id: string }} values The stored key, the server, and the ID of the key that was used with it before
 */
export function createServerKeyAction({ key, url, id }) {
    const isCurrent = () => hasNoKey(readServers().live, { key, url });
    return {
        async run() {
            // A notice that fades out still takes a click, after the connection went to another server.
            if (!isCurrent() || !getEntry(key, id)) return;
            clearTypedSecret(key);
            await rotateSecret(key, id, { reconnect: false });
            startStatusCheck();
        },
        // Before the settings are there, no server is.
        holds: () => !settingsReady || isCurrent(),
    };
}

/** Settles the key of the server in use after each change of a stored key. No check has to follow a change, and the page can close before the next one. */
function noteKeyChange() {
    // Not returned: a change of this module waits for the listeners of its own events.
    prepareConnection();
}
eventSource.on(event_types.SECRET_ROTATED, noteKeyChange);
eventSource.on(event_types.SECRET_WRITTEN, noteKeyChange);

/**
 * @param {ServerConnection} server
 * @param {{ isDeleted?: boolean }} [options]
 */
function showNotice(server, { isDeleted = false } = {}) {
    notice?.close();
    const previous = isDeleted ? undefined : readServerKeys(server).map(([, id]) => getEntry(server.key, id)).find(entry => !isNoKeyEntry(entry));
    const values = { key: server.key, url: server.url, id: previous?.id };
    const close = notifyNoServerKey({
        server: new URL(server.url).host,
        isDeleted,
        previousKey: previous?.label || previous?.value,
        onUse: createServerKeyAction(values).run,
        about: `server-key:${server.key}`,
        values,
    });
    notice = { key: server.key, url: server.url, close };
}

/**
 * Makes sure that the server of the connection gets the key that was used with it, or none.
 * @returns {Promise<boolean> | null} Null when the right key is active. Else true once it is, or a rejection when it did not become active.
 */
export function settleServerKey() {
    closeStaleNotice();
    const { live } = readServers();
    if (!live || !getServerWithoutPort(live.url) || !getActive(live.key) || !hasStoredKey(live.key) || isManaged(live) || isCustomConnectionTransition()) return null;
    const active = getActive(live.key);
    const isChosen = settled.has(live.key) && settled.get(live.key) !== active.id;
    // The active key goes along with a request that names none, so the key of the endpoint profile is the active one at its server, unless the user
    // chose another one there.
    const namedId = getNamedKey(live);
    const named = getEntry(live.key, namedId);
    const isOwn = named && readRemembered(live.key).some(([url, id]) => id === active.id && isSameServer(url, live.url));
    const isDeleted = Boolean(namedId && !named);
    const entry = isChosen || isOwn ? active : named ?? (isDeleted ? undefined : findKey(live));
    const settle = () => {
        settled.set(live.key, getActive(live.key).id);
        if (isDeleted) forgetKey(namedId);
        // The requests to the server of an endpoint profile name its key, so a key that the user chooses there replaces the empty one.
        if (isChosen && isNoKeyEntry(named) && !isNoKeyEntry(active)) selected_custom_endpoint_preset.secretId = active.id;
        // A key that is typed and not saved is for this server, so there is nothing to tell.
        if (!entry && hasTypedSecret(live.key)) return true;
        remember(live);
        if (!entry) showNotice(live, { isDeleted });
        return true;
    };
    const isActive = entry ? entry === active : isNoKeyEntry(active);
    if (!isActive) return activate(live.key, entry?.id).then(settle);
    settle();
    return null;
}

/** Records that the active key is for the server of the connection, for code that sets both. */
export function confirmServerKey() {
    const { live } = readServers();
    if (live && getServerWithoutPort(live.url) && getActive(live.key)) remember(live);
}

/** Remembers the server in use when its key is not known yet, as the first status check does. A profile switch can come before that check. */
export function rememberServerInUse() {
    const { live } = readServers();
    if (!live || !getServerWithoutPort(live.url) || !getActive(live.key) || isManaged(live) || getNamedKey(live)) return;
    if (findKey(live) === getActive(live.key)) remember(live);
}

/**
 * Prepares the delete of a stored key. The server makes the first remaining key active when the active one goes, also when that key is for
 * another server. So a key that was used with the same server, or none, becomes active before the delete.
 * @param {string} key Stored key
 * @param {string} [id] ID of the key to delete, the active one without it
 * @returns {Promise<string | undefined>} ID of the key to delete. Rejects when no other key could be made active.
 */
export async function replaceDeletedKey(key, id) {
    const deleted = id ? getEntry(key, id) : getActive(key);
    const { servers, live } = readServers();
    const server = [live, ...servers].find(item => item?.key === key && getServerWithoutPort(item.url));
    const others = secret_state[key]?.filter(entry => entry !== deleted && !isNoKeyEntry(entry));
    const isLive = Boolean(server) && server === live && !isManaged(server);
    const isNamed = isLive && deleted && getNamedKey(server) === deleted.id;
    if (!deleted?.active && !isNamed) return id;
    if (!others.length) return id;

    const next = server
        ? findUsedKey(readServerKeys(server).filter(([, other]) => others.some(entry => entry.id === other)), server.url)
        : undefined;
    // The change settles the server in use through its own events. The next key counts as chosen there, so that the deleted one does not come back.
    settled.set(key, deleted.id);
    await activate(key, next, deleted.id);
    settled.set(key, getActive(key).id);
    if (isLive) remember(live);
    return deleted.id;
}

export function finishDeletedKey(key, id) {
    const { live } = readServers();
    if (key === SECRET_KEYS.CUSTOM) forgetKey(id);
    const active = getActive(key);
    if (live?.key === key && getServerWithoutPort(live.url) && !isManaged(live) && (!active || isNoKeyEntry(active))) showNotice(live, { isDeleted: true });
}

export function startStatusCheck() {
    // The other APIs have no server of this module, and they check by themselves.
    const button = { openai: '#api_button_openai', textgenerationwebui: '#api_button_textgenerationwebui' }[getContext().mainApi];
    if (button) $(button).trigger('click');
}
