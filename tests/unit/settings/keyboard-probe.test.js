/** @jest-environment jsdom */
import { beforeEach, describe, expect, test } from '@jest/globals';
import { installKeyboardProbe } from '../../support/helpers/keyboard-probe.js';

// The probe's reading of a page, on a page that jsdom can lay out: no sizes, so only what reads the tree and the values is tested here.
let kb;

beforeEach(() => {
    document.body.replaceChildren();
    delete window.__kb;
    installKeyboardProbe();
    kb = window.__kb;
});

const build = html => {
    document.body.innerHTML = html;
    kb.setRoot(document.body.firstElementChild);
    return kb;
};

describe('orderOf, the fingerprint of a list that the drag check compares before and after a key', () => {
    const rows = labels => `<ul id="list">${labels.map(label => `<li class="row"><input type="text" value="${label}"><button>Move</button></li>`).join('')}</ul>`;

    test('differs when two rows whose label is an input value swap', () => {
        build(rows(['Wave', 'Nod']));
        const first = document.querySelector('.row');
        const before = kb.orderOf(kb.reg(first));
        first.parentElement.append(first);
        expect(kb.orderOf(kb.reg(first))).not.toBe(before);
    });

    test('differs when a typed value changes, and when a box is ticked', () => {
        build('<ul><li class="row"><input type="text"><input type="checkbox"></li><li class="row"><input type="text"></li></ul>');
        const row = document.querySelector('.row');
        const [text, box] = row.querySelectorAll('input');
        const seen = new Set([kb.orderOf(kb.reg(row))]);
        text.value = 'typed';
        seen.add(kb.orderOf(kb.reg(row)));
        box.checked = true;
        seen.add(kb.orderOf(kb.reg(row)));
        expect(seen.size).toBe(3);
    });

    test('is the same for a list that did not change', () => {
        build(rows(['Wave', 'Nod']));
        const row = document.querySelector('.row');
        expect(kb.orderOf(kb.reg(row))).toBe(kb.orderOf(kb.reg(row)));
    });

    test('still tells rows with text apart', () => {
        build('<ul><li class="row">One</li><li class="row">Two</li></ul>');
        const [one, two] = document.querySelectorAll('.row');
        const before = kb.orderOf(kb.reg(one));
        one.before(two);
        expect(kb.orderOf(kb.reg(one))).not.toBe(before);
    });
});

describe('a list in sections that is drawn again when a row moves', () => {
    test('orderOf reads every section, so a row that is gone from the page still shows the move', () => {
        build('<div><section data-section="favorites"><div class="row">Bram</div><div class="row">Aurelia</div></section><section data-section="conversations"><div class="row">Elowen</div></section></div>');
        const row = document.querySelector('.row');
        const before = kb.orderOf(kb.reg(row));
        // The list is built again, and the old node stays behind in a tree that is not on the page.
        const old = row.closest('section');
        const detached = old.cloneNode(true);
        old.replaceWith(detached);
        detached.querySelector('.row').remove();
        document.querySelector('[data-section="conversations"]').append(Object.assign(document.createElement('div'), { className: 'row', textContent: 'Bram' }));
        expect(kb.orderOf(kb.reg(row))).not.toBe(before);
    });
});

describe('the description of a control', () => {
    test('leaves out the classes that a chat gives its last message', () => {
        build('<div id="chat"><div class="mes last_mes swipes_visible"><div class="swipe_left"></div></div></div>');
        expect(kb.pathOf(document.querySelector('.swipe_left'))).toBe('div#chat > div.mes > div.swipe_left');
    });
});

describe('the messages of a transcript', () => {
    test('says which message a control is in, and nothing for a control outside one', () => {
        build('<section role="feed"><div role="article" aria-posinset="1"><div class="bar"><button id="in">Edit</button></div></div></section><button id="out">Send</button>');
        const inside = kb.reg(document.getElementById('in'));
        const outside = kb.reg(document.getElementById('out'));
        const pairs = kb.transcriptItemsOf([inside, outside]);
        expect(pairs).toHaveLength(1);
        expect(pairs[0][0]).toBe(inside);
        expect(kb.els[pairs[0][1]]).toBe(document.querySelector('[role="article"]'));
    });

    test('focusWithin names a focused control of the message and not the message itself', () => {
        build('<section role="feed"><div role="article" tabindex="-1" aria-posinset="1"><button id="in">Edit</button></div></section>');
        const item = document.querySelector('[role="article"]');
        const itemId = kb.reg(item);
        item.focus();
        expect(kb.focusWithin(itemId)).toBeNull();
        document.getElementById('in').focus();
        expect(kb.focusWithin(itemId)).toBe(kb.reg(document.getElementById('in')));
    });
});

describe('the hold on the swipe hotkeys, so that an arrow key does not swipe the last message', () => {
    const composerOf = text => {
        build('<div><textarea id="send_textarea"></textarea></div>');
        const composer = document.getElementById('send_textarea');
        composer.value = text;
        return composer;
    };

    test('fills an empty composer while it is held, and empties it when it is released', () => {
        const composer = composerOf('');
        kb.holdSwipeKeys(true);
        expect(composer.value).not.toBe('');
        kb.holdSwipeKeys(false);
        expect(composer.value).toBe('');
    });

    test('leaves the text of a composer that has some', () => {
        const composer = composerOf('draft');
        kb.holdSwipeKeys(true);
        expect(composer.value).toBe('draft');
        kb.holdSwipeKeys(false);
        expect(composer.value).toBe('draft');
    });

    test('keeps what the page wrote into the composer while it was held', () => {
        const composer = composerOf('');
        kb.holdSwipeKeys(true);
        composer.value = 'typed';
        kb.holdSwipeKeys(false);
        expect(composer.value).toBe('typed');
    });
});

describe('mutationsQuiet, the wait for a page that has stopped changing before a click is judged by its changes', () => {
    test('resolves once nothing has changed for the quiet time', async () => {
        build('<div id="area"></div>');
        const started = performance.now();
        await kb.mutationsQuiet(80, 2000);
        expect(performance.now() - started).toBeGreaterThanOrEqual(75);
        expect(performance.now() - started).toBeLessThan(1500);
    });

    test('keeps waiting while the page changes, and gives up at the limit', async () => {
        build('<div id="area"></div>');
        const timer = setInterval(() => document.getElementById('area').append('x'), 20);
        const started = performance.now();
        await kb.mutationsQuiet(150, 500);
        clearInterval(timer);
        expect(performance.now() - started).toBeGreaterThanOrEqual(480);
    });
});
