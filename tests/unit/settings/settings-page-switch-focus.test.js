/** @jest-environment jsdom */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { FOCUSABLE_SELECTOR } from '../../../public/scripts/sillybunny-editor/sheet-gestures.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { createI18nMock } from '../../support/util/i18n-mock.js';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());
const { isVisibleFocusTarget } = await import('../../../public/scripts/sillybunny-editor/selection-mode.js');

/**
 * The page that a control inside the old page opens: `focusFirstControlOf()` of sillybunny-tabs.js, run against a settings page
 * with two sidebar tabs and a Close button. jsdom lays nothing out, so a control counts as shown only when the test gives it a box.
 */
function setup({ touchWithoutKeyboard = false } = {}) {
    document.body.innerHTML = `
        <nav id="sidebar">
            <button class="sb-settings-tab" data-sb-settings-tab="sampling" aria-selected="true">Sampling</button>
            <button class="sb-settings-tab" data-sb-settings-tab="connections" aria-selected="false">Connections</button>
        </nav>
        <button id="sb-settings-close">Close Settings</button>
        <div id="panel"></div>`;
    document.body.getClientRects = () => [{ width: 1440, height: 900 }];
    const context = vm.createContext({
        document,
        HTMLElement,
        FOCUSABLE_SELECTOR,
        isVisibleFocusTarget,
        shouldSkipAutoFocus: element => touchWithoutKeyboard && element.matches('textarea, input:not([type]), input[type="text"]'),
    });
    loadDeclarations(context, 'scripts/sillybunny-tabs.js', ['restoreSettingsFocus', 'focusFirstControlOf']);
    return { focusFirstControlOf: vm.runInContext('focusFirstControlOf', context), panel: document.getElementById('panel') };
}

function control(panel, html, { shown = true } = {}) {
    panel.insertAdjacentHTML('beforeend', html);
    const element = panel.lastElementChild;
    element.getClientRects = () => (shown ? [{ width: 40, height: 20 }] : []);
    return element;
}

describe('focus after a control opens another settings page', () => {
    test('goes to the first control of the new page that is shown', () => {
        const { focusFirstControlOf, panel } = setup();
        control(panel, '<input type="file">', { shown: false });
        const row = control(panel, '<button>Connection Profile</button>');
        control(panel, '<button>Second</button>');
        focusFirstControlOf(panel, 'connections');
        expect(document.activeElement).toBe(row);
    });

    test('passes over a control of a page that is still being built', () => {
        const { focusFirstControlOf, panel } = setup();
        control(panel, '<button style="visibility: hidden">Held</button>');
        const next = control(panel, '<button>Shown</button>');
        focusFirstControlOf(panel, 'connections');
        expect(document.activeElement).toBe(next);
    });

    test('passes over a text entry where focusing it would open the on-screen keyboard', () => {
        const { focusFirstControlOf, panel } = setup({ touchWithoutKeyboard: true });
        control(panel, '<input type="text" aria-label="Search">');
        const button = control(panel, '<button>Profile</button>');
        focusFirstControlOf(panel, 'connections');
        expect(document.activeElement).toBe(button);
    });

    test('takes the text entry where no on-screen keyboard opens', () => {
        const { focusFirstControlOf, panel } = setup();
        const entry = control(panel, '<input type="text" aria-label="Search">');
        control(panel, '<button>Profile</button>');
        focusFirstControlOf(panel, 'connections');
        expect(document.activeElement).toBe(entry);
    });

    test('keeps the focus in the settings page on the tab of the new page when that page shows no control yet', () => {
        const { focusFirstControlOf, panel } = setup();
        control(panel, '<button>Not laid out</button>', { shown: false });
        focusFirstControlOf(panel, 'connections');
        expect(document.activeElement).toBe(document.querySelector('[data-sb-settings-tab="connections"]'));

        document.getElementById('sidebar').setAttribute('inert', '');
        focusFirstControlOf(panel, 'connections');
        expect(document.activeElement).toBe(document.getElementById('sb-settings-close'));
    });
});
