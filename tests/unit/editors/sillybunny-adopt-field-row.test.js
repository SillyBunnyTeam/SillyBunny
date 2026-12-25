/** @jest-environment jsdom */
/* eslint-disable playwright/no-standalone-expect, playwright/prefer-web-first-assertions -- Jest/jsdom tests use synchronous DOM assertions. */
import { jest, describe, test, expect, beforeEach } from '@jest/globals';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((out, string, index) => out + string + (index < values.length ? values[index] : ''), ''),
    translate: value => value,
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-motion.js', () => ({
    animateHeightFrom: jest.fn(),
    animateIn: jest.fn(),
    animateOut: jest.fn((_element, _frames, hide) => hide()),
    play: jest.fn(),
    stopMotion: jest.fn(),
    MOTION_FAST: 200,
    MOTION_SLOW: 250,
    MOTION_POPOVER_CLOSE: 150,
    MOTION_EASE_OUT_CUBIC: 'cubic-bezier(0.33, 1, 0.68, 1)',
    SPRING_SHEET: {},
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-action-menu.js', () => ({
    MOBILE_QUERY: '(max-width: 768px)',
    positionPopover: jest.fn(() => '0px 0'),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-sheet.js', () => ({
    blockUpstreamDrawerClose: jest.fn(),
    createSheetController: jest.fn(),
}));

const { adoptFieldRow } = await import('../../../public/scripts/sillybunny-settings-presentation.js');

/** A row as the row pass makes it: a title column and a suffix that holds one number field. */
function buildRow(attributes = {}) {
    const row = document.createElement('div');
    row.className = 'ds-row';
    for (const [name, value] of Object.entries(attributes)) row.setAttribute(name, value);
    row.innerHTML = '<span class="ds-row-text"><label class="ds-row-label" for="amount">Amount:</label></span>'
        + '<span class="ds-row-suffix"><input id="amount" type="number" class="ds-control-flex" value="3"></span>';
    document.body.append(row);
    return row;
}

beforeEach(() => {
    document.body.innerHTML = '';
});

describe('adoptFieldRow with keepWrapper', () => {
    // A Backend page shows and hides a row through the attributes of the row's own node, so that node has to survive.
    test('leaves the node that carries an id, a data attribute and an inline style in place, around the new row', () => {
        const wrapper = buildRow({ id: 'amount-row', 'data-source': 'openai', style: 'display: none;' });
        const control = document.getElementById('amount');

        adoptFieldRow(wrapper, { keepWrapper: true });

        expect(document.getElementById('amount-row')).toBe(wrapper);
        expect(wrapper.getAttribute('data-source')).toBe('openai');
        expect(wrapper.style.display).toBe('none');
        expect(wrapper.classList.contains('sb-settings-row-wrapper')).toBe(true);
        expect(wrapper.classList.contains('ds-row')).toBe(false);
        expect(wrapper.children).toHaveLength(1);
        const built = wrapper.firstElementChild;
        expect(built.classList.contains('ds-row--spin')).toBe(true);
        expect(built.querySelector('.ds-row-label').textContent).toBe('Amount');
        expect(built.contains(control)).toBe(true);
        expect(control.value).toBe('3');
    });

    test('replaces a node that carries no id, data attribute or style, as it does without the option', () => {
        const row = buildRow();
        adoptFieldRow(row, { keepWrapper: true });

        expect(row.isConnected).toBe(false);
        expect(document.querySelector('.sb-settings-row-wrapper')).toBeNull();
        expect(document.querySelectorAll('.ds-row--spin')).toHaveLength(1);
    });
});

describe('adoptFieldRow without keepWrapper', () => {
    test('replaces the node, so its attributes go with it', () => {
        const wrapper = buildRow({ id: 'amount-row', 'data-source': 'openai' });

        adoptFieldRow(wrapper);

        expect(wrapper.isConnected).toBe(false);
        expect(document.querySelector('.sb-settings-row-wrapper')).toBeNull();
        expect(document.querySelector('.ds-row--spin #amount')).not.toBeNull();
    });
});
