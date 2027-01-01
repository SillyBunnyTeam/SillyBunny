import { eventSource, event_types, main_api, stopGeneration } from '../../../script.js';
import { yaml } from '../../../lib.js';
import { renderExtensionTemplateAsync } from '../../extensions.js';
import { POPUP_RESULT, POPUP_TYPE, Popup } from '../../popup.js';
import { t } from '../../i18n.js';

const path = 'prompt-inspector';

if (!('GENERATE_AFTER_COMBINE_PROMPTS' in event_types) || !('CHAT_COMPLETION_PROMPT_READY' in event_types)) {
    toastr.error(t`Update SillyBunny to the latest version`, t`Prompt Inspector could not start`);
    throw new Error('Events not found.');
}

function isChatCompletion() {
    return main_api === 'openai';
}

function addLaunchButton() {
    const enabledText = t`Stop Inspecting`;
    const disabledText = t`Inspect Prompts`;
    const enabledIcon = 'fa-solid fa-bug-slash';
    const disabledIcon = 'fa-solid fa-bug';

    const getIcon = () => inspectEnabled ? enabledIcon : disabledIcon;
    const getText = () => inspectEnabled ? enabledText : disabledText;

    const launchButton = document.createElement('div');
    launchButton.id = 'inspectNextPromptButton';
    launchButton.classList.add('list-group-item', 'flex-container', 'flexGap5', 'interactable');
    launchButton.tabIndex = 0;
    launchButton.title = t`Toggle Prompt Inspection`;
    const icon = document.createElement('i');
    icon.className = getIcon();
    launchButton.appendChild(icon);
    const textSpan = document.createElement('span');
    textSpan.textContent = getText();
    launchButton.appendChild(textSpan);

    const extensionsMenu = document.getElementById('prompt_inspector_wand_container') ?? document.getElementById('extensionsMenu');

    if (!extensionsMenu) {
        throw new Error('Could not find the extensions menu');
    }

    // SillyBunny: the menu entry above is the control, so the container that holds it takes no tab stop of its own.
    extensionsMenu.appendChild(launchButton);
    launchButton.addEventListener('click', () => {
        toggleInspectNext();
        textSpan.textContent = getText();
        icon.className = getIcon();
    });
}

let inspectEnabled = safeGetLocalStorageItem('promptInspectorEnabled') === 'true' || false;
let inspectFormat = safeGetLocalStorageItem('promptInspectorFormat') || 'json';

function safeGetLocalStorageItem(key) {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function safeSetLocalStorageItem(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Ignore storage write failures in Safari Private Browsing.
    }
}

function toggleInspectNext() {
    inspectEnabled = !inspectEnabled;
    toastr.info(`Prompt inspection is now ${inspectEnabled ? 'enabled' : 'disabled'}`);
    safeSetLocalStorageItem('promptInspectorEnabled', String(inspectEnabled));
}

eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, async (data) => {
    if (!inspectEnabled) {
        return;
    }

    if (data.dryRun) {
        console.debug('Prompt Inspector: Skipping dry run prompt');
        return;
    }

    if (!isChatCompletion()) {
        console.debug('Prompt Inspector: Not a chat completion prompt');
        return;
    }

    const promptJson = JSON.stringify(data.chat, null, 4);
    const result = await showPromptInspector(promptJson);

    if (result === promptJson) {
        console.debug('Prompt Inspector: No changes');
        return;
    }

    try {
        const chat = JSON.parse(result);

        // Chat is passed by reference, so we can modify it directly
        if (Array.isArray(chat) && Array.isArray(data.chat)) {
            data.chat.splice(0, data.chat.length, ...chat);
            data.chatChanged = true;
        }

        console.debug('Prompt Inspector: Prompt updated');
    } catch (e) {
        console.error('Prompt Inspector: Invalid JSON');
        toastr.error('Invalid JSON');
    }
});

eventSource.on(event_types.GENERATE_AFTER_COMBINE_PROMPTS, async (data) => {
    if (!inspectEnabled) {
        return;
    }

    if (data.dryRun) {
        console.debug('Prompt Inspector: Skipping dry run prompt');
        return;
    }

    if (isChatCompletion()) {
        console.debug('Prompt Inspector: Skipping chat completion prompt');
        return;
    }

    const result = await showPromptInspector(data.prompt);

    if (result === data.prompt) {
        console.debug('Prompt Inspector: No changes');
        return;
    }

    data.prompt = result;
    console.debug('Prompt Inspector: Prompt updated');
});

function jsonToYaml(json) {
    try {
        const obj = JSON.parse(json);
        return yaml.stringify(obj, { lineWidth: 0 });
    } catch (e) {
        console.error('Prompt Inspector: Failed to convert JSON to YAML', e);
        toastr.error('Failed to convert JSON to YAML');
        throw e;
    }
}

function yamlToJson(yamlText) {
    try {
        const obj = yaml.parse(yamlText);
        return JSON.stringify(obj, null, 4);
    } catch (e) {
        console.error('Prompt Inspector: Failed to convert YAML to JSON', e);
        toastr.error('Failed to convert YAML to JSON');
        throw e;
    }
}

/**
 * Shows a prompt inspector popup.
 * @param {string} input Initial prompt JSON
 * @returns {Promise<string>} Updated prompt JSON
 */
async function showPromptInspector(input) {
    const template = $(await renderExtensionTemplateAsync(path, 'template'));
    const prompt = template.find('#inspectPrompt');
    prompt.val(isChatCompletion() && inspectFormat === 'yaml' ? jsonToYaml(input) : input);

    const formatSelect = template.find('#inspectPromptFormat');
    formatSelect.val(inspectFormat);
    formatSelect.toggle(isChatCompletion());
    formatSelect.on('change', () => {
        inspectFormat = formatSelect.val();
        safeSetLocalStorageItem('promptInspectorFormat', inspectFormat);

        const currentValue = prompt.val();
        prompt.val(inspectFormat === 'yaml' ? jsonToYaml(currentValue) : yamlToJson(currentValue));
    });

    /** @type {import('../../popup.js').CustomPopupButton} */
    const customButton = {
        text: 'Cancel Generation',
        result: POPUP_RESULT.CANCELLED,
        appendAtEnd: true,
        action: async () => {
            await stopGeneration();
            await popup.complete(POPUP_RESULT.CANCELLED);
        },
    };
    // SillyBunny: the prompt textarea owns scrolling in its shared Window frame.
    const popup = new Popup(template, POPUP_TYPE.CONFIRM, '', { wide: true, large: true, tier: 'window', okButton: 'Save Changes', cancelButton: 'Discard Changes', customButtons: [customButton] });
    popup.dlg.classList.add('sb-prompt-inspector-window');
    // SillyBunny: the prompt text is a document, so its Window body uses the View surface.
    popup.dlg.classList.add('sb-document');
    const result = await popup.show();

    // If the user cancels, return the original input
    if (!result) {
        return input;
    }

    const output = prompt.val();
    if (isChatCompletion() && inspectFormat === 'yaml') {
        return String(yamlToJson(output));
    }

    return String(output);
}

export function init() {
    addLaunchButton();
}
