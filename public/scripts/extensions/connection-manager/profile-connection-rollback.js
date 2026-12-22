import { oai_settings, restoreCustomEndpointPresetSelection, selected_custom_endpoint_preset, settingsToUpdate } from '../../openai.js';
import { SECRET_KEYS, resolveSecretKey, rotateSecret, secret_state } from '../../secrets.js';
import { SERVER_INPUTS, textgen_types, textgenerationwebui_settings } from '../../textgen-settings.js';

// The rollback of a failed or superseded profile apply restores the Chat Completion settings fields. Profile commands also
// change the server's active key, the selected Custom endpoint profile and the Text Completion server URLs, and a server URL
// that comes back without its key sends one server's key to the other server.

/** How long a rollback waits for a key command that a superseded apply left running. A local key rotation takes far less. */
const KEY_COMMAND_TIMEOUT = 10_000;

/**
 * @param {unknown} entries Stored values of one secret key
 * @returns {string|null} ID of the active value
 */
function activeKeyId(entries) {
    return Array.isArray(entries) ? entries.find(entry => entry.active)?.id ?? null : null;
}

/**
 * Records the connection state that profile commands change outside the Chat Completion settings fields.
 * Call it before the commands of a profile run.
 */
export function captureProfileConnection() {
    const activeKeys = Object.fromEntries(Object.entries(secret_state).map(([key, entries]) => [key, activeKeyId(entries)]));
    const endpoint = selected_custom_endpoint_preset;
    const serverUrls = structuredClone(textgenerationwebui_settings.server_urls ?? {});
    const changedKeys = new Set();
    let keyCommand = Promise.resolve(true);
    let staleKeys = [];

    return {
        /**
         * Notes a command that can change an active key, as it starts.
         * @param {string} command `secret-id` or `custom-endpoint-profile`
         * @param {unknown} result Result or promise of the command
         */
        noteKeyCommand(command, result) {
            const key = command === 'custom-endpoint-profile' ? SECRET_KEYS.CUSTOM : resolveSecretKey();
            if (key) changedKeys.add(key);
            keyCommand = Promise.resolve(result).then(() => true, () => true);
        },

        /**
         * Puts the Text Completion server URLs and the active keys back, and starts no reconnect of its own. Run it inside a Custom
         * connection transition: rotateSecret() changes the main API, and the transition holds back the Chat Completion reconnect
         * of that change until the rest of the connection is back too.
         * @returns {Promise<boolean>} False when a key stays changed
         */
        async restoreKeys() {
            for (const [type, selector] of Object.entries(SERVER_INPUTS)) {
                if (textgenerationwebui_settings.server_urls[type] === serverUrls[type]) continue;
                if (serverUrls[type] === undefined) delete textgenerationwebui_settings.server_urls[type];
                else textgenerationwebui_settings.server_urls[type] = serverUrls[type];
                $(selector).val(serverUrls[type] ?? '');
            }
            // A superseded apply stops waiting for its command, but the command keeps running and can still rotate a key.
            let timer;
            const settled = await Promise.race([keyCommand, new Promise(resolve => timer = setTimeout(resolve, KEY_COMMAND_TIMEOUT, false))]);
            clearTimeout(timer);
            if (!settled) {
                staleKeys = [...changedKeys];
                return false;
            }
            for (const key of changedKeys) {
                const id = activeKeys[key] ?? null;
                if (activeKeyId(secret_state[key]) === id) continue;
                // No request can make a key inactive again, so a key that had no active value before stays changed.
                if (id !== null) await rotateSecret(key, id);
                // rotateSecret() reports no failure. The key state that it reads back is the proof.
                if (activeKeyId(secret_state[key]) !== id) {
                    staleKeys = [key];
                    return false;
                }
            }
            return true;
        },

        /** Selects the Custom endpoint profile of the restored URL again, without a key rotation or a key write. */
        restoreEndpoint() {
            if (selected_custom_endpoint_preset !== endpoint) restoreCustomEndpointPresetSelection(endpoint);
        },

        /**
         * After a key stayed changed, clears the URL of each source that would send that key without naming its ID, so that no
         * request, a background one included, takes the restored address with the wrong key. Run it after the rest of the rollback.
         */
        clearUnpinnedUrls() {
            const clear = field => {
                oai_settings[field] = '';
                $(settingsToUpdate[field][0]).val('');
            };
            for (const key of staleKeys) {
                if (key === SECRET_KEYS.CUSTOM && !oai_settings.custom_provider_state?.active && !selected_custom_endpoint_preset?.secretId) clear('custom_url');
                if (key === SECRET_KEYS.KOBOLDCPP) clear('koboldcpp_url');
                for (const [name, type] of Object.entries(textgen_types)) {
                    if (SECRET_KEYS[name] !== key || !SERVER_INPUTS[type]) continue;
                    textgenerationwebui_settings.server_urls[type] = '';
                    $(SERVER_INPUTS[type]).val('');
                }
            }
        },
    };
}
