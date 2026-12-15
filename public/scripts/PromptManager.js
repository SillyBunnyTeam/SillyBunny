'use strict';

import { DOMPurify } from '../lib.js';

import { event_types, eventSource, is_send_press, main_api, saveSettingsDebounced, substituteParams } from '../script.js';
import { is_group_generating } from './group-chats.js';
import { getCurrentOpenAIPresetPromptOrder, Message, TokenHandler } from './openai.js';
import { power_user } from './power-user.js';
import { debounce, waitUntilCondition, escapeHtml, uuidv4 } from './utils.js';
import { debounce_timeout } from './constants.js';
import { renderTemplateAsync } from './templates.js';
import { Popup, POPUP_RESULT } from './popup.js';
import { t } from './i18n.js';
import { isMobile } from './RossAscends-mods.js';
import { accountStorage } from './util/AccountStorage.js';
import { createCommentOnlyContentCheck, getPromptDisplayTokenCounts, getPromptSourceTokenCounts, getRuntimePreparedPromptContent, mergePromptTokenCounts } from './prompt-token-counts.js';
import { RUNTIME_AGENTS_IDENTIFIER, resolveInChatAgentTokenUsage } from './in-chat-agent-inspection.js';
// SillyBunny: keep prompt lifecycle, marker preview, order, and variable cleanup helpers in one eager module.
import {
    clearPromptSetVariables,
    getRenderedMarkerPrompt,
    reorderPromptOrder,
    resolvePromptManagerRenderState,
    resolvePromptManagerScrollRestore,
} from './prompt-manager-lifecycle/index.js';
// SillyBunny: clear persisted prompt variables when a prompt is disabled.
import { deleteGlobalVariable, deleteLocalVariable } from './variables.js';
// SillyBunny: avoid auto-focusing prompt textareas on touch devices when opening the editor pane.
import { shouldSkipAutoFocus } from './sillybunny-editor/touch-focus.js';

function debouncePromise(func, delay) {
    let timeoutId;

    return (...args) => {
        clearTimeout(timeoutId);

        return new Promise((resolve) => {
            timeoutId = setTimeout(() => {
                const result = func(...args);
                resolve(result);
            }, delay);
        });
    };
}

const DEFAULT_DEPTH = 4;
const DEFAULT_ORDER = 100;
const PROMPT_MANAGER_DESKTOP_SPLIT_QUERY = '(min-width: 961px)';

/**
 * @enum {number}
 */
export const INJECTION_POSITION = {
    RELATIVE: 0,
    ABSOLUTE: 1,
};

/**
 * Register migrations for the prompt manager when settings are loaded or an Open AI preset is loaded.
 */
const registerPromptManagerMigration = () => {
    const migrate = (settings, savePreset = null, presetName = null) => {
        if ('Default' === presetName) return;

        if (settings.main_prompt || settings.nsfw_prompt || settings.jailbreak_prompt) {
            console.log('Running prompt manager configuration migration');
            if (settings.prompts === undefined || settings.prompts.length === 0) settings.prompts = structuredClone(chatCompletionDefaultPrompts.prompts);

            const findPrompt = (identifier) => settings.prompts.find(prompt => identifier === prompt.identifier);
            if (settings.main_prompt) {
                findPrompt('main').content = settings.main_prompt;
                delete settings.main_prompt;
            }

            if (settings.nsfw_prompt) {
                findPrompt('nsfw').content = settings.nsfw_prompt;
                delete settings.nsfw_prompt;
            }

            if (settings.jailbreak_prompt) {
                findPrompt('jailbreak').content = settings.jailbreak_prompt;
                delete settings.jailbreak_prompt;
            }

            if (savePreset && presetName) savePreset(presetName, settings, false);
        }
    };

    eventSource.on(event_types.SETTINGS_LOADED_BEFORE, settings => migrate(settings));
    eventSource.on(event_types.OAI_PRESET_CHANGED_BEFORE, event => migrate(event.preset, event.savePreset, event.presetName));
};

/**
 * Represents a prompt.
 */
class Prompt {
    /**
     * Indicates if the prompt is enabled.
     * @type {boolean}
     */
    enabled;

    /**
     * Unique identifier for the prompt.
     * @type {string}
     */
    identifier;

    /**
     * Role of the prompt, e.g., 'system', 'user', etc.
     * @type {string}
     */
    role;

    /**
     * Content of the prompt.
     * @type {string}
     */
    content;

    /**
     * Display name of the prompt.
     * @type {string}
     */
    name;

    /**
     * Indicates if the prompt is a system prompt.
     * @type {boolean}
     */
    system_prompt;

    /**
     * Position of the prompt in the prompt list.
     * @type {string|number}
     */
    position;

    /**
     * Inject position of the prompt (relative = 0 or in-chat = 1)
     * @type {number}
     */
    injection_position;

    /**
     * Depth of the prompt in the chat.
     * @type {number}
     */
    injection_depth;

    /**
     * Order of the prompt in the chat.
     * @type {number}
     */
    injection_order;

    /**
     * Indicates if the prompt should not be overridden.
     * @type {boolean}
     */
    forbid_overrides;

    /**
     * Prompt is added by an extension.
     * @type {boolean}
     */
    extension;

    /**
     * A list of generation type triggers for the prompt injection.
     * @type {string[]}
     */
    injection_trigger;

    /**
     * Indicates if the prompt is a marker prompt.
     * @type {boolean}
     */
    marker;

    /**
     * Create a new Prompt instance.
     *
     * @param {Object} [param0] - Object containing the properties of the prompt.
     * @param {string} [param0.identifier] - The unique identifier of the prompt.
     * @param {string} [param0.role] - The role associated with the prompt.
     * @param {string} [param0.content] - The content of the prompt.
     * @param {string} [param0.name] - The name of the prompt.
     * @param {boolean} [param0.system_prompt] - Indicates if the prompt is a system prompt.
     * @param {string|number} [param0.position] - The position of the prompt in the prompt list.
     * @param {number} [param0.injection_position] - The insert position of the prompt.
     * @param {number} [param0.injection_depth] - The depth of the prompt in the chat.
     * @param {number} [param0.injection_order] - The order of the prompt in the chat.
     * @param {string[]} [param0.injection_trigger] - The generation type trigger for the prompt injection.
     * @param {boolean} [param0.forbid_overrides] - Indicates if the prompt should not be overridden.
     * @param {boolean} [param0.extension] - Prompt is added by an extension.
     */
    constructor({ identifier, role, content, name, system_prompt, position, injection_depth, injection_position, forbid_overrides, extension, injection_order, injection_trigger } = {}) {
        this.identifier = identifier;
        this.role = role;
        this.content = content;
        this.name = name;
        this.system_prompt = system_prompt;
        this.position = position;
        this.injection_depth = injection_depth;
        this.injection_position = injection_position;
        this.forbid_overrides = forbid_overrides;
        this.extension = extension ?? false;
        this.injection_order = injection_order ?? DEFAULT_ORDER;
        this.injection_trigger = injection_trigger ?? [];
    }
}

/**
 * Representing a collection of prompts.
 */
export class PromptCollection {
    /**
     * List of Prompts in the collection.
     * @type {Prompt[]}
     */
    collection = [];

    /**
     * List of identifiers of prompts that have been overridden.
     * @type {string[]}
     */
    overriddenPrompts = [];

    /**
     * Create a new PromptCollection instance.
     *
     * @param {...Prompt} prompts - An array of Prompt instances.
     */
    constructor(...prompts) {
        this.add(...prompts);
    }

    /**
     * Checks if the provided instances are of the Prompt class.
     *
     * @param {...Prompt} prompts - Instances to check.
     * @throws Will throw an error if one or more instances are not of the Prompt class.
     */
    checkPromptInstance(...prompts) {
        for (let prompt of prompts) {
            if (!(prompt instanceof Prompt)) {
                throw new Error('Only Prompt instances can be added to PromptCollection');
            }
        }
    }

    /**
     * Adds new Prompt instances to the collection.
     *
     * @param {...Prompt} prompts - An array of Prompt instances.
     */
    add(...prompts) {
        this.checkPromptInstance(...prompts);
        this.collection.push(...prompts);
    }

    /**
     * Sets a Prompt instance at a specific position in the collection.
     *
     * @param {Prompt} prompt - The Prompt instance to set.
     * @param {number} position - The position in the collection to set the Prompt instance.
     */
    set(prompt, position) {
        this.checkPromptInstance(prompt);
        this.collection[position] = prompt;
    }

    /**
     * Retrieves a Prompt instance from the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to retrieve.
     * @returns {Prompt} The Prompt instance with the provided identifier, or undefined if not found.
     */
    get(identifier) {
        return this.collection.find(prompt => prompt.identifier === identifier);
    }

    /**
     * Retrieves the index of a Prompt instance in the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to find.
     * @returns {number} The index of the Prompt instance in the collection, or -1 if not found.
     */
    index(identifier) {
        return this.collection.findIndex(prompt => prompt.identifier === identifier);
    }

    /**
     * Checks if a Prompt instance exists in the collection by its identifier.
     *
     * @param {string} identifier - The identifier of the Prompt instance to check.
     * @returns {boolean} true if the Prompt instance exists in the collection, false otherwise.
     */
    has(identifier) {
        return this.index(identifier) !== -1;
    }

    /**
     * Overrides a prompt at a specific position in the collection.
     *
     * @param {Prompt} prompt - The Prompt instance to override.
     * @param {number} position - The position in the collection to override the Prompt instance.
     */
    override(prompt, position) {
        this.set(prompt, position);
        this.overriddenPrompts.push(prompt.identifier);
    }
}

class PromptManager {
    get promptSources() {
        return {
            charDescription: t`Character Description`,
            charPersonality: t`Character Personality`,
            scenario: t`Character Scenario`,
            personaDescription: t`Persona Description`,
            worldInfoBefore: t`World Info (↑Char)`,
            worldInfoAfter: t`World Info (↓Char)`,
        };
    }

    constructor() {
        this.systemPrompts = [
            'main',
            'nsfw',
            'jailbreak',
            'enhanceDefinitions',
        ];

        this.overridablePrompts = [
            'main',
            'jailbreak',
        ];

        this.overriddenPrompts = [];

        this.configuration = {
            version: 1,
            prefix: '',
            containerIdentifier: '',
            listIdentifier: '',
            listItemTemplateIdentifier: '',
            toggleDisabled: [],
            promptOrder: {
                strategy: 'global',
                dummyId: 100000,
            },
            sortableDelay: 30,
            warningTokenThreshold: 1500,
            dangerTokenThreshold: 500,
            defaultPrompts: {
                main: '',
                nsfw: '',
                jailbreak: '',
                enhanceDefinitions: '',
            },
        };

        // Chatcompletion configuration object
        this.serviceSettings = null;

        // DOM element containing the prompt manager
        this.containerElement = null;

        // DOM element containing the prompt list
        this.listElement = null;

        // Currently selected character
        this.activeCharacter = null;

        // Message collection of the most recent chatcompletion
        this.messages = null;

        // Detached, inspection-only In-Chat Agent messages from the latest prompt assembly.
        this.runtimeAgentMessages = null;

        // The current token handler instance
        this.tokenHandler = null;

        // Token usage of last dry run
        this.tokenUsage = 0;

        // Prompt row token counts of last dry run/live generation.
        this.promptTokenCounts = {};

        // Prompt content as prepared by the last dry run/live generation, keyed by identifier,
        // and the activeCharacter object it was prepared for. Selection handlers replace that
        // object, so a character or group switch invalidates the reuse.
        this.runtimePreparedPromptContent = new Map();
        this.runtimePreparedPromptCharacter = null;

        this.startCommentOnlySourcePass = createCommentOnlyContentCheck();

        // One-shot scroll restore captured before save-time layout changes.
        this.pendingPromptManagerScrollPosition = null;

        // Prompt row token counts calculated from enabled preset prompt source text.
        this.sourcePromptTokenCounts = {};
        this.sourcePromptTokenUsage = 0;

        // Monotonic render token used to discard stale async renders.
        this.renderRequestId = 0;

        // Error state, contains error message.
        this.error = null;

        // Currently selected prompt shown in the editor pane.
        this.selectedPromptId = null;

        // Active editor pane area (`edit` / `inspect` / `preview`) when visible.
        this.activePopupArea = '';

        // Prompt preview update state.
        this.previewUpdateDebounced = null;
        this.previewTokenCountRequest = 0;

        // Original popup position before the desktop editor host moves it inline.
        this.popupOriginalParent = null;
        this.popupOriginalNextSibling = null;

        // Media query controlling the desktop split layout.
        this.desktopSplitMediaQuery = window.matchMedia(PROMPT_MANAGER_DESKTOP_SPLIT_QUERY);
        this.handleDesktopSplitChange = () => {
            this.syncPopupPlacement();
            this.syncEditorPaneState();
            this.syncListSelection();
        };

        /** Dry-run for generate, must return a promise  */
        this.tryGenerate = async () => { };
        // SillyBunny: defer closed-tab dry-run renders, deduplicate generation waiters, track popup timers, and reuse one bound handler for injection position changes.
        this.pendingDeferredRender = null;
        this.pendingGenerationWait = null;
        this.pendingWaitRenderRequest = null;
        this.popupFocusTimerId = null;
        this.popupScrollResetTimerId = null;
        this.boundHandleInjectionPositionChange = (e) => this.handleInjectionPositionChange(e);
        this.deferredRenderTabListenerBound = false;
        this.forcingDeferredRender = false;

        /** Called to persist the configuration, must return a promise */
        this.saveServiceSettings = () => { return Promise.resolve(); };

        /** Toggle prompt button click */
        this.handleToggle = () => { };

        /** Prompt name click */
        this.handleInspect = () => { };

        /** Edit prompt button click */
        this.handleEdit = () => { };

        /** Prompt row click */
        this.handlePromptRowClick = () => { };

        /** Prompt editor tab click */
        this.handlePromptEditorTabClick = () => { };

        /** Detach prompt button click */
        this.handleDetach = () => { };

        /** Save prompt button click */
        this.handleSavePrompt = () => { };

        /** Reset prompt button click */
        this.handleResetPrompt = () => { };

        /** New prompt button click */
        this.handleNewPrompt = () => { };

        /** Delete prompt button click */
        this.handleDeletePrompt = () => { };

        /** Append prompt button click */
        this.handleAppendPrompt = () => { };

        /** Import button click */
        this.handleImport = () => { };

        /** Full export click */
        this.handleFullExport = () => { };

        /** Character export click */
        this.handleCharacterExport = () => { };

        /** Character reset button click*/
        this.handleCharacterReset = () => { };

        /** Debounced version of render */
        this.renderDebounced = debounce(this.render.bind(this), debounce_timeout.relaxed);
    }

    getDrawerStorageKey() {
        const scope = String(this.configuration.containerIdentifier || this.configuration.prefix || 'default').trim() || 'default';
        return `PromptManager_DrawerExpanded_${scope}`;
    }

    getStoredDrawerExpanded() {
        const storedValue = accountStorage.getItem(this.getDrawerStorageKey());
        return storedValue === null ? false : storedValue === 'true';
    }

    setStoredDrawerExpanded(expanded) {
        accountStorage.setItem(this.getDrawerStorageKey(), String(Boolean(expanded)));
    }

    applyDrawerExpandedState(drawer, expanded) {
        if (!(drawer instanceof HTMLElement)) {
            return;
        }

        const icon = drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');
        const content = drawer.querySelector(':scope > .inline-drawer-content');

        if (!(icon instanceof HTMLElement) || !(content instanceof HTMLElement)) {
            return;
        }

        icon.classList.toggle('down', !expanded);
        icon.classList.toggle('fa-circle-chevron-down', !expanded);
        icon.classList.toggle('up', expanded);
        icon.classList.toggle('fa-circle-chevron-up', expanded);
        content.style.display = expanded ? 'block' : 'none';
    }

    getPromptManagerDrawer() {
        return this.containerElement?.querySelector(`#${this.configuration.prefix}prompt_manager_drawer`) ?? null;
    }

    getDrawerExpandedState(drawer = this.getPromptManagerDrawer()) {
        if (!(drawer instanceof HTMLElement)) {
            return this.getStoredDrawerExpanded();
        }

        const icon = drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');
        const content = drawer.querySelector(':scope > .inline-drawer-content');

        if (icon instanceof HTMLElement) {
            return icon.classList.contains('up');
        }

        if (content instanceof HTMLElement) {
            return getComputedStyle(content).display !== 'none';
        }

        return this.getStoredDrawerExpanded();
    }

    bindDrawerPersistence() {
        const drawer = this.getPromptManagerDrawer();
        if (!(drawer instanceof HTMLElement)) {
            return;
        }

        this.applyDrawerExpandedState(drawer, this.getStoredDrawerExpanded());

        drawer.addEventListener('inline-drawer-toggle', () => {
            const icon = drawer.querySelector(':scope > .inline-drawer-header .inline-drawer-icon');
            if (!(icon instanceof HTMLElement)) {
                return;
            }

            this.setStoredDrawerExpanded(icon.classList.contains('up'));
        });
    }

    getPopupElement() {
        return document.getElementById(this.configuration.prefix + 'prompt_manager_popup');
    }

    getEditorHost() {
        return this.containerElement?.querySelector(`.${this.configuration.prefix}prompt_manager_editor_host`) ?? null;
    }

    capturePopupOrigin() {
        const popup = this.getPopupElement();

        if (!(popup instanceof HTMLElement) || this.popupOriginalParent instanceof HTMLElement) {
            return;
        }

        this.popupOriginalParent = popup.parentElement;
        this.popupOriginalNextSibling = popup.nextSibling;
    }

    restorePopupToOrigin() {
        const popup = this.getPopupElement();

        if (!(popup instanceof HTMLElement) || !(this.popupOriginalParent instanceof HTMLElement) || popup.parentElement === this.popupOriginalParent) {
            return;
        }

        if (this.popupOriginalNextSibling && this.popupOriginalNextSibling.parentNode === this.popupOriginalParent) {
            this.popupOriginalParent.insertBefore(popup, this.popupOriginalNextSibling);
        } else {
            this.popupOriginalParent.appendChild(popup);
        }
    }

    isDesktopSplitLayout() {
        return this.desktopSplitMediaQuery.matches && this.getEditorHost() instanceof HTMLElement;
    }

    syncPopupPlacement() {
        this.capturePopupOrigin();

        const popup = this.getPopupElement();
        const host = this.getEditorHost();

        if (!(popup instanceof HTMLElement)) {
            return;
        }

        if (this.isDesktopSplitLayout() && host instanceof HTMLElement) {
            if (popup.parentElement !== host) {
                host.appendChild(popup);
            }
            return;
        }

        this.restorePopupToOrigin();
    }

    syncEditorPaneState() {
        const isEditorVisible = this.isDesktopSplitLayout()
            && this.isPopupVisible()
            && Boolean(this.activePopupArea);

        this.containerElement?.classList.toggle(`${this.configuration.prefix}prompt_manager_has_editor`, isEditorVisible);
    }

    isPopupVisible() {
        const popup = this.getPopupElement();
        return popup instanceof HTMLElement && popup.style.display !== 'none';
    }

    syncListSelection() {
        const selectedClass = `${this.configuration.prefix}prompt_manager_prompt_selected`;
        const selectedPromptId = this.selectedPromptId;
        const isSelectionVisible = Boolean(selectedPromptId) && Boolean(this.activePopupArea) && this.isPopupVisible();

        this.listElement?.querySelectorAll(`.${this.configuration.prefix}prompt_manager_prompt`).forEach((element) => {
            if (!(element instanceof HTMLElement)) {
                return;
            }

            element.classList.toggle(selectedClass, isSelectionVisible && element.dataset.pmIdentifier === selectedPromptId);
        });
    }


    /**
     * Initializes the PromptManager with provided configuration and service settings.
     *
     * Sets up various handlers for user interactions, event listeners and initial rendering of prompts.
     * It is also responsible for preparing prompt edit form buttons, managing popup form close and clear actions.
     *
     * @param {Object} moduleConfiguration - Configuration object for the PromptManager.
     * @param {Object} serviceSettings - Service settings object for the PromptManager.
     */
    init(moduleConfiguration, serviceSettings) {
        this.configuration = Object.assign(this.configuration, moduleConfiguration);
        this.tokenHandler = this.tokenHandler || new TokenHandler(() => { throw new Error('Token handler not set'); });
        this.serviceSettings = serviceSettings;
        this.containerElement = document.getElementById(this.configuration.containerIdentifier);
        this.capturePopupOrigin();

        if (typeof this.desktopSplitMediaQuery.addEventListener === 'function') {
            this.desktopSplitMediaQuery.addEventListener('change', this.handleDesktopSplitChange);
        } else {
            this.desktopSplitMediaQuery.addListener(this.handleDesktopSplitChange);
        }

        if ('global' === this.configuration.promptOrder.strategy) this.activeCharacter = { id: this.configuration.promptOrder.dummyId };

        this.sanitizeServiceSettings();

        // Enable and disable prompts
        this.handleToggle = (event) => {
            event.preventDefault();
            event.stopPropagation();

            // SillyBunny: skip rows without a prompt order entry so toggling a synthetic or detached row does not throw.
            const promptID = event.target?.closest?.('.' + this.configuration.prefix + 'prompt_manager_prompt')?.dataset?.pmIdentifier;
            if (!promptID) return;
            const promptOrderEntry = this.getPromptOrderEntry(this.activeCharacter, promptID);
            if (!promptOrderEntry) return;
            const counts = this.tokenHandler.getCounts();
            const drawerExpanded = this.getDrawerExpandedState();

            counts[promptID] = null;
            promptOrderEntry.enabled = !promptOrderEntry.enabled;

            // SillyBunny: clear persisted variables owned by a prompt when it is disabled.
            if (!promptOrderEntry.enabled) {
                const prompt = this.getPromptById(promptID);

                if (prompt?.content) {
                    clearPromptSetVariables(prompt.content, { deleteLocalVariable, deleteGlobalVariable });
                }
            }

            this.setStoredDrawerExpanded(drawerExpanded);
            this.render();
            this.saveServiceSettings();
        };

        const editPromptById = (promptID) => {
            if (!promptID) return false;
            this.clearEditForm();
            this.clearInspectForm();

            const prompt = this.getPromptById(promptID);
            if (!prompt || !this.isPromptEditAllowed(prompt)) return false;

            this.selectedPromptId = promptID;
            this.activePopupArea = 'edit';

            this.loadPromptIntoEditForm(prompt);

            this.showPopup('edit');
            return true;
        };

        // Open edit form and load selected prompt
        this.handleEdit = (event) => {
            event.preventDefault();
            event.stopPropagation();

            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt')?.dataset.pmIdentifier;
            editPromptById(promptID);
        };

        this.handlePromptRowClick = (event) => {
            if (!(event.target instanceof Element) || event.defaultPrevented) return;

            const ignoredClickTarget = event.target.closest([
                '.drag-handle',
                '.prompt-manager-detach-action',
                '.prompt-manager-edit-action',
                '.prompt-manager-inspect-action',
                '.prompt-manager-toggle-action',
                '.prompt-manager-send-to-agents-action',
                'input',
                'select',
                'textarea',
                'button',
                '[contenteditable="true"]',
            ].join(','));

            if (ignoredClickTarget) return;

            const promptID = event.currentTarget?.dataset?.pmIdentifier;
            if (editPromptById(promptID)) {
                event.preventDefault();
                event.stopPropagation();
            }
        };

        // SillyBunny: the prompt editor now exposes a preview tab that needs its own
        // click handler and state sync separate from upstream edit/inspect flows.
        this.handlePromptEditorTabClick = (event) => {
            const tabName = event.currentTarget?.dataset?.tab;
            if (!['edit', 'preview'].includes(tabName)) return;

            event.preventDefault();
            this.showPopup(tabName);
        };

        // Open edit form and load selected prompt
        this.handleInspect = (event) => {
            this.clearEditForm();
            this.clearInspectForm();

            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt').dataset.pmIdentifier;
            const messages = promptID === RUNTIME_AGENTS_IDENTIFIER
                ? this.runtimeAgentMessages
                : this.messages.getItemByIdentifier(promptID);
            if (messages) {
                this.selectedPromptId = promptID;
                this.activePopupArea = 'inspect';

                this.loadMessagesIntoInspectForm(messages);

                this.showPopup('inspect');
            }
        };

        // Inspect actions are anchors without href, so they need explicit key activation.
        this.handleInspectKeydown = (event) => {
            if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return;

            event.preventDefault();
            event.stopPropagation();
            this.handleInspect(event);
        };

        // Detach selected prompt from list form and close edit form
        this.handleDetach = (event) => {
            if (null === this.activeCharacter) return;
            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt').dataset.pmIdentifier;
            const prompt = this.getPromptById(promptID);

            this.detachPrompt(prompt, this.activeCharacter);
            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            if (this.selectedPromptId === promptID) {
                this.selectedPromptId = null;
                this.activePopupArea = '';
            }
            this.render();
            this.saveServiceSettings();
        };

        // Send prompt to In-Chat Agents
        this.handleSendToAgents = (event) => {
            event.preventDefault();
            event.stopPropagation();
            const promptID = event.target.closest('.' + this.configuration.prefix + 'prompt_manager_prompt').dataset.pmIdentifier;
            const prompt = this.getPromptById(promptID);
            if (!prompt || prompt.marker) return;
            window.dispatchEvent(new CustomEvent('PromptManagerSendToAgents', { detail: { prompt } }));
        };

        // Save prompt edit form to settings and close form.
        this.handleSavePrompt = (event) => {
            // SillyBunny: the prompt editor calls this handler with a synthetic event that has only currentTarget.
            const promptId = event.currentTarget.dataset.pmPrompt;
            const prompt = this.getPromptById(promptId);
            const isDesktopSplit = this.isDesktopSplitLayout();
            this.#queuePromptManagerScrollRestore();

            if (null === prompt) {
                const newPrompt = {};
                this.updatePromptWithPromptEditForm(newPrompt);
                this.addPrompt(newPrompt, promptId);
            } else {
                this.updatePromptWithPromptEditForm(prompt);
            }

            if ('main' === promptId) this.updateQuickEdit('main', prompt);
            if ('nsfw' === promptId) this.updateQuickEdit('nsfw', prompt);
            if ('jailbreak' === promptId) this.updateQuickEdit('jailbreak', prompt);

            this.log('Saved prompt: ' + promptId);

            this.selectedPromptId = promptId;
            this.activePopupArea = 'edit';

            if (!isDesktopSplit) {
                this.hidePopup();
                this.clearEditForm();
                this.selectedPromptId = null;
                this.activePopupArea = '';
            }

            this.render(false);
            this.saveServiceSettings();
        };

        // Reset prompt should it be a system prompt
        this.handleResetPrompt = (event) => {
            const promptId = event.target.dataset.pmPrompt;
            const prompt = this.getPromptById(promptId);
            const isPulledPrompt = Object.keys(this.promptSources).includes(promptId);

            switch (promptId) {
                case 'main':
                    prompt.name = 'Main Prompt';
                    prompt.content = this.configuration.defaultPrompts.main;
                    prompt.forbid_overrides = false;
                    break;
                case 'nsfw':
                    prompt.name = 'Nsfw Prompt';
                    prompt.content = this.configuration.defaultPrompts.nsfw;
                    break;
                case 'jailbreak':
                    prompt.name = 'Jailbreak Prompt';
                    prompt.content = this.configuration.defaultPrompts.jailbreak;
                    prompt.forbid_overrides = false;
                    break;
                case 'enhanceDefinitions':
                    prompt.name = 'Enhance Definitions';
                    prompt.content = this.configuration.defaultPrompts.enhanceDefinitions;
                    break;
            }

            const nameField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name'));
            const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
            const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
            const injectionPositionField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_position'));
            const injectionDepthField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_depth'));
            const injectionOrderField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_order'));
            const injectionTriggerField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_trigger'));
            const depthBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_depth_block'));
            const orderBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_order_block'));
            const forbidOverridesField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_forbid_overrides'));
            const forbidOverridesBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_forbid_overrides_block'));
            const entrySourceBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source_block'));
            const entrySource = /** @type {HTMLSpanElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source'));

            nameField.value = prompt.name;
            roleField.value = 'system';
            promptField.value = prompt.content ?? '';
            injectionPositionField.value = (prompt.injection_position ?? 0).toString();
            injectionDepthField.value = (prompt.injection_depth ?? DEFAULT_DEPTH).toString();
            injectionOrderField.value = (prompt.injection_order ?? DEFAULT_ORDER).toString();
            Array.from(injectionTriggerField.options).forEach(option => {
                option.selected = false;
            });
            injectionTriggerField.dispatchEvent(new Event('change', { bubbles: true }));
            depthBlock.style.visibility = prompt.injection_position === INJECTION_POSITION.ABSOLUTE ? 'visible' : 'hidden';
            orderBlock.style.visibility = prompt.injection_position === INJECTION_POSITION.ABSOLUTE ? 'visible' : 'hidden';
            forbidOverridesField.checked = prompt.forbid_overrides ?? false;
            forbidOverridesBlock.style.visibility = this.overridablePrompts.includes(prompt.identifier) ? 'visible' : 'hidden';
            promptField.disabled = prompt.marker ?? false;
            entrySourceBlock.style.display = isPulledPrompt ? '' : 'none';

            if (isPulledPrompt) {
                const sourceName = this.promptSources[promptId];
                entrySource.textContent = sourceName;
            }
        };

        // Append prompt to selected character
        this.handleAppendPrompt = (event) => {
            const appendPromptFooter = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_footer_append_prompt'));
            const promptID = appendPromptFooter.value;
            const prompt = this.getPromptById(promptID);

            if (prompt) {
                this.appendPrompt(prompt, this.activeCharacter);
                this.render();
                this.saveServiceSettings();
            }
        };

        // Delete selected prompt from list form and close edit form
        this.handleDeletePrompt = async (event) => {
            // SillyBunny: read the selected prompt before awaiting confirmation so a dropdown change or missing prompt cannot delete the wrong entry.
            const appendPromptFooter = /** @type {HTMLSelectElement|null} */(document.getElementById(this.configuration.prefix + 'prompt_manager_footer_append_prompt'));
            const promptID = appendPromptFooter?.value;
            if (!promptID) return false;
            const selectedPrompt = this.getPromptById(promptID);
            if (!selectedPrompt || true !== this.isPromptDeletionAllowed(selectedPrompt)) return false;

            // SillyBunny: prompt deletion names the destructive action.
            const userChoice = await Popup.show.confirm(
                t`Are you sure you want to delete this prompt?`,
                null,
                { okButton: t`Delete`, defaultResult: POPUP_RESULT.NEGATIVE, onOpening: popup => popup.okButton.classList.add('is-destructive') },
            );
            if (!userChoice) return false;

            const prompt = this.getPromptById(promptID);
            if (!prompt || true !== this.isPromptDeletionAllowed(prompt)) return false;

            // SillyBunny: a prompt that left the list while the dialog was open has no index to splice.
            const promptIndex = this.getPromptIndexById(promptID);
            if (promptIndex === null) return false;

            this.serviceSettings.prompts.splice(promptIndex, 1);

            this.log('Deleted prompt: ' + prompt.identifier);

            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            if (this.selectedPromptId === promptID) {
                this.selectedPromptId = null;
                this.activePopupArea = '';
            }
            this.render();
            await this.saveServiceSettings();
            return true;
        };

        // Create new prompt, then save it to settings and close form.
        this.handleNewPrompt = (event) => {
            const prompt = {
                identifier: this.getUuidv4(),
                name: '',
                role: 'system',
                content: '',
            };
            this.selectedPromptId = prompt.identifier;
            this.activePopupArea = 'edit';

            this.loadPromptIntoEditForm(prompt);
            this.showPopup('edit');
        };

        // Export all user prompts
        this.handleFullExport = () => {
            const prompts = this.serviceSettings.prompts.reduce((userPrompts, prompt) => {
                if (false === prompt.system_prompt && false === prompt.marker) userPrompts.push(prompt);
                return userPrompts;
            }, []);

            let promptOrder = [];
            if ('global' === this.configuration.promptOrder.strategy) {
                promptOrder = this.getPromptOrderForCharacter({ id: this.configuration.promptOrder.dummyId });
            } else if ('character' === this.configuration.promptOrder.strategy) {
                promptOrder = [];
            } else {
                throw new Error('Prompt order strategy not supported.');
            }

            const exportPrompts = {
                prompts: prompts,
                prompt_order: promptOrder,
            };

            this.export(exportPrompts, 'full', 'st-prompts');
        };

        // Export user prompts and order for this character
        this.handleCharacterExport = () => {
            const characterPrompts = this.getPromptsForCharacter(this.activeCharacter).reduce((userPrompts, prompt) => {
                if (false === prompt.system_prompt && !prompt.marker) userPrompts.push(prompt);
                return userPrompts;
            }, []);

            const characterList = this.getPromptOrderForCharacter(this.activeCharacter);

            const exportPrompts = {
                prompts: characterPrompts,
                prompt_order: characterList,
            };

            const name = this.activeCharacter.name + '-prompts';
            this.export(exportPrompts, 'character', name);
        };

        // Import prompts for the selected character
        this.handleImport = () => {
            // SillyBunny: prompt import names the import action.
            Popup.show.confirm(t`Existing prompts with the same ID will be overridden. Do you want to proceed?`, null, {
                okButton: t`Import`,
                defaultResult: POPUP_RESULT.NEGATIVE,
                onOpening: popup => popup.okButton.classList.add('is-destructive'),
            })
                .then(userChoice => {
                    if (!userChoice) return;

                    const fileOpener = document.createElement('input');
                    fileOpener.type = 'file';
                    fileOpener.accept = '.json';

                    fileOpener.addEventListener('change', (event) => {
                        if (!(event.target instanceof HTMLInputElement)) return;
                        const file = event.target.files[0];
                        if (!file) return;

                        const reader = new FileReader();

                        reader.onload = (event) => {
                            const fileContent = event.target.result;

                            try {
                                const data = JSON.parse(fileContent.toString());
                                this.import(data);
                            } catch (err) {
                                toastr.error(t`An error occurred while importing prompts. More info available in console.`);
                                console.log('An error occurred while importing prompts');
                                console.log(err.toString());
                            }
                        };

                        reader.readAsText(file);
                    });

                    fileOpener.click();
                });
        };

        // Restore default state of a characters prompt order
        this.handleCharacterReset = () => {
            // SillyBunny: prompt reset names the reset action.
            Popup.show.confirm(t`This will reset the prompt order for this character. You will not lose any prompts.`, null, { okButton: t`Reset` })
                .then(userChoice => {
                    if (!userChoice) return;

                    // SillyBunny: reset to the selected preset's saved order before falling back to the upstream default.
                    const presetPromptOrder = getCurrentOpenAIPresetPromptOrder(this.activeCharacter?.id);
                    const resetPromptOrder = presetPromptOrder.length ? presetPromptOrder : promptManagerDefaultPromptOrder;

                    this.removePromptOrderForCharacter(this.activeCharacter);
                    this.addPromptOrderForCharacter(this.activeCharacter, resetPromptOrder);

                    this.render();
                    this.saveServiceSettings();
                });
        };

        // Fill quick edit fields for the first time
        if ('global' === this.configuration.promptOrder.strategy) {
            const handleQuickEditSave = (event) => {
                const promptId = event.target.dataset.pmPrompt;
                const prompt = this.getPromptById(promptId);

                prompt.content = event.target.value;

                // Update edit form if present
                // @see https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/offsetParent
                const popupEditFormPrompt = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
                if (popupEditFormPrompt.offsetParent) {
                    popupEditFormPrompt.value = prompt.content;
                }

                this.log('Saved prompt: ' + promptId);
                this.saveServiceSettings().then(() => this.render());
            };

            const mainPrompt = this.getPromptById('main');
            const mainElementId = this.updateQuickEdit('main', mainPrompt);
            document.getElementById(mainElementId).addEventListener('blur', handleQuickEditSave);

            const nsfwPrompt = this.getPromptById('nsfw');
            const nsfwElementId = this.updateQuickEdit('nsfw', nsfwPrompt);
            document.getElementById(nsfwElementId).addEventListener('blur', handleQuickEditSave);

            const jailbreakPrompt = this.getPromptById('jailbreak');
            const jailbreakElementId = this.updateQuickEdit('jailbreak', jailbreakPrompt);
            document.getElementById(jailbreakElementId).addEventListener('blur', handleQuickEditSave);
        }

        // Re-render when chat history changes.
        eventSource.on(event_types.MESSAGE_DELETED, () => this.renderDebounced());
        eventSource.on(event_types.MESSAGE_EDITED, () => this.renderDebounced());
        eventSource.on(event_types.MESSAGE_RECEIVED, () => this.renderDebounced());

        // Re-render when chatcompletion settings change
        eventSource.on(event_types.CHATCOMPLETION_SOURCE_CHANGED, () => this.renderDebounced());

        eventSource.on(event_types.CHATCOMPLETION_MODEL_CHANGED, () => this.renderDebounced());

        // Re-render when the character changes.
        eventSource.on(event_types.CHAT_LOADED, (event) => {
            this.handleCharacterSelected(event);
            this.saveServiceSettings().then(() => this.renderDebounced());
        });

        // Re-render when the character gets edited.
        eventSource.on(event_types.CHARACTER_EDITED, (event) => {
            this.handleCharacterUpdated(event);
            this.saveServiceSettings().then(() => this.renderDebounced());
        });

        // Re-render when the group changes.
        eventSource.on('groupSelected', (event) => {
            this.handleGroupSelected(event);
            this.saveServiceSettings().then(() => this.renderDebounced());
        });

        // Sanitize settings after character has been deleted.
        eventSource.on(event_types.CHARACTER_DELETED, (event) => {
            this.handleCharacterDeleted(event);
            this.saveServiceSettings().then(() => this.renderDebounced());
        });

        // Trigger re-render when token settings are changed
        document.getElementById('openai_max_context').addEventListener('change', (event) => {
            if (!(event.target instanceof HTMLInputElement)) return;
            this.serviceSettings.openai_max_context = event.target.value;
            if (this.activeCharacter) this.renderDebounced();
        });

        document.getElementById('openai_max_tokens').addEventListener('change', (event) => {
            if (this.activeCharacter) this.renderDebounced();
        });

        // Prepare prompt edit form buttons
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_save').addEventListener('click', this.handleSavePrompt);
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_reset').addEventListener('click', this.handleResetPrompt);

        const closeAndClearPopup = () => {
            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            this.selectedPromptId = null;
            this.activePopupArea = '';
            this.syncEditorPaneState();
            this.syncListSelection();
        };

        // Clear forms on closing the popup
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_close').addEventListener('click', closeAndClearPopup);
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_close_button').addEventListener('click', closeAndClearPopup);
        // SillyBunny: preview mode has its own close button and field listeners.
        document.getElementById(this.configuration.prefix + 'prompt_manager_popup_preview_close_button').addEventListener('click', closeAndClearPopup);
        document.querySelectorAll('.' + this.configuration.prefix + 'prompt_manager_tab_button').forEach(button => {
            button.addEventListener('click', this.handlePromptEditorTabClick);
        });
        this.setupPreviewListeners();
        closeAndClearPopup();

        // Re-render prompt manager on openai preset change
        eventSource.on(event_types.OAI_PRESET_CHANGED_AFTER, () => {
            this.sanitizeServiceSettings();
            const mainPrompt = this.getPromptById('main');
            this.updateQuickEdit('main', mainPrompt);

            const nsfwPrompt = this.getPromptById('nsfw');
            this.updateQuickEdit('nsfw', nsfwPrompt);

            const jailbreakPrompt = this.getPromptById('jailbreak');
            this.updateQuickEdit('jailbreak', jailbreakPrompt);

            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            this.selectedPromptId = null;
            this.activePopupArea = '';
            this.renderDebounced();
        });

        // Re-render prompt manager on world settings update
        eventSource.on(event_types.WORLDINFO_SETTINGS_UPDATED, () => this.renderDebounced());

        this.log('Initialized');
    }

    /**
     * Get the scroll position of the prompt manager
     * @returns {number} - Scroll position of the prompt manager
     */
    #getScrollPosition() {
        if (this.pendingPromptManagerScrollPosition !== null) {
            const scrollPosition = this.pendingPromptManagerScrollPosition;
            this.pendingPromptManagerScrollPosition = null;
            return scrollPosition;
        }

        return this.#readScrollPosition();
    }

    #readScrollPosition() {
        return this.#getScrollContainer()?.scrollTop;
    }

    #getScrollContainer() {
        const promptManager = document.getElementById(this.configuration.prefix + 'prompt_manager');
        const listElement = this.listElement ?? promptManager?.querySelector(`#${this.configuration.prefix}prompt_manager_list`);

        // SillyBunny: desktop split scrolls the constrained prompt list itself; mobile
        // still scrolls through the shell/upstream panel container.
        if (this.isDesktopSplitLayout() && listElement instanceof HTMLElement) {
            return listElement;
        }

        return promptManager?.closest('.sb-shell-panel-scroller, .scrollableInner') ?? null;
    }

    #queuePromptManagerScrollRestore() {
        const restoreState = resolvePromptManagerScrollRestore({ scrollPosition: this.#readScrollPosition() });
        this.pendingPromptManagerScrollPosition = restoreState.shouldRestore ? restoreState.scrollPosition : null;
    }

    /**
     * Set the scroll position of the prompt manager
     * @param {number} scrollPosition - The scroll position to set
     */
    #setScrollPosition(scrollPosition) {
        const restoreState = resolvePromptManagerScrollRestore({ scrollPosition });
        if (!restoreState.shouldRestore) return;
        const container = this.#getScrollContainer();
        if (!container) return;
        container.scrollTo(0, restoreState.scrollPosition);
        // Defer a second restore to handle the reflow that occurs when renderPromptManager
        // clears innerHTML; the browser may reset scrollTop before content is re-added.
        if (restoreState.shouldRestoreAfterAnimationFrame) {
            requestAnimationFrame(() => container.scrollTo(0, restoreState.scrollPosition));
        }
    }

    #isRenderCurrent(renderRequestId) {
        return renderRequestId === this.renderRequestId;
    }

    // SillyBunny: detect owned/hidden prompt surfaces and defer hidden renders until the backend editor tab activates.
    #isPromptEditorOwned() {
        return Boolean(this.containerElement?.closest?.('.sb-prompt-owned'));
    }

    #isPromptSurfaceHidden() {
        if (this.forcingDeferredRender) {
            return false;
        }
        const panel = this.containerElement?.closest?.('.sb-shell-panel');
        if (panel && !panel.classList.contains('sb-shell-panel-active')) {
            return true;
        }
        if (this.containerElement?.closest?.('.closedDrawer')) {
            return true;
        }
        const settingsPage = this.containerElement?.closest?.('#sb-settings-page');
        if (!settingsPage) {
            return false;
        }
        return Boolean(settingsPage.hidden || document.documentElement?.dataset?.sbSettingsOpen !== 'true');
    }

    #ensureDeferredRenderListener() {
        if (this.deferredRenderTabListenerBound || typeof document?.addEventListener !== 'function') {
            return;
        }
        this.deferredRenderTabListenerBound = true;
        // SillyBunny: flush deferred prompt renders only when the backend prompt editor tab activates.
        document.addEventListener('sb:shell-tab-activated', (event) => {
            if (event?.detail?.tabId === 'editor' && (!event?.detail?.shellKey || event.detail.shellKey === 'left')) {
                this.flushDeferredRender({ force: true });
            }
        });
    }

    flushDeferredRender({ force = false } = {}) {
        if (!this.pendingDeferredRender) {
            return false;
        }
        const { afterTryGenerate } = this.pendingDeferredRender;
        this.pendingDeferredRender = null;
        const previousForce = this.forcingDeferredRender;
        if (force) {
            this.forcingDeferredRender = true;
        }
        try {
            this.render(afterTryGenerate);
        } finally {
            this.forcingDeferredRender = previousForce;
        }
        return true;
    }

    /**
     * Main rendering function
     *
     * @param afterTryGenerate - Whether a dry run should be attempted before rendering
     */
    render(afterTryGenerate = true) {
        this.#ensureDeferredRenderListener();
        const renderRequestId = ++this.renderRequestId;
        // SillyBunny: remember a forced render, so the shared wait poller does not defer it behind a hidden surface.
        const forceVisible = Boolean(this.forcingDeferredRender);
        const renderState = resolvePromptManagerRenderState({
            mainApi: main_api,
            promptOrderStrategy: this.configuration.promptOrder.strategy,
            hasActiveCharacter: this.activeCharacter !== null,
            afterTryGenerate,
            isSendPressed: is_send_press,
            isGroupGenerating: is_group_generating,
        });
        if (!renderState.shouldRender && !renderState.shouldWaitForGeneration) {
            // SillyBunny: a render that needs neither a draw nor a wait cancels the shared waiter's request.
            this.pendingWaitRenderRequest = null;
            return;
        }
        // SillyBunny: defer dry-run generation and DOM rendering while the prompt surface is closed.
        if (this.#isPromptSurfaceHidden()) {
            this.pendingWaitRenderRequest = null;
            this.pendingDeferredRender = {
                afterTryGenerate: Boolean(this.pendingDeferredRender?.afterTryGenerate || afterTryGenerate),
            };
            return;
        }
        this.pendingDeferredRender = null;
        this.error = null;

        // SillyBunny: the shared waiter renders for the newest request, so each pass checks that request's id and not the id of the call that created the closure.
        const renderPromptManagerDom = async (targetRenderRequestId) => {
            this.profileStart('render');
            try {
                const scrollPosition = this.#getScrollPosition();
                await this.populateSourcePromptTokenCounts(targetRenderRequestId);
                if (!this.#isRenderCurrent(targetRenderRequestId)) {
                    return;
                }

                const renderedPromptManager = await this.renderPromptManager(targetRenderRequestId);
                if (!renderedPromptManager || !this.#isRenderCurrent(targetRenderRequestId)) {
                    return;
                }

                const renderedListItems = await this.renderPromptManagerListItems(targetRenderRequestId);
                if (!renderedListItems || !this.#isRenderCurrent(targetRenderRequestId)) {
                    return;
                }

                this.makeDraggable();
                this.#setScrollPosition(scrollPosition);
                // SillyBunny: notify the owned editor only after the current render and token counts commit.
                document.dispatchEvent(new CustomEvent('sb:prompt-manager-rendered', { detail: { manager: this } }));
            } finally {
                this.profileEnd('render');
            }
        };

        // SillyBunny: share one wait poller across overlapping renders so hidden panels defer cleanly and dry-run failures do not leak unhandled rejections.
        this.pendingWaitRenderRequest = { renderRequestId, afterTryGenerate, forceVisible };
        if (this.pendingGenerationWait) {
            return;
        }

        const waitPromise = waitUntilCondition(
            () => (!is_send_press && !is_group_generating)
                || !this.pendingWaitRenderRequest
                || (!this.pendingWaitRenderRequest.forceVisible && this.#isPromptSurfaceHidden()),
            1024 * 1024,
            100,
        );
        this.pendingGenerationWait = waitPromise;

        waitPromise.then(async () => {
            if (this.pendingGenerationWait === waitPromise) {
                this.pendingGenerationWait = null;
            }
            const request = this.pendingWaitRenderRequest;
            this.pendingWaitRenderRequest = null;
            if (!request || !this.#isRenderCurrent(request.renderRequestId)) {
                return;
            }

            if (!request.forceVisible && this.#isPromptSurfaceHidden()) {
                this.pendingDeferredRender = {
                    afterTryGenerate: Boolean(this.pendingDeferredRender?.afterTryGenerate || request.afterTryGenerate),
                };
                return;
            }

            const readyRenderState = resolvePromptManagerRenderState({
                mainApi: main_api,
                promptOrderStrategy: this.configuration.promptOrder.strategy,
                hasActiveCharacter: this.activeCharacter !== null,
                afterTryGenerate: request.afterTryGenerate,
            });
            if (!readyRenderState.shouldRender) {
                return;
            }

            if (readyRenderState.shouldRunDryGenerate) {
                // Executed during dry-run for determining context composition
                this.profileStart('filling context');
                try {
                    await this.tryGenerate();
                } catch (error) {
                    console.error('PromptManager dry-run generation failed', error);
                } finally {
                    this.profileEnd('filling context');
                }
                if (!this.#isRenderCurrent(request.renderRequestId)) {
                    return;
                }
                if (!request.forceVisible && this.#isPromptSurfaceHidden()) {
                    this.pendingDeferredRender = {
                        afterTryGenerate: Boolean(this.pendingDeferredRender?.afterTryGenerate || request.afterTryGenerate),
                    };
                    return;
                }

                await renderPromptManagerDom(request.renderRequestId);
            } else {
                // Executed during live communication
                await renderPromptManagerDom(request.renderRequestId);
            }
        }, () => {
            // SillyBunny: a timed-out wait clears its own state, so the next render starts a fresh poller.
            if (this.pendingGenerationWait === waitPromise) {
                this.pendingGenerationWait = null;
                this.pendingWaitRenderRequest = null;
            }
            console.log('Timeout while waiting for send press to be false');
        }).catch((error) => {
            // SillyBunny: report a failed render in place of leaving an unhandled rejection.
            console.error('PromptManager render failed', error);
        });
    }

    /**
     * Update a prompt with the values from the HTML form.
     * @param {Partial<Prompt>} prompt - The prompt to be updated.
     * @returns {void}
     */
    updatePromptWithPromptEditForm(prompt) {
        const nameField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name'));
        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const injectionPositionField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_position'));
        const injectionDepthField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_depth'));
        const injectionOrderField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_order'));
        const injectionTriggerField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_trigger'));
        const forbidOverridesField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_forbid_overrides'));

        prompt.name = nameField.value;
        prompt.role = roleField.value;
        prompt.content = promptField.value;
        prompt.injection_position = Number(injectionPositionField.value);
        prompt.injection_depth = Number(injectionDepthField.value);
        prompt.injection_order = Number(injectionOrderField.value);
        prompt.injection_trigger = Array.from(injectionTriggerField.selectedOptions).map(option => option.value);
        prompt.forbid_overrides = forbidOverridesField.checked;
    }

    /**
     * Find a prompt by its identifier and update it with the provided object.
     * @param {string} identifier - The identifier of the prompt.
     * @param {Prompt} updatePrompt - An object with properties to be updated in the prompt.
     * @returns {void}
     */
    updatePromptByIdentifier(identifier, updatePrompt) {
        let prompt = this.serviceSettings.prompts.find((item) => identifier === item.identifier);
        if (prompt) prompt = Object.assign(prompt, updatePrompt);
    }

    /**
     * Iterate over an array of prompts, find each one by its identifier, and update them with the provided data.
     * @param {Prompt[]} prompts - An array of prompt updates.
     * @returns {void}
     */
    updatePrompts(prompts) {
        prompts.forEach((update) => {
            let prompt = this.getPromptById(update.identifier);
            if (prompt) Object.assign(prompt, update);
        });
    }

    getTokenHandler() {
        return this.tokenHandler;
    }

    isPromptDisabledForActiveCharacter(identifier) {
        const promptOrderEntry = this.getPromptOrderEntry(this.activeCharacter, identifier);
        if (promptOrderEntry) return !promptOrderEntry.enabled;
        return false;
    }

    /**
     * Add a prompt to the current character's prompt list.
     * @param {Prompt} prompt - The prompt to be added.
     * @param {object} character - The character whose prompt list will be updated.
     * @returns {void}
     */
    appendPrompt(prompt, character) {
        const promptOrder = this.getPromptOrderForCharacter(character);
        const index = promptOrder.findIndex(entry => entry.identifier === prompt.identifier);

        if (-1 === index) promptOrder.unshift({ identifier: prompt.identifier, enabled: false });
    }

    /**
     * Remove a prompt from the current character's prompt list.
     * @param {Prompt} prompt - The prompt to be removed.
     * @param {object} character - The character whose prompt list will be updated.
     * @returns {void}
     */
    // Remove a prompt from the current characters prompt list
    detachPrompt(prompt, character) {
        const promptOrder = this.getPromptOrderForCharacter(character);
        const index = promptOrder.findIndex(entry => entry.identifier === prompt.identifier);
        if (-1 === index) return;
        promptOrder.splice(index, 1);
    }

    /**
     * Create a new prompt and add it to the list of prompts.
     * @param {Partial<Prompt>} prompt - The prompt to be added.
     * @param {string} identifier - The identifier for the new prompt.
     * @returns {void}
     */
    addPrompt(prompt, identifier) {
        if (typeof prompt !== 'object' || prompt === null) throw new Error('Object is not a prompt');

        const newPrompt = {
            identifier: identifier,
            system_prompt: false,
            enabled: false,
            marker: false,
            ...prompt,
        };

        this.serviceSettings.prompts.push(newPrompt);
    }

    /**
     * Sanitize the service settings, ensuring each prompt has a unique identifier.
     * @returns {void}
     */
    sanitizeServiceSettings() {
        this.serviceSettings.prompts = this.serviceSettings.prompts ?? [];
        this.serviceSettings.prompt_order = this.serviceSettings.prompt_order ?? [];

        if ('global' === this.configuration.promptOrder.strategy) {
            const dummyCharacter = { id: this.configuration.promptOrder.dummyId };
            const promptOrder = this.getPromptOrderForCharacter(dummyCharacter);

            if (0 === promptOrder.length) this.addPromptOrderForCharacter(dummyCharacter, promptManagerDefaultPromptOrder);
        }

        // Check whether the referenced prompts are present.
        this.serviceSettings.prompts.length === 0
            ? this.setPrompts(chatCompletionDefaultPrompts.prompts)
            : this.checkForMissingPrompts(this.serviceSettings.prompts);

        // Add identifiers if there are none assigned to a prompt
        this.serviceSettings.prompts.forEach(prompt => prompt && (prompt.identifier = prompt.identifier ?? this.getUuidv4()));

        if (this.activeCharacter) {
            const promptReferences = this.getPromptOrderForCharacter(this.activeCharacter);
            for (let i = promptReferences.length - 1; i >= 0; i--) {
                const reference = promptReferences[i];
                if (reference && -1 === this.serviceSettings.prompts.findIndex(prompt => prompt.identifier === reference.identifier)) {
                    promptReferences.splice(i, 1);
                    this.log('Removed unused reference: ' + reference.identifier);
                }
            }
        }
    }

    /**
     * Checks whether entries of a characters prompt order are orphaned
     * and if all mandatory system prompts for a character are present.
     *
     * @param prompts
     */
    checkForMissingPrompts(prompts) {
        const defaultPromptIdentifiers = chatCompletionDefaultPrompts.prompts.reduce((list, prompt) => { list.push(prompt.identifier); return list; }, []);

        const missingIdentifiers = defaultPromptIdentifiers.filter(identifier =>
            !prompts.some(prompt => prompt.identifier === identifier),
        );

        missingIdentifiers.forEach(identifier => {
            const defaultPrompt = chatCompletionDefaultPrompts.prompts.find(prompt => prompt?.identifier === identifier);
            if (defaultPrompt) {
                prompts.push(defaultPrompt);
                this.log(`Missing system prompt: ${defaultPrompt.identifier}. Added default.`);
            }
        });
    }

    /**
     * Check whether a prompt can be inspected.
     * @param {Prompt} prompt - The prompt to check.
     * @returns {boolean} True if the prompt is a marker, false otherwise.
     */
    isPromptInspectionAllowed(prompt) {
        return true;
    }

    /**
     * Check whether a prompt can be deleted. System prompts cannot be deleted.
     * @param {Prompt} prompt - The prompt to check.
     * @returns {boolean} True if the prompt can be deleted, false otherwise.
     */
    isPromptDeletionAllowed(prompt) {
        return false === prompt.system_prompt;
    }

    /**
     * Check whether a prompt can be edited.
     * @param {Prompt} prompt - The prompt to check.
     * @returns {boolean} True if the prompt can be edited, false otherwise.
     */
    isPromptEditAllowed(prompt) {
        const forceEditPrompts = [
            'charDescription',
            'charPersonality',
            'scenario',
            'personaDescription',
            'worldInfoBefore',
            'worldInfoAfter',
        ];
        return forceEditPrompts.includes(prompt.identifier) || !prompt.marker;
    }

    /**
     * Check whether a prompt can be toggled on or off.
     * @param {Prompt} prompt - The prompt to check.
     * @returns {boolean} True if the prompt can be deleted, false otherwise.
     */
    isPromptToggleAllowed(prompt) {
        const forceTogglePrompts = [
            'charDescription',
            'charPersonality',
            'scenario',
            'personaDescription',
            'worldInfoBefore',
            'worldInfoAfter',
            'main',
            'chatHistory',
            'dialogueExamples',
        ];
        return prompt.marker && !forceTogglePrompts.includes(prompt.identifier) ? false : !this.configuration.toggleDisabled.includes(prompt.identifier);
    }

    /**
     * Handle the deletion of a character by removing their prompt list and nullifying the active character if it was the one deleted.
     * @param {object} event - The event object containing the character's ID.
     * @returns void
     */
    handleCharacterDeleted(event) {
        if ('global' === this.configuration.promptOrder.strategy) return;
        this.removePromptOrderForCharacter(this.activeCharacter);
        if (this.activeCharacter.id === event.detail.id) this.activeCharacter = null;
    }

    /**
     * Handle the selection of a character by setting them as the active character and setting up their prompt list if necessary.
     * @param {object} event - The event object containing the character's ID and character data.
     * @returns {void}
     */
    handleCharacterSelected(event) {
        if ('global' === this.configuration.promptOrder.strategy) {
            this.activeCharacter = { id: this.configuration.promptOrder.dummyId };
        } else if ('character' === this.configuration.promptOrder.strategy) {
            console.log('FOO');
            this.activeCharacter = { id: event.detail.id, ...event.detail.character };
            const promptOrder = this.getPromptOrderForCharacter(this.activeCharacter);

            // ToDo: These should be passed as parameter or attached to the manager as a set of default options.
            // Set default prompts and order for character.
            if (0 === promptOrder.length) this.addPromptOrderForCharacter(this.activeCharacter, promptManagerDefaultPromptOrder);
        } else {
            throw new Error('Unsupported prompt order mode.');
        }
    }

    /**
     * Set the most recently selected character
     *
     * @param event
     */
    handleCharacterUpdated(event) {
        if ('global' === this.configuration.promptOrder.strategy) {
            this.activeCharacter = { id: this.configuration.promptOrder.dummyId };
        } else if ('character' === this.configuration.promptOrder.strategy) {
            this.activeCharacter = { id: event.detail.id, ...event.detail.character };
        } else {
            throw new Error('Prompt order strategy not supported.');
        }
    }

    /**
     * Set the most recently selected character group
     *
     * @param event
     */
    handleGroupSelected(event) {
        if ('global' === this.configuration.promptOrder.strategy) {
            this.activeCharacter = { id: this.configuration.promptOrder.dummyId };
        } else if ('character' === this.configuration.promptOrder.strategy) {
            const characterDummy = { id: event.detail.id, group: event.detail.group };
            this.activeCharacter = characterDummy;
            const promptOrder = this.getPromptOrderForCharacter(characterDummy);

            if (0 === promptOrder.length) this.addPromptOrderForCharacter(characterDummy, promptManagerDefaultPromptOrder);
        } else {
            throw new Error('Prompt order strategy not supported.');
        }
    }

    /**
     * Get a list of group characters, regardless of whether they are active or not.
     *
     * @returns {string[]}
     */
    getActiveGroupCharacters() {
        // ToDo: Ideally, this should return the actual characters.
        return (this.activeCharacter?.group?.members || []).map(member => member && member.substring(0, member.lastIndexOf('.')));
    }

    /**
     * Get the prompts for a specific character. Can be filtered to only include enabled prompts.
     * @returns {Prompt[]} The prompts for the character.
     * @param character
     * @param onlyEnabled
     */
    getPromptsForCharacter(character, onlyEnabled = false) {
        return this.getPromptOrderForCharacter(character)
            .map(item => true === onlyEnabled ? (true === item.enabled ? this.getPromptById(item.identifier) : null) : this.getPromptById(item.identifier))
            .filter(prompt => null !== prompt);
    }

    /**
     * Get the order of prompts for a specific character. If no character is specified or the character doesn't have a prompt list, an empty array is returned.
     * @param {object|null} character - The character to get the prompt list for.
     * @returns {Partial<Prompt>[]} The prompt list for the character, or an empty array.
     */
    getPromptOrderForCharacter(character) {
        return !character ? [] : (this.serviceSettings.prompt_order.find(list => String(list.character_id) === String(character.id))?.order ?? []);
    }

    /**
     * Set the prompts for the manager.
     * @param {Partial<Prompt>[]} prompts - The prompts to be set.
     * @returns {void}
     */
    setPrompts(prompts) {
        this.serviceSettings.prompts = prompts;
    }

    /**
     * Remove the prompt list for a specific character.
     * @param {object} character - The character whose prompt list will be removed.
     * @returns {void}
     */
    removePromptOrderForCharacter(character) {
        const index = this.serviceSettings.prompt_order.findIndex(list => String(list.character_id) === String(character.id));
        if (-1 !== index) this.serviceSettings.prompt_order.splice(index, 1);
    }

    /**
     * Adds a new prompt list for a specific character.
     * @param {Object} character - Object with at least an `id` property
     * @param {Array<Object>} promptOrder - Array of prompt objects
     */
    addPromptOrderForCharacter(character, promptOrder) {
        this.serviceSettings.prompt_order.push({
            character_id: character.id,
            order: JSON.parse(JSON.stringify(promptOrder)),
        });
    }

    /**
     * Searches for a prompt list entry for a given character and identifier.
     * @param {Object} character - Character object
     * @param {string} identifier - Identifier of the prompt list entry
     * @returns {Object|null} The prompt list entry object, or null if not found
     */
    getPromptOrderEntry(character, identifier) {
        return this.getPromptOrderForCharacter(character).find(entry => entry.identifier === identifier) ?? null;
    }

    /**
     * Finds and returns a prompt by its identifier.
     * @param {string} identifier - Identifier of the prompt
     * @returns {Prompt|null} The prompt object, or null if not found
     */
    getPromptById(identifier) {
        return this.serviceSettings.prompts.find(item => item && item.identifier === identifier) ?? null;
    }

    /**
     * Finds and returns the index of a prompt by its identifier.
     * @param {string} identifier - Identifier of the prompt
     * @returns {number|null} Index of the prompt, or null if not found
     */
    getPromptIndexById(identifier) {
        // SillyBunny: map findIndex -1 to null to match the documented contract and prevent splice(-1, 1).
        const index = this.serviceSettings.prompts.findIndex(item => item && item.identifier === identifier);
        return index !== -1 ? index : null;
    }

    /**
     * Enriches a generic object, creating a new prompt object in the process
     *
     * @param {Partial<Prompt>} prompt - Prompt object
     * @param original
     * @returns {Prompt} An object with "role" and "content" properties
     */
    preparePrompt(prompt, original = null) {
        const groupMembers = this.getActiveGroupCharacters();
        const preparedPrompt = new Prompt(prompt);

        if (typeof original === 'string') {
            if (0 < groupMembers.length) preparedPrompt.content = substituteParams(prompt.content ?? '', { original, groupOverride: groupMembers.join(', ') });
            else preparedPrompt.content = substituteParams(prompt.content, { original });
        } else {
            if (0 < groupMembers.length) preparedPrompt.content = substituteParams(prompt.content ?? '', { groupOverride: groupMembers.join(', ') });
            else preparedPrompt.content = substituteParams(prompt.content);
        }

        return preparedPrompt;
    }

    /**
     * Factory function for creating a QuickEdit object associated with a prompt element.
     *
     * The QuickEdit object provides methods to synchronize an input element's value with a prompt's content
     * and handle input events to update the prompt content.
     *
     */
    createQuickEdit(identifier, title) {
        const prompt = this.getPromptById(identifier);
        if (!prompt) return;
        const textareaIdentifier = `${identifier}_prompt_quick_edit_textarea`;
        const quickEditContainer = document.getElementById('quick-edit-container');
        if (!quickEditContainer) return;

        // SillyBunny: build quick-edit DOM nodes directly so prompt content, title, and identifier cannot inject HTML.
        const wrapper = document.createElement('div');
        wrapper.className = 'range-block m-t-1';

        const titleElement = document.createElement('div');
        titleElement.className = 'justifyLeft';
        titleElement.textContent = String(title ?? '');

        const fieldWrapper = document.createElement('div');
        fieldWrapper.className = 'wide100p';

        const textarea = document.createElement('textarea');
        textarea.id = textareaIdentifier;
        textarea.className = 'text_pole textarea_compact';
        textarea.rows = 6;
        textarea.placeholder = '';
        textarea.value = prompt.content ?? '';

        fieldWrapper.append(textarea);
        wrapper.append(titleElement, fieldWrapper);
        quickEditContainer.prepend(wrapper);

        const debouncedSaveServiceSettings = debouncePromise(() => this.saveServiceSettings(), 300);

        textarea.addEventListener('blur', () => {
            prompt.content = textarea.value;
            this.updatePromptByIdentifier(identifier, prompt);
            debouncedSaveServiceSettings().then(() => this.render());
        });
    }

    /**
     * Updates the quick edit textarea for a specific prompt.
     * @param {string} identifier - The identifier of the prompt.
     * @param {Prompt} prompt - The updated prompt object.
     * @returns {string} The ID of the updated textarea element.
     */
    // SillyBunny: a missing textarea or prompt is a no-op, and the value is set as text.
    updateQuickEdit(identifier, prompt) {
        const elementId = `${identifier}_prompt_quick_edit_textarea`;
        const textarea = /** @type {HTMLTextAreaElement|null} */(document.getElementById(elementId));
        if (textarea && prompt) {
            textarea.value = prompt.content ?? '';
        }

        return elementId;
    }

    /**
     * Checks if a given name is accepted by OpenAi API
     * @link https://platform.openai.com/docs/api-reference/chat/create
     *
     * @param name
     * @returns {boolean}
     */
    isValidName(name) {
        const regex = /^[a-zA-Z0-9_]{1,64}$/;

        return regex.test(name);
    }

    sanitizeName(name) {
        return name.replace(/[^a-zA-Z0-9_]/g, '_').substring(0, 64);
    }

    setEditFormBlockVisibility(block, isVisible) {
        if (!(block instanceof HTMLElement)) {
            return;
        }

        block.style.display = isVisible ? '' : 'none';
        block.style.visibility = isVisible ? '' : 'hidden';
    }

    /**
     * Loads a given prompt into the edit form fields.
     * @param {Partial<Prompt>} prompt - Prompt object with properties 'name', 'role', 'content', and 'system_prompt'
     */
    loadPromptIntoEditForm(prompt) {
        const nameField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name'));
        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const injectionPositionField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_position'));
        const injectionDepthField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_depth'));
        const injectionOrderField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_order'));
        const injectionTriggerField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_trigger'));
        const injectionDepthBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_depth_block'));
        const injectionOrderBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_order_block'));
        const forbidOverridesField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_forbid_overrides'));
        const forbidOverridesBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_forbid_overrides_block'));
        const entrySourceBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source_block'));
        const entrySource = /** @type {HTMLSpanElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source'));
        const isPulledPrompt = Object.keys(this.promptSources).includes(prompt.identifier);

        nameField.value = prompt.name ?? '';
        roleField.value = prompt.role || 'system';
        promptField.value = prompt.content ?? '';
        promptField.disabled = prompt.marker ?? false;
        injectionPositionField.value = (prompt.injection_position ?? INJECTION_POSITION.RELATIVE).toString();
        injectionDepthField.value = (prompt.injection_depth ?? DEFAULT_DEPTH).toString();
        injectionOrderField.value = (prompt.injection_order ?? DEFAULT_ORDER).toString();
        Array.from(injectionTriggerField.options).forEach(option => {
            option.selected = Array.isArray(prompt.injection_trigger) && prompt.injection_trigger.includes(option.value);
        });
        injectionTriggerField.dispatchEvent(new Event('change', { bubbles: true }));
        this.setEditFormBlockVisibility(injectionDepthBlock, prompt.injection_position === INJECTION_POSITION.ABSOLUTE);
        this.setEditFormBlockVisibility(injectionOrderBlock, prompt.injection_position === INJECTION_POSITION.ABSOLUTE);
        injectionPositionField.removeAttribute('disabled');
        forbidOverridesField.checked = prompt.forbid_overrides ?? false;
        this.setEditFormBlockVisibility(forbidOverridesBlock, this.overridablePrompts.includes(prompt.identifier));
        entrySourceBlock.style.display = isPulledPrompt ? '' : 'none';

        if (isPulledPrompt) {
            const sourceName = this.promptSources[prompt.identifier];
            entrySource.textContent = sourceName;
        }

        const resetPromptButton = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_reset');
        if (true === prompt.system_prompt) {
            resetPromptButton.style.display = 'block';
            resetPromptButton.dataset.pmPrompt = prompt.identifier;
        } else {
            resetPromptButton.style.display = 'none';
        }

        // SillyBunny: reuse one bound listener reference so reopening the edit form does not leak change handlers.
        injectionPositionField.removeEventListener('change', this.boundHandleInjectionPositionChange);
        injectionPositionField.addEventListener('change', this.boundHandleInjectionPositionChange);

        const savePromptButton = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_save');
        savePromptButton.dataset.pmPrompt = prompt.identifier;
    }

    handleInjectionPositionChange(event) {
        const injectionDepthBlock = document.getElementById(this.configuration.prefix + 'prompt_manager_depth_block');
        const injectionOrderBlock = document.getElementById(this.configuration.prefix + 'prompt_manager_order_block');
        const injectionPosition = Number(event.target.value);
        this.setEditFormBlockVisibility(injectionDepthBlock, injectionPosition === INJECTION_POSITION.ABSOLUTE);
        this.setEditFormBlockVisibility(injectionOrderBlock, injectionPosition === INJECTION_POSITION.ABSOLUTE);
    }

    /**
     * Loads a given prompt into the inspect form
     * @param {MessageCollection} messages - Prompt object with properties 'name', 'role', 'content', and 'system_prompt'
     */
    loadMessagesIntoInspectForm(messages) {
        if (!messages) return;

        const createInlineDrawer = (message) => {
            // SillyBunny: a message without content reads as an empty string, instead of throwing on `.length`.
            const rawContent = String(message.content ?? '');
            const truncatedTitle = rawContent.length > 32 ? rawContent.slice(0, 32) + '...' : rawContent;
            const title = message.displayName || message.identifier || truncatedTitle;
            const role = message.role;
            const content = rawContent || 'No Content';
            const tokens = message.getTokens();

            // SillyBunny: populate inspect drawer fields through textContent so untrusted role, title, and content cannot inject HTML.
            const drawer = document.createElement('div');
            drawer.className = `inline-drawer ${this.configuration.prefix}prompt_manager_prompt`;

            const header = document.createElement('div');
            header.className = 'inline-drawer-toggle inline-drawer-header';

            const summary = document.createElement('span');
            summary.textContent = `Name: ${title ?? ''}, Role: ${role ?? ''}, Tokens: ${tokens ?? ''}`;

            const icon = document.createElement('div');
            icon.className = 'fa-solid fa-circle-chevron-down inline-drawer-icon down';
            header.append(summary, icon);

            const body = document.createElement('div');
            body.className = 'inline-drawer-content';
            body.style.whiteSpace = 'pre-wrap';
            body.textContent = content;

            drawer.append(header, body);
            return drawer;
        };

        const messageList = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_inspect_list');

        const messagesCollection = messages instanceof Message ? [messages] : messages.getCollection();

        if (0 === messagesCollection.length) messageList.innerHTML = '<span>This marker does not contain any prompts.</span>';

        messagesCollection.forEach(message => {
            messageList.append(createInlineDrawer(message));
        });
    }

    syncPreviewTabState(activeArea) {
        document.querySelectorAll('.' + this.configuration.prefix + 'prompt_manager_tab_button').forEach(button => {
            button.classList.toggle('active', button.dataset.tab === activeArea);
        });
    }

    setupPreviewListeners() {
        this.previewUpdateDebounced = debounce(() => this.updatePromptPreview(), 300);

        [
            'prompt_manager_popup_entry_form_name',
            'prompt_manager_popup_entry_form_role',
            'prompt_manager_popup_entry_form_prompt',
        ].forEach(idSuffix => {
            const field = document.getElementById(this.configuration.prefix + idSuffix);
            field?.addEventListener('input', this.previewUpdateDebounced);
            field?.addEventListener('change', this.previewUpdateDebounced);
        });
    }

    async updatePromptPreview() {
        if (this.activePopupArea !== 'preview') return;

        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const roleValue = document.getElementById(this.configuration.prefix + 'prompt_manager_preview_role_value');
        const tokenCount = document.getElementById(this.configuration.prefix + 'prompt_manager_preview_token_count');
        const previewText = document.getElementById(this.configuration.prefix + 'prompt_manager_preview_text');

        if (!roleField || !promptField || !roleValue || !tokenCount || !previewText) return;

        const previewRequest = ++this.previewTokenCountRequest;
        const selectedPrompt = this.getPromptById(this.selectedPromptId);
        // SillyBunny: marker prompt definitions are usually empty placeholders.
        // Preview their latest rendered message from the dry-run prompt assembly instead.
        const renderedMarkerPrompt = selectedPrompt?.marker
            ? getRenderedMarkerPrompt(selectedPrompt.identifier, this.messages)
            : null;
        const preparedPrompt = renderedMarkerPrompt?.content
            ? {
                role: renderedMarkerPrompt.role,
                content: renderedMarkerPrompt.content,
                identifier: selectedPrompt.identifier,
            }
            : this.preparePrompt({
                role: roleField.value || 'system',
                content: promptField.value || '',
            });
        const previewContent = preparedPrompt.content || '';

        roleValue.textContent = preparedPrompt.role || 'system';
        previewText.textContent = previewContent || t`(Empty prompt)`;
        tokenCount.textContent = t`Calculating...`;

        try {
            const message = await Message.fromPromptAsync(preparedPrompt);
            if (previewRequest === this.previewTokenCountRequest) {
                tokenCount.textContent = String(message.getTokens());
            }
        } catch (error) {
            if (previewRequest === this.previewTokenCountRequest) {
                tokenCount.textContent = '?';
            }
            this.log('Prompt preview token counting failed: ' + error.message);
        }
    }

    /**
     * Clears all input fields in the edit form.
     */
    clearEditForm() {
        const editArea = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_edit');
        editArea.style.display = 'none';

        const nameField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_name'));
        const roleField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_role'));
        const promptField = /** @type {HTMLTextAreaElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt'));
        const injectionPositionField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_position'));
        const injectionDepthField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_depth'));
        const injectionDepthBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_depth_block'));
        const injectionOrderBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_order_block'));
        const injectionOrderField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_order'));
        const injectionTriggerField = /** @type {HTMLSelectElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_injection_trigger'));
        const forbidOverridesField = /** @type {HTMLInputElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_forbid_overrides'));
        const forbidOverridesBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_forbid_overrides_block'));
        const entrySourceBlock = /** @type {HTMLDivElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source_block'));
        const entrySource = /** @type {HTMLSpanElement} */(document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_source'));

        nameField.value = '';
        roleField.selectedIndex = 0;
        promptField.value = '';
        promptField.disabled = false;
        injectionPositionField.selectedIndex = 0;
        injectionPositionField.removeAttribute('disabled');
        injectionDepthField.value = DEFAULT_DEPTH.toString();
        injectionOrderField.value = DEFAULT_ORDER.toString();
        injectionTriggerField.value = '';
        this.setEditFormBlockVisibility(injectionDepthBlock, true);
        this.setEditFormBlockVisibility(injectionOrderBlock, true);
        this.setEditFormBlockVisibility(forbidOverridesBlock, true);
        forbidOverridesField.checked = false;
        entrySourceBlock.style.display = 'none';
        entrySource.textContent = '';

        roleField.disabled = false;
    }

    clearInspectForm() {
        const inspectArea = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_inspect');
        inspectArea.style.display = 'none';
        const messageList = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_inspect_list');
        messageList.innerHTML = '';
    }

    /**
     * Returns a full list of prompts whose content markers have been substituted.
     * @param {string} generationType - The type of generation, e.g., 'continue' or 'quiet'.
     * @returns {PromptCollection} A PromptCollection object
     */
    getPromptCollection(generationType) {
        generationType = String(generationType || 'normal').toLowerCase().trim();
        const promptCollection = new PromptCollection();
        const promptOrder = this.getPromptOrderForCharacter(this.activeCharacter);
        const runtimePreparedPromptContent = new Map();

        promptOrder.forEach(entry => {
            const prompt = this.getPromptById(entry.identifier);
            const allowedTrigger = entry.enabled && this.shouldTrigger(prompt, generationType);

            if (!prompt) {
                return;
            }

            if (allowedTrigger) {
                const preparedPrompt = this.preparePrompt(prompt);
                // SillyBunny: kept so the source token pass does not evaluate the same macros again.
                runtimePreparedPromptContent.set(prompt.identifier, { source: prompt.content, content: preparedPrompt.content });
                promptCollection.add(preparedPrompt);
            } else if (entry.identifier === 'main') {
                // Some extensions require main prompt to be present for relative inserts.
                // So we make a GMO-free vegan replacement.
                const replacementPrompt = structuredClone(prompt);
                replacementPrompt.content = '';
                promptCollection.add(this.preparePrompt(replacementPrompt));
            }
        });

        this.runtimePreparedPromptContent = runtimePreparedPromptContent;
        this.runtimePreparedPromptCharacter = this.activeCharacter;
        return promptCollection;
    }

    /**
     * Checks if a prompt should be triggered based on its injection triggers.
     * @param {Prompt} prompt - The prompt to check.
     * @param {string} generationType - The type of generation to check against.
     * @returns {boolean} True if the prompt should be triggered, false otherwise.
     */
    shouldTrigger(prompt, generationType) {
        if (!Array.isArray(prompt?.injection_trigger)) return true;
        if (!prompt.injection_trigger.length) return true;
        return prompt.injection_trigger.includes(generationType);
    }

    /**
     * Setter for messages property
     *
     * @param {import('./openai.js').MessageCollection} messages
     */
    setMessages(messages) {
        this.messages = messages;
    }

    /**
     * Set and process a finished chat completion object
     *
     * @param {import('./openai.js').ChatCompletion} chatCompletion
     */
    setChatCompletion(chatCompletion) {
        const messages = chatCompletion.getMessages();

        this.setMessages(messages);
        this.runtimeAgentMessages = chatCompletion.getRuntimeAgentMessages();
        if (this.selectedPromptId === RUNTIME_AGENTS_IDENTIFIER && this.activePopupArea === 'inspect') {
            const messageList = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_inspect_list');
            if (messageList) {
                messageList.innerHTML = '';
                this.loadMessagesIntoInspectForm(this.runtimeAgentMessages);
            }
        }
        this.populateTokenCounts(messages);
        this.overriddenPrompts = chatCompletion.getOverriddenPrompts();
    }

    /**
     * Populates the token handler
     *
     * @param {import('./openai.js').MessageCollection} messages
     */
    populateTokenCounts(messages) {
        this.tokenHandler.resetCounts();
        this.promptTokenCounts = getPromptDisplayTokenCounts(messages);
        const counts = this.tokenHandler.getCounts();
        messages.getCollection().forEach(message => {
            counts[message.identifier] = message.getTokens();
        });

        this.tokenUsage = this.tokenHandler.getTotal();

        this.log('Updated token usage with ' + this.tokenUsage);
    }

    hasRuntimePromptTokenCounts() {
        return Object.values(this.promptTokenCounts ?? {}).some(tokens => Number(tokens) > 0);
    }

    getActivePromptTokenCounts() {
        if (!this.hasRuntimePromptTokenCounts()) {
            return this.sourcePromptTokenCounts;
        }

        return mergePromptTokenCounts(this.sourcePromptTokenCounts, this.promptTokenCounts);
    }

    getDisplayTokenUsage() {
        return this.hasRuntimePromptTokenCounts() ? this.tokenUsage : this.sourcePromptTokenUsage;
    }

    getInChatAgentTokenUsage() {
        return resolveInChatAgentTokenUsage(this.runtimeAgentMessages, this.getActivePromptTokenCounts());
    }

    async populateSourcePromptTokenCounts(renderRequestId = this.renderRequestId) {
        // Started before any early return so an empty pass also releases the previous memo.
        const isCommentOnlySourceContent = this.startCommentOnlySourcePass();
        if (!this.activeCharacter || !this.tokenHandler) {
            // SillyBunny: only the newest render clears the counts, so a superseded pass cannot wipe the newer one's.
            if (this.#isRenderCurrent(renderRequestId)) {
                this.sourcePromptTokenCounts = {};
                this.sourcePromptTokenUsage = 0;
            }
            return;
        }

        // Runtime counts miss prompts that never join the message tree under their own
        // identifier: in-chat injections are squashed into the chat history, and prompts
        // whose content substitutes to an empty string (e.g. variable setters) count as
        // zero. Estimate those from their source content; for the latter, count the raw
        // content so the entry's size is visible at all — except pure comments, which
        // send nothing anywhere and keep showing '-'.
        // Reuse the runtime pass's substitution while its counts are shown: evaluating the
        // macros again here doubles the work on large presets and re-runs setters on render.
        // Only reuse it for the character it was prepared for: {{char}} and group macros differ.
        const hasRuntimeCounts = this.hasRuntimePromptTokenCounts();
        const runtimeCounts = hasRuntimeCounts ? this.promptTokenCounts : {};
        const runtimePreparedContent = hasRuntimeCounts && this.runtimePreparedPromptCharacter === this.activeCharacter
            ? this.runtimePreparedPromptContent
            : null;
        const rawContentFallbacks = new Set();
        // SillyBunny: evaluate trigger-scoped prompts against normal generation instead of undefined so source token counts do not display '-'.
        const prompts = this.getPromptsForCharacter(this.activeCharacter, true)
            .filter(prompt => this.shouldTrigger(prompt, 'normal'))
            .filter(prompt => !(Number(runtimeCounts[prompt.identifier]) > 0))
            .map(prompt => {
                const runtimePrepared = getRuntimePreparedPromptContent(runtimePreparedContent, prompt);
                const prepared = runtimePrepared ? new Prompt(prompt) : this.preparePrompt(prompt);
                if (runtimePrepared) {
                    prepared.content = runtimePrepared.content;
                }
                if (!prepared.content && typeof prompt.content === 'string' && prompt.content && !isCommentOnlySourceContent(prompt.identifier, prompt.content)) {
                    prepared.content = prompt.content;
                    rawContentFallbacks.add(prompt.identifier);
                }
                return prepared;
            });

        const nextSourcePromptTokenCounts = await getPromptSourceTokenCounts(prompts, message => this.tokenHandler.countUntrackedAsync(message));
        // SillyBunny: discard stale source token counts when a newer render supersedes this async pass.
        if (!this.#isRenderCurrent(renderRequestId)) {
            return;
        }
        this.sourcePromptTokenCounts = nextSourcePromptTokenCounts;
        // Raw-content fallbacks are display-only: their text reaches the request through
        // whichever prompt reads the variable, and is counted there.
        this.sourcePromptTokenUsage = Object.entries(this.sourcePromptTokenCounts).reduce((total, [identifier, tokens]) => {
            if (rawContentFallbacks.has(identifier)) {
                return total;
            }

            const tokenCount = Number(tokens);
            return total + (Number.isFinite(tokenCount) ? tokenCount : 0);
        }, 0);
    }

    /**
     * Empties, then re-assembles the container containing the prompt list.
     * @param {number} renderRequestId Current render request token.
     * @returns {Promise<boolean>} True when the current render completed.
     */
    async renderPromptManager(renderRequestId = this.renderRequestId) {
        if (!this.#isRenderCurrent(renderRequestId)) {
            return false;
        }
        // SillyBunny: keep the legacy shell once for contract controls, then skip repeated hidden rebuilds.
        const isPromptEditorOwned = this.#isPromptEditorOwned();
        if (isPromptEditorOwned && this.listElement && (this.activeCharacter === null || document.getElementById(`${this.configuration.prefix}prompt_manager_footer_append_prompt`))) {
            return true;
        }

        let selectedPromptIndex = 0;
        const existingAppendSelect = document.getElementById(`${this.configuration.prefix}prompt_manager_footer_append_prompt`);
        if (existingAppendSelect instanceof HTMLSelectElement) {
            selectedPromptIndex = existingAppendSelect.selectedIndex;
        }
        const promptManagerDiv = this.containerElement;

        const errorDiv = this.error ? `
                <div class="${this.configuration.prefix}prompt_manager_error">
                    <span class="fa-solid tooltip fa-triangle-exclamation text_danger"></span> ${DOMPurify.sanitize(this.error)}
                </div>
        ` : '';

        const totalActiveTokens = this.getDisplayTokenUsage();
        const totalAgentTokens = this.getInChatAgentTokenUsage();

        const headerHtml = await renderTemplateAsync('promptManagerHeader', { error: this.error, errorDiv, prefix: this.configuration.prefix, totalActiveTokens, totalAgentTokens, dragLocked: power_user.prompt_manager_drag_locked });
        if (!this.#isRenderCurrent(renderRequestId)) {
            return false;
        }

        let footerHtml = '';
        if (null !== this.activeCharacter) {
            let promptsHtml = '';
            if (!isPromptEditorOwned) {
                const prompts = [...this.serviceSettings.prompts]
                    .filter(prompt => prompt && !prompt?.system_prompt)
                    .sort((promptA, promptB) => promptA.name.localeCompare(promptB.name));
                // SillyBunny: escape prompt identifiers before interpolating them into option value attributes.
                promptsHtml = prompts.reduce((acc, prompt) => acc + `<option value="${escapeHtml(prompt.identifier)}">${escapeHtml(prompt.name)}</option>`, '');

                if (selectedPromptIndex > 0) {
                    selectedPromptIndex = Math.min(selectedPromptIndex, prompts.length - 1);
                }

                if (selectedPromptIndex === -1 && prompts.length) {
                    selectedPromptIndex = 0;
                }
            }

            footerHtml = await renderTemplateAsync('promptManagerFooter', { promptsHtml, prefix: this.configuration.prefix });
            if (!this.#isRenderCurrent(renderRequestId)) {
                return false;
            }
        }

        if (this.selectedPromptId && this.selectedPromptId !== RUNTIME_AGENTS_IDENTIFIER && !this.getPromptById(this.selectedPromptId)) {
            this.hidePopup();
            this.clearEditForm();
            this.clearInspectForm();
            this.selectedPromptId = null;
            this.activePopupArea = '';
        }

        this.restorePopupToOrigin();
        // SillyBunny: destroy the jQuery UI sortable widget before clearing innerHTML so its widget state and handlers do not leak.
        this.destroySortableList();
        promptManagerDiv.innerHTML = '';
        promptManagerDiv.insertAdjacentHTML('beforeend', headerHtml);

        this.listElement = promptManagerDiv.querySelector(`#${this.configuration.prefix}prompt_manager_list`);

        if (null !== this.activeCharacter) {
            const footerSlot = promptManagerDiv.querySelector(`.${this.configuration.prefix}prompt_manager_footer_slot`);
            footerSlot?.insertAdjacentHTML('beforeend', footerHtml);

            const footerDiv = promptManagerDiv.querySelector(`.${this.configuration.prefix}prompt_manager_footer`);
            if (!(footerDiv instanceof HTMLElement)) {
                this.bindDrawerPersistence();
                this.bindDragLockButton();
                return true;
            }

            footerDiv?.querySelector('#prompt-manager-reset-character')?.addEventListener('click', this.handleCharacterReset);
            footerDiv.querySelector('.menu_button:nth-child(2)').addEventListener('click', this.handleAppendPrompt);
            footerDiv.querySelector('.caution').addEventListener('click', this.handleDeletePrompt);
            footerDiv.querySelector('.menu_button:last-child').addEventListener('click', this.handleNewPrompt);
            footerDiv.querySelector('select').selectedIndex = selectedPromptIndex;

            // Add prompt export dialogue and options
            footerDiv.querySelector('#prompt-manager-import').addEventListener('click', this.handleImport);
            footerDiv.querySelector('#prompt-manager-export').addEventListener('click', this.handleFullExport);
        }

        this.bindDrawerPersistence();
        this.bindDragLockButton();
        this.syncPopupPlacement();
        this.syncEditorPaneState();
        this.syncListSelection();
        return true;
    }

    bindDragLockButton() {
        const dragLockButton = this.containerElement?.querySelector(`#${this.configuration.prefix}prompt_manager_drag_lock`);
        if (!(dragLockButton instanceof HTMLElement)) {
            return;
        }

        dragLockButton.addEventListener('click', (event) => {
            event.preventDefault();
            event.stopPropagation();
            power_user.prompt_manager_drag_locked = !power_user.prompt_manager_drag_locked;
            this.updateDragLockState();
            saveSettingsDebounced();
        });
    }

    /**
     * Empties, then re-assembles the prompt list
     * @param {number} renderRequestId Current render request token.
     * @returns {Promise<boolean>} True when the current render completed.
     */
    async renderPromptManagerListItems(renderRequestId = this.renderRequestId) {
        if (!this.serviceSettings.prompts || !this.#isRenderCurrent(renderRequestId)) return false;
        // SillyBunny: skip hidden legacy list construction when SillyBunny's prompt editor owns the tab.
        if (this.#isPromptEditorOwned()) {
            return true;
        }

        const promptManagerList = this.listElement;
        if (!(promptManagerList instanceof HTMLElement)) return false;

        const { prefix } = this.configuration;
        const displayTokenCounts = this.getActivePromptTokenCounts();

        let listItemHtml = await renderTemplateAsync('promptManagerListHeader', { prefix });
        if (!this.#isRenderCurrent(renderRequestId) || promptManagerList !== this.listElement) {
            return false;
        }

        this.getPromptsForCharacter(this.activeCharacter).forEach(prompt => {
            if (!prompt) return;

            const listEntry = this.getPromptOrderEntry(this.activeCharacter, prompt.identifier);
            const enabledClass = listEntry.enabled ? '' : `${prefix}prompt_manager_prompt_disabled`;
            const draggableClass = `${prefix}prompt_manager_prompt_draggable`;
            const markerClass = prompt.marker ? `${prefix}prompt_manager_marker` : '';
            const tokens = displayTokenCounts?.[prompt.identifier] ?? this.tokenHandler?.getCounts()[prompt.identifier] ?? 0;

            // Warn the user if the chat history goes below certain token thresholds.
            let warningClass = '';
            let warningTitle = '';

            const tokenBudget = this.serviceSettings.openai_max_context - this.serviceSettings.openai_max_tokens;
            if (this.tokenUsage > tokenBudget * 0.8 &&
                'chatHistory' === prompt.identifier) {
                const warningThreshold = this.configuration.warningTokenThreshold;
                const dangerThreshold = this.configuration.dangerTokenThreshold;

                if (tokens <= dangerThreshold) {
                    warningClass = 'fa-solid tooltip fa-triangle-exclamation text_danger';
                    warningTitle = 'Very little of your chat history is being sent, consider deactivating some other prompts.';
                } else if (tokens <= warningThreshold) {
                    warningClass = 'fa-solid tooltip fa-triangle-exclamation text_warning';
                    warningTitle = 'Only a few messages worth chat history are being sent.';
                }
            }

            const calculatedTokens = tokens ? tokens : '-';

            let detachSpanHtml = '';
            if (this.isPromptDeletionAllowed(prompt)) {
                detachSpanHtml = `
                    <span title="Remove" class="prompt-manager-detach-action caution fa-solid fa-chain-broken fa-xs"></span>
                `;
            } else {
                detachSpanHtml = '<span class="prompt-manager-control-placeholder" aria-hidden="true"></span>';
            }

            let editSpanHtml = '';
            let sendToAgentsSpanHtml = '';
            if (!prompt.marker) {
                sendToAgentsSpanHtml = '<span title="Send to In-Chat Agents" class="prompt-manager-send-to-agents-action fa-solid fa-paper-plane fa-xs"></span>';
            } else {
                sendToAgentsSpanHtml = '<span class="prompt-manager-control-placeholder" aria-hidden="true"></span>';
            }
            if (this.isPromptEditAllowed(prompt)) {
                editSpanHtml = `
                    <span title="edit" class="prompt-manager-edit-action fa-solid fa-pencil fa-xs"></span>
                `;
            } else {
                editSpanHtml = '<span class="prompt-manager-control-placeholder" aria-hidden="true"></span>';
            }

            let toggleSpanHtml = '';
            if (this.isPromptToggleAllowed(prompt)) {
                toggleSpanHtml = `
                    <span class="prompt-manager-toggle-action ${listEntry.enabled ? 'fa-solid fa-toggle-on' : 'fa-solid fa-toggle-off'}"></span>
                `;
            } else {
                toggleSpanHtml = '<span class="prompt-manager-control-placeholder" aria-hidden="true"></span>';
            }

            const encodedName = escapeHtml(prompt.name);
            const isMarkerPrompt = prompt.marker && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE;
            const isSystemPrompt = !prompt.marker && prompt.system_prompt && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE && !prompt.forbid_overrides;
            const isImportantPrompt = !prompt.marker && prompt.system_prompt && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE && prompt.forbid_overrides;
            const isUserPrompt = !prompt.marker && !prompt.system_prompt && prompt.injection_position !== INJECTION_POSITION.ABSOLUTE;
            const isInjectionPrompt = prompt.injection_position === INJECTION_POSITION.ABSOLUTE;
            const isOverriddenPrompt = Array.isArray(this.overriddenPrompts) && this.overriddenPrompts.includes(prompt.identifier);
            const importantClass = isImportantPrompt ? `${prefix}prompt_manager_important` : '';
            const selectedClass = this.selectedPromptId === prompt.identifier && this.activePopupArea ? `${prefix}prompt_manager_prompt_selected` : '';
            const iconLookup = prompt.role === 'system' && (prompt.marker || prompt.system_prompt) ? '' : prompt.role;

            //add role icons to the right of prompt name
            const promptRoles = {
                assistant: { roleIcon: 'fa-robot', roleTitle: 'Prompt will be sent as Assistant' },
                user: { roleIcon: 'fa-user', roleTitle: 'Prompt will be sent as User' },
            };
            const roleIcon = promptRoles[iconLookup]?.roleIcon || '';
            const roleTitle = promptRoles[iconLookup]?.roleTitle || '';

            listItemHtml += `
                <li class="${prefix}prompt_manager_prompt ${draggableClass} ${enabledClass} ${markerClass} ${importantClass} ${selectedClass}" data-pm-identifier="${escapeHtml(prompt.identifier)}">
                    <span class="drag-handle">☰</span>
                    <span class="${prefix}prompt_manager_prompt_name" data-pm-name="${encodedName}">
                        ${isMarkerPrompt ? '<span class="fa-fw fa-solid fa-thumb-tack" title="Marker"></span>' : ''}
                        ${isSystemPrompt ? '<span class="fa-fw fa-solid fa-square-poll-horizontal" title="Global Prompt"></span>' : ''}
                        ${isImportantPrompt ? '<span class="fa-fw fa-solid fa-star" title="Important Prompt"></span>' : ''}
                        ${isUserPrompt ? '<span class="fa-fw fa-solid fa-asterisk" title="Preset Prompt"></span>' : ''}
                        ${isInjectionPrompt ? '<span class="fa-fw fa-solid fa-syringe" title="In-Chat Injection"></span>' : ''}
                        ${this.isPromptInspectionAllowed(prompt) ? `<a title="${encodedName}" class="prompt-manager-inspect-action" role="button" tabindex="0">${encodedName}</a>` : `<span title="${encodedName}">${encodedName}</span>`}
                        ${roleIcon ? `<span data-role="${escapeHtml(prompt.role)}" class="fa-xs fa-solid ${roleIcon}" title="${roleTitle}"></span>` : ''}
                        ${isInjectionPrompt ? `<small class="prompt-manager-injection-depth">@ ${escapeHtml(prompt.injection_depth.toString())}</small>` : ''}
                        ${isOverriddenPrompt ? '<small class="fa-solid fa-address-card prompt-manager-overridden" title="Pulled from a character card"></small>' : ''}
                    </span>
                    <span>
                            <span class="prompt_manager_prompt_controls">
                                ${sendToAgentsSpanHtml}
                                ${detachSpanHtml}
                                ${editSpanHtml}
                                ${toggleSpanHtml}
                            </span>
                    </span>

                    <span class="prompt_manager_prompt_tokens" data-pm-tokens="${calculatedTokens}"><span class="${warningClass}" title="${warningTitle}"> </span>${calculatedTokens}</span>
                </li>
            `;
        });

        const runtimeAgentTokens = this.getInChatAgentTokenUsage();
        const runtimeSelectedClass = this.selectedPromptId === RUNTIME_AGENTS_IDENTIFIER && this.activePopupArea
            ? `${prefix}prompt_manager_prompt_selected`
            : '';
        listItemHtml += `
            <li class="${prefix}prompt_manager_prompt ${prefix}prompt_manager_marker prompt-manager-runtime-row ${runtimeSelectedClass}" data-pm-identifier="${RUNTIME_AGENTS_IDENTIFIER}" data-pm-runtime="true">
                <span class="${prefix}prompt_manager_prompt_name" data-pm-name="Agents">
                    <span class="fa-fw fa-solid fa-robot" aria-hidden="true"></span>
                    <a title="Agents" class="prompt-manager-inspect-action" role="button" tabindex="0">Agents</a>
                </span>
                <span class="prompt_manager_prompt_tokens" data-pm-tokens="${runtimeAgentTokens || '-'}">${runtimeAgentTokens || '-'}</span>
            </li>
        `;

        if (!this.#isRenderCurrent(renderRequestId) || promptManagerList !== this.listElement) {
            return false;
        }

        promptManagerList.innerHTML = '';
        promptManagerList.insertAdjacentHTML('beforeend', listItemHtml);

        // Now that the new elements are in the DOM, you can add the event listeners.
        Array.from(promptManagerList.getElementsByClassName('prompt-manager-detach-action')).forEach(el => {
            el.addEventListener('click', this.handleDetach);
        });

        Array.from(promptManagerList.getElementsByClassName('prompt-manager-inspect-action')).forEach(el => {
            el.addEventListener('click', this.handleInspect);
            el.addEventListener('keydown', this.handleInspectKeydown);
        });

        Array.from(promptManagerList.getElementsByClassName('prompt-manager-edit-action')).forEach(el => {
            el.addEventListener('click', this.handleEdit);
        });

        Array.from(promptManagerList.querySelectorAll('.prompt-manager-toggle-action')).forEach(el => {
            el.addEventListener('click', this.handleToggle);
        });

        Array.from(promptManagerList.getElementsByClassName('prompt-manager-send-to-agents-action')).forEach(el => {
            el.addEventListener('click', this.handleSendToAgents);
        });

        Array.from(promptManagerList.getElementsByClassName(`${prefix}prompt_manager_prompt`)).forEach(el => {
            el.addEventListener('click', this.handlePromptRowClick, true);
        });

        this.syncListSelection();
        return true;
    }

    /**
     * Writes the passed data to a json file
     *
     * @param data
     * @param type
     * @param name
     */
    export(data, type, name = 'export') {
        const promptExport = {
            version: this.configuration.version,
            type: type,
            data: data,
        };

        const serializedObject = JSON.stringify(promptExport, null, 4);
        const blob = new Blob([serializedObject], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const downloadLink = document.createElement('a');
        downloadLink.href = url;

        const dateString = this.getFormattedDate();
        downloadLink.download = `${name}-${dateString}.json`;

        downloadLink.click();

        URL.revokeObjectURL(url);
    }

    /**
     * Imports a json file with prompts and an optional prompt list for the active character
     *
     * @param importData
     */
    import(importData) {
        const mergeKeepNewer = (prompts, newPrompts) => {
            let merged = [...prompts, ...newPrompts];

            let map = new Map();
            for (let obj of merged) {
                map.set(obj.identifier, obj);
            }

            merged = Array.from(map.values());

            return merged;
        };

        const controlObj = {
            version: 1,
            type: '',
            data: {
                prompts: [],
                prompt_order: null,
            },
        };

        if (false === this.validateObject(controlObj, importData)) {
            toastr.warning(t`Could not import prompts. Export failed validation.`);
            return;
        }

        const prompts = mergeKeepNewer(this.serviceSettings.prompts, importData.data.prompts);

        this.setPrompts(prompts);
        this.log('Prompt import succeeded');

        const replacePromptOrder = (character, importedOrder) => {
            if (!character || !Array.isArray(importedOrder)) {
                return false;
            }
            const nextOrder = structuredClone(importedOrder);
            const existingList = this.serviceSettings.prompt_order.find(list => String(list.character_id) === String(character.id));
            if (existingList) {
                if (Array.isArray(existingList.order)) {
                    // SillyBunny: splice in place instead of Object.assign so importing a shorter order truncates trailing entries.
                    existingList.order.splice(0, existingList.order.length, ...nextOrder);
                } else {
                    existingList.order = nextOrder;
                }
            } else {
                this.addPromptOrderForCharacter(character, nextOrder);
            }
            return true;
        };

        if ('global' === this.configuration.promptOrder.strategy) {
            if (replacePromptOrder({ id: this.configuration.promptOrder.dummyId }, importData.data.prompt_order)) {
                this.log('Prompt order import succeeded');
            }
        } else if ('character' === this.configuration.promptOrder.strategy) {
            if ('character' === importData.type && replacePromptOrder(this.activeCharacter, importData.data.prompt_order)) {
                this.log(`Prompt order import for character ${this.activeCharacter.name} succeeded`);
            }
        } else {
            throw new Error('Prompt order strategy not supported.');
        }

        toastr.success(t`Prompt import complete.`);
        this.saveServiceSettings().then(() => this.render());
    }

    /**
     * Helper function to check whether the structure of object matches controlObj
     *
     * @param controlObj
     * @param object
     * @returns {boolean}
     */
    validateObject(controlObj, object) {
        for (let key in controlObj) {
            if (!Object.hasOwn(object, key)) {
                if (controlObj[key] === null) continue;
                else return false;
            }

            if (typeof controlObj[key] === 'object' && controlObj[key] !== null) {
                if (typeof object[key] !== 'object') return false;
                if (!this.validateObject(controlObj[key], object[key])) return false;
            } else {
                if (typeof object[key] !== typeof controlObj[key]) return false;
            }
        }

        return true;
    }

    /**
     * Get current date as mm/dd/YYYY
     *
     * @returns {`${string}_${string}_${string}`}
     */
    getFormattedDate() {
        const date = new Date();
        let month = String(date.getMonth() + 1);
        let day = String(date.getDate());
        const year = String(date.getFullYear());

        if (month.length < 2) month = '0' + month;
        if (day.length < 2) day = '0' + day;

        return `${month}_${day}_${year}`;
    }

    // SillyBunny: tears down the jQuery UI sortable widget, so rebuilt lists do not stack handlers.
    destroySortableList() {
        const $promptList = this.listElement
            ? $(this.listElement)
            : $(`#${this.configuration.prefix}prompt_manager_list`);
        if ($promptList.length && typeof $promptList.sortable === 'function' && ($promptList.data('ui-sortable') || $promptList.hasClass('ui-sortable'))) {
            $promptList.sortable('destroy');
        }
    }

    /**
     * Makes the prompt list draggable and handles swapping of two entries in the list.
     * @typedef {Object} Entry
     * @property {string} identifier
     * @returns {void}
     */
    makeDraggable() {
        // SillyBunny: skip hidden jQuery UI sortable initialization when SillyBunny's prompt editor owns the tab.
        if (this.#isPromptEditorOwned()) {
            return;
        }
        // SillyBunny: destroy any existing sortable widget before re-initializing so listeners do not accumulate.
        this.destroySortableList();
        $(`#${this.configuration.prefix}prompt_manager_list`).sortable({
            delay: this.configuration.sortableDelay,
            handle: isMobile() ? '.drag-handle' : null,
            items: `.${this.configuration.prefix}prompt_manager_prompt_draggable`,
            update: (event, ui) => {
                const promptOrder = this.getPromptOrderForCharacter(this.activeCharacter);
                const promptListElement = $(`#${this.configuration.prefix}prompt_manager_list`).sortable('toArray', { attribute: 'data-pm-identifier' });
                const updatedPromptOrder = reorderPromptOrder(promptOrder, promptListElement);

                this.removePromptOrderForCharacter(this.activeCharacter);
                this.addPromptOrderForCharacter(this.activeCharacter, updatedPromptOrder);

                this.log(`Prompt order updated for ${this.activeCharacter.name}.`);

                this.saveServiceSettings();
                this.renderDebounced(false);
            },
        });
        this.updateDragLockState();
    }

    updateDragLockState() {
        const locked = Boolean(power_user.prompt_manager_drag_locked);
        const promptList = this.listElement ?? this.containerElement?.querySelector(`#${this.configuration.prefix}prompt_manager_list`);
        const $promptList = $(`#${this.configuration.prefix}prompt_manager_list`);

        if ($promptList.length && $promptList.data('ui-sortable')) {
            $promptList.sortable(locked ? 'disable' : 'enable');
        }

        if (promptList instanceof HTMLElement) {
            promptList.classList.toggle('prompt-manager-drag-locked', locked);
            promptList.classList.toggle('prompt-manager-drag-unlocked', !locked);
        }

        const dragLockButton = this.containerElement?.querySelector(`#${this.configuration.prefix}prompt_manager_drag_lock`);
        if (dragLockButton instanceof HTMLElement) {
            dragLockButton.classList.toggle('toggled', locked);
            dragLockButton.setAttribute('aria-pressed', String(locked));

            const icon = dragLockButton.querySelector('i');
            if (icon instanceof HTMLElement) {
                icon.classList.toggle('fa-lock', locked);
                icon.classList.toggle('fa-unlock', !locked);
            }
        }

        this.log(`Prompt reordering ${locked ? 'locked' : 'unlocked'}.`);
    }

    // SillyBunny: popup focus and scroll timers are tracked, so a close or reopen can cancel the pending ones.
    clearPopupTimers() {
        if (this.popupFocusTimerId !== null) {
            window.clearTimeout(this.popupFocusTimerId);
            this.popupFocusTimerId = null;
        }
        if (this.popupScrollResetTimerId !== null) {
            window.clearTimeout(this.popupScrollResetTimerId);
            this.popupScrollResetTimerId = null;
        }
    }

    /**
     * Slides down the edit form and adds the class 'openDrawer' to the first element of '#openai_prompt_manager_popup'.
     * @returns {void}
     */
    showPopup(area = 'edit') {
        // SillyBunny: clear pending popup timers before reopening so an earlier open cannot steal focus or reset scroll in the new area.
        this.clearPopupTimers();
        this.activePopupArea = area;
        this.syncPopupPlacement();

        const areaElement = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_' + area);
        const popup = this.getPopupElement();

        if (!(areaElement instanceof HTMLElement) || !(popup instanceof HTMLElement)) {
            return;
        }

        ['edit', 'inspect', 'preview'].forEach(areaName => {
            const element = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_' + areaName);
            if (element instanceof HTMLElement) {
                element.style.display = 'none';
            }
        });

        const tabsElement = document.getElementById(this.configuration.prefix + 'prompt_manager_popup_tabs');
        if (tabsElement instanceof HTMLElement) {
            tabsElement.style.display = ['edit', 'preview'].includes(area) ? 'flex' : 'none';
        }

        areaElement.style.display = 'flex';

        if (this.isDesktopSplitLayout()) {
            popup.style.display = 'block';
            popup.classList.add('openDrawer');
        } else {
            $('#' + this.configuration.prefix + 'prompt_manager_popup').first()
                .slideDown(200, 'swing')
                .addClass('openDrawer');
        }

        this.syncEditorPaneState();
        this.syncListSelection();
        this.syncPreviewTabState(area);

        if (area === 'preview') {
            this.updatePromptPreview();
        }

        // SillyBunny: the delayed focus runs only while the same area is still shown.
        this.popupFocusTimerId = window.setTimeout(() => {
            this.popupFocusTimerId = null;
            if (!this.isPopupVisible() || this.activePopupArea !== area) {
                return;
            }
            const focusTarget = area === 'edit'
                ? document.getElementById(this.configuration.prefix + 'prompt_manager_popup_entry_form_prompt')
                : document.getElementById(this.configuration.prefix + 'prompt_manager_popup_' + area + '_close_button')
                    || document.getElementById(this.configuration.prefix + 'prompt_manager_popup_close_button');

            // SillyBunny: do not auto-focus the prompt textarea on touch devices.
            if (focusTarget instanceof HTMLElement && !shouldSkipAutoFocus(focusTarget)) {
                focusTarget.focus({ preventScroll: true });

                if (focusTarget instanceof HTMLTextAreaElement) {
                    const length = focusTarget.value.length;
                    focusTarget.setSelectionRange(length, length);
                }
            }
        }, 240);

        // Scroll to top of edit form on mobile
        if (!this.isDesktopSplitLayout() && window.matchMedia('(max-width: 768px)').matches) {
            // SillyBunny: the delayed scroll reset runs only while the popup is still visible.
            this.popupScrollResetTimerId = window.setTimeout(() => {
                this.popupScrollResetTimerId = null;
                if (!this.isPopupVisible()) {
                    return;
                }
                if (popup) {
                    popup.scrollTop = 0;
                    const shellScroller = popup.closest('.sb-shell-scroller');
                    if (shellScroller) {
                        shellScroller.scrollTop = 0;
                    }
                    window.dispatchEvent(new CustomEvent('sb-mobile-viewport-reset'));
                }
            }, 250); // Wait for slideDown animation
        }
    }

    /**
     * Slides up the edit form and removes the class 'openDrawer' from the first element of '#openai_prompt_manager_popup'.
     * @returns {void}
     */
    hidePopup() {
        // SillyBunny: clear pending popup timers on close so delayed focus or scroll resets do not run after the popup hides.
        this.clearPopupTimers();
        const popup = this.getPopupElement();

        if (!(popup instanceof HTMLElement)) {
            return;
        }

        if (this.isDesktopSplitLayout()) {
            popup.style.display = 'none';
            popup.classList.remove('openDrawer');
            this.syncEditorPaneState();
            this.syncListSelection();
            return;
        }

        $('#' + this.configuration.prefix + 'prompt_manager_popup').first()
            .slideUp(200, 'swing', () => window.dispatchEvent(new CustomEvent('sb-mobile-viewport-reset')))
            .removeClass('openDrawer');
        this.syncEditorPaneState();
        this.syncListSelection();
    }

    /**
     * Quick uuid4 implementation
     * @returns {string} A string representation of an uuid4
     */
    getUuidv4() {
        return uuidv4();
    }

    /**
     * Write to console with prefix
     *
     * @param output
     */
    log(output) {
        if (power_user.console_log_prompts) console.log('[PromptManager] ' + output);
    }

    /**
     * Start a profiling task
     *
     * @param identifier
     */
    profileStart(identifier) {
        if (power_user.console_log_prompts) console.time(identifier);
    }

    /**
     * End a profiling task
     *
     * @param identifier
     */
    profileEnd(identifier) {
        if (power_user.console_log_prompts) {
            this.log('Profiling of "' + identifier + '" finished. Result below.');
            console.timeEnd(identifier);
        }
    }
}

const chatCompletionDefaultPrompts = {
    'prompts': [
        {
            'name': 'Main Prompt',
            'system_prompt': true,
            'role': 'system',
            'content': 'Write {{char}}\'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}.',
            'identifier': 'main',
        },
        {
            'name': 'Auxiliary Prompt',
            'system_prompt': true,
            'role': 'system',
            'content': '',
            'identifier': 'nsfw',
        },
        {
            'identifier': 'dialogueExamples',
            'name': 'Chat Examples',
            'system_prompt': true,
            'marker': true,
        },
        {
            'name': 'Post-History Instructions',
            'system_prompt': true,
            'role': 'system',
            'content': '',
            'identifier': 'jailbreak',
        },
        {
            'identifier': 'chatHistory',
            'name': 'Chat History',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'worldInfoAfter',
            'name': 'World Info (after)',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'worldInfoBefore',
            'name': 'World Info (before)',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'enhanceDefinitions',
            'role': 'system',
            'name': 'Enhance Definitions',
            'content': 'If you have more knowledge of {{char}}, add to the character\'s lore and personality to enhance them but keep the Character Sheet\'s definitions absolute.',
            'system_prompt': true,
            'marker': false,
        },
        {
            'identifier': 'charDescription',
            'name': 'Char Description',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'charPersonality',
            'name': 'Char Personality',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'scenario',
            'name': 'Scenario',
            'system_prompt': true,
            'marker': true,
        },
        {
            'identifier': 'personaDescription',
            'name': 'Persona Description',
            'system_prompt': true,
            'marker': true,
        },
    ],
};

const promptManagerDefaultPromptOrders = {
    'prompt_order': [],
};

const promptManagerDefaultPromptOrder = [
    {
        'identifier': 'main',
        'enabled': true,
    },
    {
        'identifier': 'worldInfoBefore',
        'enabled': true,
    },
    {
        'identifier': 'personaDescription',
        'enabled': true,
    },
    {
        'identifier': 'charDescription',
        'enabled': true,
    },
    {
        'identifier': 'charPersonality',
        'enabled': true,
    },
    {
        'identifier': 'scenario',
        'enabled': true,
    },
    {
        'identifier': 'enhanceDefinitions',
        'enabled': false,
    },
    {
        'identifier': 'nsfw',
        'enabled': true,
    },
    {
        'identifier': 'worldInfoAfter',
        'enabled': true,
    },
    {
        'identifier': 'dialogueExamples',
        'enabled': true,
    },
    {
        'identifier': 'chatHistory',
        'enabled': true,
    },
    {
        'identifier': 'jailbreak',
        'enabled': true,
    },
];

export {
    PromptManager,
    registerPromptManagerMigration,
    chatCompletionDefaultPrompts,
    promptManagerDefaultPromptOrders,
    Prompt,
};
