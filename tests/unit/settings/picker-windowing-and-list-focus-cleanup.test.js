import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterEach, describe, expect, jest, test } from '@jest/globals';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const readPublic = relPath => readFileSync(path.join(repoRoot, 'public', relPath), 'utf8');

// Seed minimal localStorage so i18n module load stays quiet in Node Jest.
if (!global.localStorage) {
    global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}

// i18n.js creates its MutationObserver while the module loads, and Node has none.
if (!global.MutationObserver) {
    global.MutationObserver = class {
        observe() {}
        disconnect() {}
        takeRecords() { return []; }
    };
}

const originalGlobals = {
    document: global.document,
    window: global.window,
    HTMLElement: global.HTMLElement,
    Element: global.Element,
    MutationObserver: global.MutationObserver,
    localStorage: global.localStorage,
    fetch: global.fetch,
    scheduler: global.scheduler,
    $: global.$,
};

afterEach(() => {
    jest.clearAllMocks();
    global.document = originalGlobals.document;
    global.window = originalGlobals.window;
    global.HTMLElement = originalGlobals.HTMLElement;
    global.Element = originalGlobals.Element;
    global.MutationObserver = originalGlobals.MutationObserver;
    global.localStorage = originalGlobals.localStorage;
    global.fetch = originalGlobals.fetch;
    global.scheduler = originalGlobals.scheduler;
    global.$ = originalGlobals.$;
});

describe('picker windowing, list-focus cleanup and CSS hazards', () => {
    test('picker windowing, folder/tag focus cleanup, settings panel memoization, agent-list visibility gate, QuickReply & CSS hazards', () => {
        const pickerSrc = readPublic('scripts/sillybunny-editor/picker.js');
        expect(pickerSrc).toContain('RETAINED_ROWS_LIMIT');
        expect(pickerSrc).toContain('renderPagedOptions');
        expect(pickerSrc).toContain('reconcileChildren');

        const folderSrc = readPublic('scripts/sillybunny-folder-manager.js');
        expect(folderSrc).toContain('focusHandle.destroy()');
        expect(folderSrc).toContain('createDocumentFragment');

        const tagSrc = readPublic('scripts/sillybunny-tag-manager.js');
        expect(tagSrc).toContain('memberFocusHandle?.destroy()');
        expect(tagSrc).toContain('focusHandle.destroy()');
        expect(tagSrc).toContain('new Set(Object.entries(state.tagMap)');
        expect(tagSrc).toContain('createDocumentFragment');

        const tabsSrc = readPublic('scripts/sillybunny-tabs.js');
        const presentationSrc = readPublic('scripts/sillybunny-settings-presentation.js');
        expect(tabsSrc).toContain('composeSettingsPanel(');
        expect(presentationSrc).toContain('sbNormalizedSettingsPanels');
        expect(tabsSrc).toContain('disconnectExtensionSettingsObservers()');
        expect(tabsSrc).toContain('reconnectExtensionSettingsObservers()');

        const agentSrc = readPublic('scripts/extensions/in-chat-agents/ui/agent-list.js');
        expect(agentSrc).toContain('dirtyWhileHidden');
        expect(agentSrc).toContain('!controller.isVisible()');

        const qrJs = readPublic('scripts/extensions/quick-reply/src/QuickReply.js');
        expect(qrJs).toContain('loadQrEditorTemplateHtml');
        expect(qrJs).toContain('sb-qr-modal-editor-popup');
        // Upstream #6284 releases the send-textarea listener and the position clone when the editor popup closes,
        // instead of watching the body with MutationObservers.
        expect(qrJs).toContain('inputOg?.removeEventListener(\'input\', inputOgListener)');
        expect(qrJs).toContain('this.clone?.remove()');
        expect(qrJs).not.toContain('inputOgMo');
        expect(qrJs).not.toContain('cloneObserver');
        expect(qrJs).not.toContain('updateSyntaxLoop');

        const qrCss = readPublic('scripts/extensions/quick-reply/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
        expect(qrCss).not.toContain(':has(#qr--modalEditor');
        expect(qrCss).toContain('.sb-qr-modal-editor-popup');
        expect(qrCss).toContain('-webkit-backdrop-filter: unset;');
        expect(qrCss).toContain('backdrop-filter: unset;');

        const archiveSrc = readPublic('scripts/extensions/sillybunny-chats-archive/index.js');
        expect(archiveSrc).toContain('isButtonMounted');
        expect(archiveSrc).toContain('observer.observe(buttonContainer, { childList: true })');

        const brandsCss = readPublic('css/brands.min.css');
        expect(brandsCss).toContain('font-display:swap');
        expect(brandsCss).not.toContain('font-display:block');
    });
});
