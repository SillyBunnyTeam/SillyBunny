import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { JSDOM } from 'jsdom';
import { installI18nGlobals } from '../../support/util/i18n-globals.js';
import { captureBrowserGlobals } from '../../support/util/browser-globals.js';
import { mockAutocompletePowerUser } from '../../support/util/autocomplete-power-user.js';

installI18nGlobals();

const mockAutoCompleteTargets = [];
const mockFindMacroAtCursor = jest.fn(() => null);
const mockFindUnclosedScopes = jest.fn(() => []);

const mockPowerUser = await mockAutocompletePowerUser();

await jest.unstable_mockModule('../../../public/scripts/autocomplete/AutoComplete.js', () => ({
    AUTOCOMPLETE_STATE: { DISABLED: 0, ALL: 1, MIN_LENGTH: 2 },
    AutoComplete: class FakeAutoComplete {
        constructor(textarea) {
            mockAutoCompleteTargets.push(textarea);
            this.domWrap = { dataset: {} };
            this.detailsWrap = { dataset: {} };
        }
    },
}));

await jest.unstable_mockModule('../../../public/scripts/autocomplete/MacroAutoCompleteHelper.js', () => ({
    findMacroAtCursor: mockFindMacroAtCursor,
    findUnclosedScopes: mockFindUnclosedScopes,
    getMacroAutoCompleteAt: jest.fn(),
}));

const {
    MACRO_AUTOCOMPLETE_MODE,
    processMacroAutoCompleteMutations,
    shouldActivateMacroAutocomplete,
} = await import('../../../public/scripts/autocomplete/MacroAutoComplete.js');

const restoreBrowserGlobals = captureBrowserGlobals();

afterEach(() => {
    jest.clearAllMocks();
    mockPowerUser.stscript.autocomplete.state = 1;
    mockPowerUser.stscript.autocomplete.showInAllMacroFields = false;
    restoreBrowserGlobals();
});

describe('MacroAutoComplete wiring', () => {
    test('MacroAutoComplete gates MacroParser calls on shouldShowNormally && text.includes("{{")', () => {
        // Default: showInAllMacroFields=false -> must short-circuit before findMacroAtCursor/findUnclosedScopes.
        expect(shouldActivateMacroAutocomplete('{{user}} hello', 8, { isForced: false, autocompleteMode: MACRO_AUTOCOMPLETE_MODE.DEFAULT })).toBe(false);
        expect(mockFindMacroAtCursor).not.toHaveBeenCalled();
        expect(mockFindUnclosedScopes).not.toHaveBeenCalled();

        // Enabled mode, plain prose without '{{' -> must short-circuit without parsing!
        mockPowerUser.stscript.autocomplete.showInAllMacroFields = true;
        expect(shouldActivateMacroAutocomplete('Plain narrative text without macros.', 20)).toBe(false);
        expect(mockFindMacroAtCursor).not.toHaveBeenCalled();
        expect(mockFindUnclosedScopes).not.toHaveBeenCalled();

        // Enabled mode WITH '{{' -> proceeds to macro check.
        expect(shouldActivateMacroAutocomplete('Hello {{', 8)).toBe(true);
    });

    test('MacroAutoComplete observer wires data-macros inputs added inside message text and skips prose', async () => {
        const dom = new JSDOM(`<!doctype html><body>
            <div id="chat"><div class="mes"><div class="mes_block">
                <div class="mes_text"></div>
                <div class="mes_reasoning"></div>
            </div></div></div>
            <div id="elsewhere"></div>
        </body>`);
        const { window } = dom;
        Object.assign(global, {
            window,
            document: window.document,
            Element: window.Element,
            HTMLTextAreaElement: window.HTMLTextAreaElement,
            HTMLInputElement: window.HTMLInputElement,
        });
        const observer = new window.MutationObserver(processMacroAutoCompleteMutations);
        observer.observe(window.document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['data-macros'],
        });
        const flush = () => new Promise(resolve => setTimeout(resolve, 0));
        const mesText = window.document.querySelector('#chat .mes_text');
        const mesReasoning = window.document.querySelector('#chat .mes_reasoning');
        mockAutoCompleteTargets.length = 0;

        try {
            // messageEdit() appends this textarea straight into .mes_text.
            const editTextarea = window.document.createElement('textarea');
            editTextarea.id = 'curEditTextarea';
            editTextarea.dataset.macros = '';
            mesText.append(editTextarea);
            await flush();
            expect(mockAutoCompleteTargets).toEqual([editTextarea]);

            // A real input inside a wrapper that is added to message text is found as well.
            const wrapper = window.document.createElement('div');
            const nestedInput = window.document.createElement('input');
            nestedInput.dataset.macros = 'true';
            wrapper.append(nestedInput);
            mesReasoning.append(wrapper);
            await flush();
            expect(mockAutoCompleteTargets).toEqual([editTextarea, nestedInput]);

            // An existing field in message text that gains data-macros later is wired too.
            const lateTextarea = window.document.createElement('textarea');
            mesText.append(lateTextarea);
            await flush();
            lateTextarea.dataset.macros = '';
            await flush();
            expect(mockAutoCompleteTargets).toEqual([editTextarea, nestedInput, lateTextarea]);

            // Prose churn adds no field and wires nothing.
            const paragraph = window.document.createElement('p');
            paragraph.innerHTML = 'Some <em>formatted</em> <span>reply</span> text';
            mesText.append(paragraph, window.document.createTextNode(' more'));
            await flush();
            expect(mockAutoCompleteTargets).toHaveLength(3);

            // The same field outside message text is wired as before.
            const otherTextarea = window.document.createElement('textarea');
            otherTextarea.dataset.macros = '';
            window.document.getElementById('elsewhere').append(otherTextarea);
            await flush();
            expect(mockAutoCompleteTargets).toHaveLength(4);
            expect(mockAutoCompleteTargets[3]).toBe(otherTextarea);
        } finally {
            observer.disconnect();
            delete global.HTMLTextAreaElement;
            delete global.HTMLInputElement;
        }
    });
});
