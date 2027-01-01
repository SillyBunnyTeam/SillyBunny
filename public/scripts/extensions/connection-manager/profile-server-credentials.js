import { event_types, eventSource } from '../../events.js';
import { t } from '../../i18n.js';
import { custom_endpoint_presets, getEndpointSecretId, oai_settings, restoreCustomEndpointPresetSelection, selected_custom_endpoint_preset } from '../../openai.js';
import { findCustomEndpointPresetByName, isSameServer, resolveNamedCustomEndpointProfile } from '../../openai-preset-utils.js';
import { clearTypedSecret, readSecretState, secret_state } from '../../secrets.js';
import { StatedError, withdrawNotice, withdrawNotices } from '../../sillybunny-request-errors.js';
import { SERVER_LIMIT, activate, activateNoKey, confirmServerKey, findRememberedKey, hasStoredKey, isManaged, readServers, rememberServerInUse } from '../../sillybunny-server-keys.js';
import { accountStorage } from '../../util/AccountStorage.js';
import { describeAppliedContent } from './profile-dirty-read.js';

// The servers of one source share one stored key, and each request that names no key gets the active one. A connection profile can bring
// another server without a key of its own: none was recorded, or it was deleted. A profile from before SillyBunny recorded the Additional
// Parameters brings none of them, and the request headers can hold a token. What the profile does not bring must not come from the server
// that was used before. SillyBunny remembers the key and the Additional Parameters of each server, so a switch back brings them back.

/** The commands of the Additional Parameters, with the end of the name of their setting. */
const PARAMETERS = Object.freeze({
    'custom-include-body': 'include_body',
    'custom-exclude-body': 'exclude_body',
    'custom-include-headers': 'include_headers',
});

const PARAMETERS_STORAGE_KEY = 'Connections_ServerParameters';

/** A key ID that names no stored key. The server sends no key for it, while a request without an ID gets the active key. */
const UNKNOWN_KEY_ID = 'no-key';

const KEY_FAILURE = 'Could not apply profile setting secret-id.';

/**
 * @typedef {import('../../sillybunny-server-keys.js').ServerConnection & { parameters: Record<string, string> }} ServerConnection
 * The Additional Parameters are by command, and empty for Text Completion.
 */

/** @returns {Record<string, string>} The Additional Parameters of a Chat Completion source by command */
const readParameters = (/** @type {string} */ source, /** @type {object} */ settings) => Object.fromEntries(Object.entries(PARAMETERS).map(([command, field]) => [command, settings[`${source}_${field}`] ?? '']));

/** @returns {object | undefined} The settings with the Custom connection that the user entered. The live ones are for the Custom provider while one is in use. */
function readManualSettings() {
    const state = oai_settings.custom_provider_state;
    return state?.active?.provider ? state.manual?.settings : oai_settings;
}

/**
 * A profile records no server for Azure OpenAI, and a request to it cannot name a key, so its server is not listed.
 * @returns {{ servers: ServerConnection[], live: ServerConnection | undefined }} The connections as they are now, and the one in use
 */
function readConnections() {
    const { servers, live } = readServers();
    const connections = servers.filter(({ source }) => source !== 'azure_openai').map(server => ({
        ...server,
        parameters: server.api === 'openai' ? readParameters(server.source, oai_settings) : {},
    }));
    return { servers: connections, live: connections.find(({ api, source }) => api === live?.api && source === live.source) };
}

/** @returns {Record<string, [url: string, parameters: Record<string, string>][]>} Servers with their Additional Parameters by source, the last used one first */
const readParameterMemory = () => JSON.parse(accountStorage.getItem(PARAMETERS_STORAGE_KEY)) ?? {};

/**
 * Remembers the Additional Parameters of a server, because a switch to another server empties the only copy of what no profile records.
 * @param {string} source Chat Completion source
 * @param {object | undefined} settings Settings with the server
 */
function rememberParameters(source, settings) {
    const url = settings?.[`${source}_url`];
    if (!url) return;
    const parameters = readParameters(source, settings);
    const memory = readParameterMemory();
    const known = memory[source] ?? [];
    const others = known.filter(([other]) => !isSameServer(other, url));
    const isSet = Object.values(parameters).some(Boolean);
    if (!isSet && others.length === known.length) return;
    memory[source] = (isSet ? [[url, parameters], ...others] : others).slice(0, SERVER_LIMIT);
    accountStorage.setItem(PARAMETERS_STORAGE_KEY, JSON.stringify(memory));
}

/**
 * @param {string} source Chat Completion source
 * @param {string} url Server URL
 * @returns {Record<string, string> | undefined} The Additional Parameters that the server was used with last, undefined when it had none
 */
const findParameters = (source, url) => readParameterMemory()[source]?.find(([other]) => isSameServer(other, url))?.[1];

/**
 * Whether the active value of a shared key belongs to a server: it is the one in use, or, while a source with another key is in use, the only one
 * that is known.
 * @param {ReturnType<typeof readConnections>} connections
 * @param {string} key Stored key
 * @param {string} url Server URL
 */
function belongsTo({ servers, live }, key, url) {
    const owners = live?.key === key ? [live] : servers.filter(server => server.key === key && server.url);
    return owners.length > 0 && owners.every(owner => isSameServer(owner.url, url));
}

/**
 * Whether a preset stores an Additional Parameter for a server. A preset without a server URL is for every server.
 * @param {object | null | undefined} preset Chat Completion preset
 * @param {string} source Chat Completion source
 * @param {string} field End of the name of the setting
 * @param {string} url Server URL
 */
function storesParameter(preset, source, field, url) {
    const presetUrl = preset?.[`${source}_url`];
    return preset?.[`${source}_${field}`] !== undefined && (!presetUrl || isSameServer(presetUrl, url));
}

/**
 * @typedef {object} DroppedCredentials What a profile did not bring, so that its server gets none
 * @property {'missing' | 'deleted' | 'request' | null} key Why the server gets no key: the profile has none, its key was deleted, or a request
 *   used the profile without a switch to it
 * @property {boolean} parameters
 */

/** @type {Map<string, { toast: JQuery<HTMLElement>, content: string }>} The open notice of each profile by its ID, with what the profile applied then */
const notices = new Map();
/** ID of the profile that was applied last */
let appliedId = '';
/** @type {Set<string>} IDs of the profiles whose requests without a switch have been reported since the page loaded */
const reported = new Set();

/** @param {string} id Profile ID */
function closeNotice(id) {
    const notice = notices.get(id);
    if (notice) toastr.clear(notice.toast, { force: true });
    notices.delete(id);
    // The one from before a load of the page.
    withdrawNotice(aboutOf(id));
}

const ABOUT = 'profile-credentials:';
const aboutOf = id => ABOUT + id;

// The notice asks for an Update, which records the choice. A new name or folder is an update too, and leaves it open.
eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, (/** @type {object} */ before, /** @type {object} */ after) => {
    if ((notices.get(after.id)?.content ?? describeAppliedContent(before)) !== describeAppliedContent(after)) closeNotice(after.id);
});

/** @param {string} text Set as text and never read as markup, because a profile name is the user's own text */
function createText(text) {
    const element = document.createElement('div');
    element.textContent = text;
    return element;
}

/**
 * @param {{ id: string, name?: string }} profile
 * @param {DroppedCredentials} dropped
 */
function showNotice(profile, { key, parameters }) {
    const lines = [
        key === 'missing' && t`It has no API key. Choose one and press Update`,
        key === 'deleted' && t`Its API key was deleted. Choose another one and press Update`,
        // Update saves into the selected profile, which is another one.
        key === 'request' && t`A request was sent without an API key. Switch to the profile, choose a key and press Update`,
        parameters && t`The previous server’s Additional Parameters were not sent. Set them and press Update`,
    ].filter(Boolean);
    if (!lines.length) return;
    closeNotice(profile.id);
    const message = document.createElement('div');
    message.append(...lines.map(createText));
    const toast = toastr.warning(message, createText(t`Connection profile “${profile.name ?? ''}” is incomplete`), { escapeHtml: false, about: aboutOf(profile.id) });
    notices.set(profile.id, { toast, content: describeAppliedContent(profile) });
}

/**
 * Follows one apply of a connection profile. Call it before the commands of the profile run.
 */
export function followProfileCredentials() {
    const before = readConnections();
    rememberServerInUse();
    rememberParameters('custom', readManualSettings());
    rememberParameters('koboldcpp', oai_settings);
    const endpointBefore = selected_custom_endpoint_preset?.name;
    /** @type {DroppedCredentials} */
    const dropped = { key: null, parameters: false };
    let keyId = '';
    let namesEndpoint = false;

    /**
     * @param {object} profile Connection profile
     * @param {ServerConnection} live
     * @returns {Promise<void> | null} Null when the active key stays
     */
    function replaceKey(profile, live) {
        if (profile.exclude?.includes('secret-id')) return null;
        const endpointKey = live.source === 'custom' && namesEndpoint ? getEndpointSecretId() : '';
        if (secret_state[live.key]?.some(entry => entry.id === endpointKey)) return null;
        const isActive = () => secret_state[live.key]?.some(entry => entry.active && entry.id === keyId);
        if (keyId) {
            return isActive() ? null : readSecretState().then(() => {
                if (!isActive()) throw new StatedError(KEY_FAILURE);
            });
        }
        if (belongsTo(before, live.key, live.url)) return null;
        clearTypedSecret(live.key);
        if (profile['secret-id']) dropped.key = 'deleted';
        if (!hasStoredKey(live.key)) return null;
        // The selected endpoint profile names its key in each request, whatever key is active.
        if (live.source === 'custom' && selected_custom_endpoint_preset?.secretId) {
            restoreCustomEndpointPresetSelection(custom_endpoint_presets.find(preset => preset.name === 'None'));
        }
        const remembered = dropped.key ? undefined : findRememberedKey(live.key, live.url);
        if (!remembered) dropped.key ??= 'missing';
        return (remembered ? activate(live.key, remembered) : activateNoKey(live.key)).catch(() => {
            throw new StatedError(KEY_FAILURE);
        });
    }

    return {
        /**
         * @param {string} command Command of the profile that ended
         * @param {unknown} result What it returned
         */
        noteResult(command, result) {
            if (command === 'secret-id') keyId = String(result || '');
            if (command === 'custom-endpoint-profile') namesEndpoint = Boolean(result);
        },

        /**
         * Gives the value for an Additional Parameter that the profile does not record. Call it once the server URL is set.
         * @param {object} profile Connection profile
         * @param {string} command Command without a recorded value
         * @param {object} preset Preset of the profile
         * @returns {string | undefined} The value that the server was used with last, empty for none. Undefined when the live value is right.
         */
        replaceParameter(profile, command, preset) {
            const field = PARAMETERS[command];
            if (!field) return undefined;
            const { live } = readConnections();
            const value = live?.parameters[command];
            if (value === undefined) return undefined;
            // The profile selects an endpoint profile by its name or by its key. One that stores no value leaves the live one.
            const selectsEndpoint = live.source === 'custom' && (namesEndpoint || selected_custom_endpoint_preset?.name !== endpointBefore);
            if (selectsEndpoint && selected_custom_endpoint_preset?.[`custom_${field}`] !== undefined) return undefined;
            // An unbound preset does not change the live value. An empty one says nothing about that, because the previous server can have none.
            const isPresetValue = storesParameter(preset, live.source, field, live.url) && preset[`${live.source}_${field}`] === value;
            if (isPresetValue && (value || oai_settings.bind_preset_to_connection)) return undefined;
            const previous = before.servers.find(server => server.api === live.api && server.source === live.source);
            // A profile from SillyTavern can record all three in `additional-parameters`, and that command runs later.
            const isRecorded = profile['additional-parameters'] !== undefined;
            const known = isSameServer(previous.url, live.url) ? previous.parameters : isRecorded ? undefined : findParameters(live.source, live.url);
            if (value && !known && !isRecorded) dropped.parameters = true;
            const own = known?.[command] ?? '';
            return own === value ? undefined : own;
        },

        /**
         * Empties the Additional Parameters that a Custom connection snapshot took from another server and notes that they were dropped.
         * @param {import('../../custom-providers.js').CustomConnectionSnapshot} resolved Changed in place
         * @param {object} profile Connection profile
         * @param {object} preset Preset of the profile
         */
        replaceResolvedParameters(resolved, profile, preset) {
            if (replaceResolvedParameters(resolved, profile, preset)) dropped.parameters = true;
        },

        /**
         * Makes sure that the active key is for the server of the profile. A profile that brought another server and no key gets the empty key,
         * a key that is typed and not saved goes, and so does the selection of an endpoint profile that names the old key. Call it once the
         * server URL is set and before the server is checked.
         * @param {object} profile Connection profile
         * @returns {Promise<void> | null} Null when the active key stays. Rejects when the key of the profile, or the empty one, is not active.
         */
        dropKey(profile) {
            const { live } = readConnections();
            if (!live || isManaged(live)) return null;
            const replacing = replaceKey(profile, live);
            // The profile set the server and its key, so the check that follows keeps them.
            if (replacing) return replacing.then(confirmServerKey);
            confirmServerKey();
            return null;
        },

        /**
         * Tells the user what the server of the profile does not get. Call it once the profile is applied. The notice of the profile that was
         * switched to before goes, and the one of the same profile stays, because applying it again records nothing.
         * @param {object} profile Connection profile
         */
        notify(profile) {
            if (appliedId !== profile.id) closeNotice(appliedId);
            // After a load of the page nobody knows which profile was applied last.
            withdrawNotices((_notice, key) => key.startsWith(ABOUT) && key !== aboutOf(profile.id));
            appliedId = profile.id;
            showNotice(profile, dropped);
        },
    };
}

/**
 * Replaces each Additional Parameter that a profile does not record and that is for another server by the one that its server was used with last.
 * @param {import('../../custom-providers.js').CustomConnectionSnapshot} resolved Changed in place
 * @param {object} profile Connection profile
 * @param {object} preset Preset of the profile
 * @returns {boolean} Whether a value of another server was emptied, and SillyBunny remembers none for the server of the profile
 */
export function replaceResolvedParameters(resolved, profile, preset) {
    const live = readManualSettings();
    const url = resolved.settings.custom_url;
    const keepsLive = isSameServer(live?.custom_url ?? '', url);
    const known = findParameters('custom', url);
    const appliedPreset = profile.exclude?.includes('preset') ? null : preset;
    let emptied = false;
    for (const [command, field] of Object.entries(PARAMETERS)) {
        const setting = `custom_${field}`;
        if (profile[command] !== undefined || profile.exclude?.includes(command) || storesParameter(appliedPreset, 'custom', field, url)) continue;
        const value = (keepsLive ? live[setting] : known?.[command]) ?? '';
        if (resolved.settings[setting] && !keepsLive && !known) emptied = true;
        resolved.settings[setting] = value;
    }
    return emptied;
}

/**
 * Gets the server, the key and the Additional Parameters for a request that uses a profile without a switch to it. They are read in one step,
 * so that a switch that starts while the request is built does not change the key.
 * @param {object} profile Connection profile
 * @param {{ selected: string, source?: string, type?: string }} api API of the profile
 * @param {{ url?: string, preset?: object | null }} [options] Server URL when the caller replaces the profile's, and the preset that the request starts from
 * @returns {{ url: string | undefined, secretId: string | undefined, model: string | undefined, parameters: Record<string, string> }} The server
 *   URL, the key ID, the model, and the request fields that replace a value for another server
 */
export function getRequestConnection(profile, api, { url, preset = null } = {}) {
    const connections = readConnections();
    const server = connections.servers.find(item => item.api === api.selected && item.source === (api.source ?? api.type));
    if (!server) return { url: url ?? profile['api-url'], secretId: profile['secret-id'], model: profile.model, parameters: {} };

    // A switch to the profile selects the endpoint profile that it names, and with it the key and, when the profile records no URL, the server.
    const isCustom = server.source === 'custom';
    const endpoint = isCustom ? findCustomEndpointPresetByName(custom_endpoint_presets, String(profile['custom-endpoint-profile'] ?? '')) : null;
    const { profile: own } = isCustom ? resolveNamedCustomEndpointProfile(profile, custom_endpoint_presets) : { profile };
    const presetUrl = oai_settings.bind_preset_to_connection ? preset?.[`${server.source}_url`] : '';
    const requestUrl = url || own['api-url'] || presetUrl || server.url;
    // An address that replaces the one of the endpoint profile does not get its key.
    const endpointKey = endpoint && isSameServer(endpoint.url, requestUrl) ? endpoint.secretId : '';
    const ownKey = own['secret-id'] || endpointKey;
    const stored = secret_state[server.key];
    const keepsActiveKey = own.exclude?.includes('secret-id') || belongsTo(connections, server.key, requestUrl) || !hasStoredKey(server.key);
    const secretId = ownKey || (keepsActiveKey ? stored?.find(entry => entry.active)?.id : findRememberedKey(server.key, requestUrl) ?? UNKNOWN_KEY_ID);
    const isDeleted = ownKey && stored !== undefined && !stored?.some(entry => entry.id === ownKey);
    if ((isDeleted || secretId === UNKNOWN_KEY_ID) && !reported.has(profile.id)) {
        reported.add(profile.id);
        showNotice(profile, { key: 'request', parameters: false });
    }

    /** @type {Record<string, string>} */
    const parameters = {};
    const keepsLive = isSameServer(server.url, requestUrl);
    const known = findParameters(server.source, requestUrl);
    for (const [command, value] of Object.entries(server.parameters)) {
        const field = PARAMETERS[command];
        if (own[command] !== undefined || storesParameter(preset, server.source, field, requestUrl)) continue;
        if (!keepsLive && !own.exclude?.includes(command)) parameters[`custom_${field}`] = known?.[command] ?? '';
        else if (preset?.[`${server.source}_${field}`] !== undefined) parameters[`custom_${field}`] = value;
    }
    return { url: requestUrl, secretId, model: own.model, parameters };
}
