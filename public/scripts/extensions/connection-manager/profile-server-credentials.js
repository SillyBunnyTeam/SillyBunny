import { event_types, eventSource } from '../../events.js';
import { getContext } from '../../extensions.js';
import { t } from '../../i18n.js';
import { custom_endpoint_presets, oai_settings, restoreCustomEndpointPresetSelection, selected_custom_endpoint_preset } from '../../openai.js';
import { NO_KEY_LABEL, findCustomEndpointPresetByName, isNoKeyEntry, resolveNamedCustomEndpointProfile } from '../../openai-preset-utils.js';
import { SECRET_KEYS, clearTypedSecret, readSecretState, rotateSecret, secret_state, writeSecret } from '../../secrets.js';
import { SERVER_INPUTS, textgen_types, textgenerationwebui_settings } from '../../textgen-settings.js';
import { describeAppliedContent } from './profile-dirty-read.js';

// The servers of one source share one stored key, and each request that names no key gets the active one. A connection profile can bring
// another server without a key of its own: none was recorded, or it was deleted. A profile from before SillyBunny recorded the Additional
// Parameters brings none of them, and the request headers can hold a token. What the profile does not bring must not come from the server
// that was used before.

/** The commands of the Additional Parameters, with the end of the name of their setting. */
const PARAMETERS = Object.freeze({
    'custom-include-body': 'include_body',
    'custom-exclude-body': 'exclude_body',
    'custom-include-headers': 'include_headers',
});

/** A key ID that names no stored key. The server sends no key for it, while a request without an ID gets the active key. */
const UNKNOWN_KEY_ID = 'no-key';

const KEY_FAILURE = 'Could not apply profile setting secret-id.';

/**
 * @typedef {object} ServerConnection The connection of a source whose server the user sets
 * @property {string} api Main API of the source
 * @property {string} source Chat Completion source or Text Completion type
 * @property {string} key Stored key that the servers of the source share. Both KoboldCpp APIs have the same one.
 * @property {string} url Server URL
 * @property {Record<string, string>} parameters Additional Parameters by command, empty for Text Completion
 */

/** @returns {{ servers: ServerConnection[], live: ServerConnection | undefined }} The connections as they are now, and the one in use */
function readConnections() {
    const chat = (/** @type {'custom' | 'koboldcpp'} */ source, /** @type {string} */ key) => ({
        api: 'openai',
        source,
        key,
        url: oai_settings[`${source}_url`] ?? '',
        parameters: Object.fromEntries(Object.entries(PARAMETERS).map(([command, field]) => [command, oai_settings[`${source}_${field}`] ?? ''])),
    });
    const text = Object.entries(textgen_types)
        .filter(([name, type]) => SERVER_INPUTS[type] && SECRET_KEYS[name])
        .map(([name, type]) => ({ api: 'textgenerationwebui', source: type, key: SECRET_KEYS[name], url: textgenerationwebui_settings.server_urls?.[type] ?? '', parameters: {} }));
    const servers = [chat('custom', SECRET_KEYS.CUSTOM), chat('koboldcpp', SECRET_KEYS.KOBOLDCPP), ...text];
    const { mainApi } = getContext();
    const liveSource = mainApi === 'openai' ? oai_settings.chat_completion_source : textgenerationwebui_settings.type;
    return { servers, live: servers.find(server => server.api === mainApi && server.source === liveSource) };
}

/** @param {string} value Server URL as the user wrote it */
function normalizeServer(value) {
    try {
        const url = new URL(value.trim());
        if (url.hostname === 'localhost') url.hostname = '127.0.0.1';
        url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
        return url.href;
    } catch {
        return value.trim();
    }
}

const isSameServer = (/** @type {string} */ a, /** @type {string} */ b) => normalizeServer(a) === normalizeServer(b);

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

const hasStoredKey = (/** @type {string} */ key) => Boolean(secret_state[key]?.some(entry => !isNoKeyEntry(entry)));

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

/** Makes an empty key active, because no request can make a stored key inactive. */
async function activateNoKey(/** @type {string} */ key) {
    const stored = secret_state[key].find(isNoKeyEntry);
    if (stored) await rotateSecret(key, stored.id);
    else await writeSecret(key, '', NO_KEY_LABEL, { allowEmpty: true });
    // A failed rotation reports nothing, so the key state is the proof.
    if (!secret_state[key]?.some(entry => entry.active && isNoKeyEntry(entry))) throw new Error(KEY_FAILURE);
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
}

// The notice asks for an Update, which records the choice. A new name or folder is an update too, and leaves it open.
eventSource.on(event_types.CONNECTION_PROFILE_UPDATED, (/** @type {object} */ _before, /** @type {object} */ after) => {
    if (notices.has(after.id) && notices.get(after.id).content !== describeAppliedContent(after)) closeNotice(after.id);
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
        key === 'missing' && t`No API key was sent to this server. If it needs one, please choose it and press Update`,
        key === 'deleted' && t`The API key of this profile was deleted, so no key is sent. Please choose another one, and press Update`,
        // Update saves into the selected profile, which is another one.
        key === 'request' && t`No API key was sent to this server. If it needs one, please switch to this profile, choose the key and press Update`,
        parameters && t`The Additional Parameters of the previous server were removed. Please set them and press Update if this server needs them`,
    ].filter(Boolean);
    if (!lines.length) return;
    closeNotice(profile.id);
    const message = document.createElement('div');
    message.append(...lines.map(createText));
    const toast = toastr.warning(message, createText(profile.name ?? ''), { timeOut: 0, extendedTimeOut: 0, escapeHtml: false });
    notices.set(profile.id, { toast, content: describeAppliedContent(profile) });
}

/**
 * Follows one apply of a connection profile. Call it before the commands of the profile run.
 */
export function followProfileCredentials() {
    const before = readConnections();
    const endpointBefore = selected_custom_endpoint_preset?.name;
    /** @type {DroppedCredentials} */
    const dropped = { key: null, parameters: false };
    let keyId = '';
    let namesEndpoint = false;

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
         * @returns {string | undefined} Undefined when the live value is for the server of the profile
         */
        replaceParameter(profile, command, preset) {
            const field = PARAMETERS[command];
            if (!field) return undefined;
            const { live } = readConnections();
            const value = live?.parameters[command];
            if (!value) return undefined;
            // The profile selects an endpoint profile by its name or by its key. One that stores no value leaves the live one.
            const selectsEndpoint = live.source === 'custom' && (namesEndpoint || selected_custom_endpoint_preset?.name !== endpointBefore);
            if (selectsEndpoint && selected_custom_endpoint_preset?.[`custom_${field}`] !== undefined) return undefined;
            // An unbound preset does not change the live value.
            if (storesParameter(preset, live.source, field, live.url) && preset[`${live.source}_${field}`] === value) return undefined;
            const previous = before.servers.find(server => server.api === live.api && server.source === live.source);
            if (isSameServer(previous.url, live.url)) return previous.parameters[command] === value ? undefined : previous.parameters[command];
            // A profile from SillyTavern can record all three in `additional-parameters`, and that command runs later.
            if (profile['additional-parameters'] === undefined) dropped.parameters = true;
            return '';
        },

        /**
         * Does the same for a connection that `resolveLegacyCustomConnection()` built from the live one.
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
            // A managed Custom connection names its key, or none, in each request.
            if (!live || live.source === 'custom' && oai_settings.custom_provider_state?.active || profile.exclude?.includes('secret-id')) return null;
            if (live.source === 'custom' && namesEndpoint && selected_custom_endpoint_preset?.secretId) return null;
            const isActive = () => secret_state[live.key]?.some(entry => entry.active && entry.id === keyId);
            if (keyId) {
                return isActive() ? null : readSecretState().then(() => {
                    if (!isActive()) throw new Error(KEY_FAILURE);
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
            dropped.key ??= 'missing';
            return activateNoKey(live.key);
        },

        /**
         * Tells the user what the server of the profile does not get. Call it once the profile is applied. The notice of the profile that was
         * switched to before goes, and the one of the same profile stays, because applying it again records nothing.
         * @param {object} profile Connection profile
         */
        notify(profile) {
            if (appliedId !== profile.id) closeNotice(appliedId);
            appliedId = profile.id;
            showNotice(profile, dropped);
        },
    };
}

/**
 * Replaces each Additional Parameter that a profile does not record and that is for another server.
 * @param {import('../../custom-providers.js').CustomConnectionSnapshot} resolved Result of `resolveLegacyCustomConnection()`, changed in place
 * @param {object} profile Connection profile
 * @param {object} preset Preset of the profile
 * @returns {boolean} Whether a value of another server was emptied
 */
export function replaceResolvedParameters(resolved, profile, preset) {
    const state = oai_settings.custom_provider_state;
    const live = state?.active?.provider ? state.manual?.settings : oai_settings;
    const url = resolved.settings.custom_url;
    const keepsLive = isSameServer(live?.custom_url ?? '', url);
    const appliedPreset = profile.exclude?.includes('preset') ? null : preset;
    let emptied = false;
    for (const [command, field] of Object.entries(PARAMETERS)) {
        const setting = `custom_${field}`;
        if (profile[command] !== undefined || profile.exclude?.includes(command) || storesParameter(appliedPreset, 'custom', field, url)) continue;
        const value = keepsLive ? live[setting] ?? '' : '';
        if (resolved.settings[setting] && !keepsLive) emptied = true;
        resolved.settings[setting] = value;
    }
    return emptied;
}

/**
 * Gets the server, the key and the Additional Parameters for a request that uses a profile without a switch to it. They are read in one step,
 * so that a switch that starts while the request is built does not change the key.
 * @param {object} profile Connection profile
 * @param {{ selected: string, source?: string, type?: string }} api Entry of the profile's API in `CONNECT_API_MAP`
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
    const ownKey = own['secret-id'] || endpoint?.secretId;
    const stored = secret_state[server.key];
    const keepsActiveKey = own.exclude?.includes('secret-id') || belongsTo(connections, server.key, requestUrl) || !hasStoredKey(server.key);
    const secretId = ownKey || (keepsActiveKey ? stored?.find(entry => entry.active)?.id : UNKNOWN_KEY_ID);
    const isDeleted = ownKey && stored !== undefined && !stored?.some(entry => entry.id === ownKey);
    if ((isDeleted || secretId === UNKNOWN_KEY_ID) && !reported.has(profile.id)) {
        reported.add(profile.id);
        showNotice(profile, { key: 'request', parameters: false });
    }

    /** @type {Record<string, string>} */
    const parameters = {};
    const keepsLive = isSameServer(server.url, requestUrl);
    for (const [command, value] of Object.entries(server.parameters)) {
        const field = PARAMETERS[command];
        if (own[command] !== undefined || storesParameter(preset, server.source, field, requestUrl)) continue;
        if (!keepsLive && !own.exclude?.includes(command)) parameters[`custom_${field}`] = '';
        else if (preset?.[`${server.source}_${field}`] !== undefined) parameters[`custom_${field}`] = value;
    }
    return { url: requestUrl, secretId, model: own.model, parameters };
}
