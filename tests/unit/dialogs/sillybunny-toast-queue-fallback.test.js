/**
 * @jest-environment jsdom
 */
import { afterEach, beforeAll, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// The queue hooks toastr.subscribe once per page, so the case that toastr's options never arrive has a file of its own.
const libRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'public', 'lib');

let toastr;
let toastQueue;
let toastForm;
let subscribeBeforeTheQueue;

beforeAll(async () => {
    window.matchMedia = () => ({ matches: true });
    window.eval(readFileSync(path.join(libRoot, 'jquery-3.5.1.min.js'), 'utf8'));
    window.eval(readFileSync(path.join(libRoot, 'toastr.min.js'), 'utf8'));
    toastr = window.toastr;
    const original = toastr.error;
    const wrapped = window.wrappedBeforeTheQueue = {};
    toastr.error = (...call) => {
        wrapped.raises?.();
        original(...call);
        return null;
    };
    subscribeBeforeTheQueue = toastr.subscribe;
    toastQueue = await import('../../../public/scripts/sillybunny-toast-motion.js');
    toastForm = await import('../../../public/scripts/sillybunny-toast-form.js');
    toastQueue.initializeToastMotion({ jQuery: window.jQuery, toastr });
    toastr.options = { positionClass: 'toast-top-center', timeOut: 5000, extendedTimeOut: 5000, escapeHtml: true };
});

afterEach(() => {
    toastr.clear(undefined, { force: true });
    toastr.remove();
    document.body.innerHTML = '';
});

describe('an extension that has wrapped toastr before the queue', () => {
    test('can answer with nothing and raise a message of its own, and both messages are whole', async () => {
        const queue = () => toastQueue.getToastQueue();
        const inner = window.wrappedBeforeTheQueue;
        inner.raises = () => toastr.info('Its own message');
        const $toast = toastr.error('The message');
        delete inner.raises;
        expect($toast.jquery).toBeTruthy();
        expect($toast.find('.toast-message').text()).toBe('The message');
        const texts = [queue().current, ...queue().waiting].map(node => node.querySelector('.toast-message').textContent);
        expect(texts).toEqual(['Its own message', 'The message']);
        expect(toastr.info('Later').closest('#sb-toast-overlay')).toHaveLength(1);
    });
});

describe('when toastr does not hand its options over', () => {
    test('the first message is shown as an in-app notification in #toast-container, and the queue switches off', () => {
        // An extension that holds toastr's own subscribe replaces the listener of the queue.
        subscribeBeforeTheQueue(() => {});
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        const first = toastr.info('first message');
        const second = toastr.info('second message', 'Title');
        const third = toastr.success('third message');

        for (const $toast of [first, second, third]) {
            expect($toast.jquery).toBeTruthy();
            expect($toast.closest('#toast-container').length).toBe(1);
            expect($toast[0].style.display).not.toBe('none');
            expect($toast[0].classList.contains(toastForm.NOTIFICATION_FORM_CLASS)).toBe(true);
        }
        expect(document.querySelectorAll('.toast').length).toBe(3);
        expect(document.getElementById('sb-toast-overlay')).toBeNull();
        expect(warn).toHaveBeenCalledTimes(1);
        warn.mockRestore();
    });

    test('a position or container id that the call sets is still not obeyed', () => {
        const $toast = toastr.info('message', '', { positionClass: 'toast-bottom-left', containerId: 'other-container' });
        expect($toast.closest('#toast-container').length).toBe(1);
        expect(document.getElementById('other-container')).toBeNull();
        expect(document.getElementById('toast-container').className).toBe('toast-top-center');
    });

    test('resetToastQueue switches the queue on again: the next message is made held and taken away, because nothing arrives', () => {
        const remove = jest.spyOn(toastr, 'remove');
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        toastr.info('while the queue is off');
        expect(remove).not.toHaveBeenCalled();

        toastQueue.resetToastQueue();
        const $toast = toastr.info('after the reset');
        expect(remove).toHaveBeenCalledTimes(1);
        expect($toast.closest('#toast-container').length).toBe(1);
        expect($toast[0].style.display).not.toBe('none');
        expect(toastQueue.getToastQueue().current).toBeNull();
        expect(document.querySelectorAll('.toast-message')).toHaveLength(2);
        remove.mockRestore();
        warn.mockRestore();
    });
});
