/** @jest-environment jsdom */
/* eslint-disable playwright/prefer-web-first-assertions -- Jest/jsdom assertions are synchronous. */
import { describe, expect, test } from '@jest/globals';
import vm from 'node:vm';
import { FOCUSABLE_SELECTOR } from '../../../public/scripts/sillybunny-editor/sheet-gestures.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';

/**
 * The page that a control inside the old page opens: `focusFirstControlOf()` of sillybunny-tabs.js, run against a settings page
 * with a sidebar tab and a Close button. jsdom lays nothing out, so a control counts as shown only when the test gives it a box.
 */
function setup({ touchWithoutKeyboard = false } = {}) {
    document.body.innerHTML = `
        <nav id="sidebar"><button class="sb-settings-tab" aria-selected="true">Connections</button></nav>
        <button id="sb-settings-close">Close Settings</button>
        <div id="panel"></div>`;
    const context = vm.createContext({
        document,
        HTMLElement,
        getComputedStyle: element => window.getComputedStyle(element),
        FOCUSABLE_SELECTOR,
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
        focusFirstControlOf(panel);
        expect(document.activeElement).toBe(row);
    });

    test('passes over a control of a page that is still being built', () => {
        const { focusFirstControlOf, panel } = setup();
        control(panel, '<button style="visibility: hidden">Held</button>');
        const next = control(panel, '<button>Shown</button>');
        focusFirstControlOf(panel);
        expect(document.activeElement).toBe(next);
    });

    test('passes over a text entry where focusing it would open the on-screen keyboard', () => {
        const { focusFirstControlOf, panel } = setup({ touchWithoutKeyboard: true });
        control(panel, '<input type="text" aria-label="Search">');
        const button = control(panel, '<button>Profile</button>');
        focusFirstControlOf(panel);
        expect(document.activeElement).toBe(button);
    });

    test('takes the text entry where no on-screen keyboard opens', () => {
        const { focusFirstControlOf, panel } = setup();
        const entry = control(panel, '<input type="text" aria-label="Search">');
        control(panel, '<button>Profile</button>');
        focusFirstControlOf(panel);
        expect(document.activeElement).toBe(entry);
    });

    test('keeps the focus in the settings page when the new page shows no control yet', () => {
        const { focusFirstControlOf, panel } = setup();
        control(panel, '<button>Not laid out</button>', { shown: false });
        focusFirstControlOf(panel);
        expect(document.activeElement).toBe(document.querySelector('.sb-settings-tab'));

        document.getElementById('sidebar').setAttribute('inert', '');
        focusFirstControlOf(panel);
        expect(document.activeElement).toBe(document.getElementById('sb-settings-close'));
    });
});
