/**
 * @jest-environment jsdom
 */
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { beforeAll, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { readFileSync } from 'node:fs';

await jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

const fixToastrForDialogs = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/popup.js', () => ({ fixToastrForDialogs }));
const resultCheckStatus = jest.fn();
await jest.unstable_mockModule('../../../public/script.js', () => ({ cancelStatusCheck: jest.fn(), resultCheckStatus }));
const secretState = {};
const resolveSecretKey = jest.fn();
await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({ SECRET_KEYS: { VLLM: 'api_key_vllm', OPENAI: 'api_key_openai' }, resolveSecretKey, secret_state: secretState }));
await jest.unstable_mockModule('../../../public/scripts/textgen-settings.js', () => ({ SERVER_INPUTS: { vllm: '#vllm_api_url_text' }, textgen_types: { VLLM: 'vllm', OPENROUTER: 'openrouter' } }));
const serverKeys = { settleServerKey: jest.fn(() => null), replaceDeletedKey: jest.fn(async () => 'deleted'), startStatusCheck: jest.fn() };
const loadServerKeys = jest.fn(() => serverKeys);
await jest.unstable_mockModule('../../../public/scripts/sillybunny-server-keys.js', loadServerKeys);

const { deferStatusCheck } = await import('../../../public/scripts/sillybunny-connection-state.js');
const {
    CONNECTION_NOTICE_KINDS, flagMissingKey, notifyNoServerKey, notifyNotConnected, replaceDeletedKey, watchServerKeys,
} = await import('../../../public/scripts/sillybunny-connection-notices.js');

function createToast() {
    return {
        warning: jest.fn(() => {
            const element = document.createElement('div');
            document.body.append(element);
            return [element];
        }),
        clear: jest.fn(),
    };
}

beforeEach(() => {
    document.body.innerHTML = '';
    fixToastrForDialogs.mockClear();
});

describe('notifyNotConnected', () => {
    test('says the API is not connected, says what to do, and offers a Show Me button', () => {
        const toast = createToast();
        notifyNotConnected({ toast, openTarget: jest.fn() });

        const [message, title, options] = toast.warning.mock.calls[0];
        expect(title).toBe('Not connected to API!');
        expect(options.escapeHtml).toBe(false);
        const body = message.querySelector('[data-sb-connection-notice]');
        expect(body.dataset.sbConnectionNotice).toBe(CONNECTION_NOTICE_KINDS.notConnected);
        expect(body.textContent).toBe('Your message wasn\'t sent. Connect a model first, then send it again.');
        expect(body.hasAttribute('data-sb-copy-placeholder')).toBe(false);
        expect(message.querySelector('button').textContent).toBe('Show Me');
    });

    test('Show Me closes the notice and opens Connections', () => {
        const toast = createToast();
        const openTarget = jest.fn();
        notifyNotConnected({ toast, openTarget });

        toast.warning.mock.calls[0][0].querySelector('button').click();

        expect(openTarget).toHaveBeenCalledWith('connections');
        expect(toast.clear).toHaveBeenCalledWith(toast.warning.mock.results[0].value, { force: true });
    });

    test('keeps the toast container alive for open dialogs when it hides, and allows a new notice', () => {
        const toast = createToast();
        notifyNotConnected({ toast, openTarget: jest.fn() });

        toast.warning.mock.calls[0][2].onHidden();
        notifyNotConnected({ toast, openTarget: jest.fn() });

        expect(fixToastrForDialogs).toHaveBeenCalledTimes(1);
        expect(toast.warning).toHaveBeenCalledTimes(2);
    });

    test('takes away the notice before it, which the notification centre keeps once its banner is over', () => {
        const toast = createToast();
        notifyNotConnected({ toast, openTarget: jest.fn() });
        toast.clear.mockClear();

        toast.warning.mock.calls[0][2].onHidden();
        notifyNotConnected({ toast, openTarget: jest.fn() });

        expect(toast.clear.mock.calls).toEqual([[toast.warning.mock.results[0].value, { force: true }]]);
    });

    test('does not stack a second notice while the first is on screen', () => {
        const toast = createToast();
        notifyNotConnected({ toast, openTarget: jest.fn() });
        notifyNotConnected({ toast, openTarget: jest.fn() });

        expect(toast.warning).toHaveBeenCalledTimes(1);
    });

    test('shows the notice again once the first is gone', () => {
        const toast = createToast();
        notifyNotConnected({ toast, openTarget: jest.fn() });
        document.body.innerHTML = '';
        notifyNotConnected({ toast, openTarget: jest.fn() });

        expect(toast.warning).toHaveBeenCalledTimes(2);
    });
});

describe('flagMissingKey', () => {
    beforeEach(() => {
        document.body.innerHTML = '<input id="key" type="text">';
    });

    test('does not stack a second Missing key notice', () => {
        const toast = createToast();
        const input = document.getElementById('key');
        flagMissingKey(input, { toast });
        flagMissingKey(input, { toast });
        expect(toast.warning).toHaveBeenCalledTimes(1);
        expect(input.getAttribute('aria-invalid')).toBe('true');
    });

    test('marks the key field invalid, focuses it and says what is missing', () => {
        const toast = createToast();
        const input = document.getElementById('key');

        flagMissingKey(input, { toast });

        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(document.activeElement).toBe(input);
        const [message, title] = toast.warning.mock.calls[0];
        expect(title).toBe('Missing key');
        expect(message.dataset.sbConnectionNotice).toBe(CONNECTION_NOTICE_KINDS.missingKey);
        expect(message.textContent).toBe('Enter your API key, then press Connect.');
        expect(message.hasAttribute('data-sb-copy-placeholder')).toBe(false);
    });

    test('clears the mark as soon as the user types', () => {
        const input = document.getElementById('key');
        flagMissingKey(input, { toast: createToast() });

        input.dispatchEvent(new Event('input', { bubbles: true }));

        expect(input.hasAttribute('aria-invalid')).toBe(false);
    });

    test('still tells the user when the field cannot be found', () => {
        const toast = createToast();
        flagMissingKey(null, { toast });
        expect(toast.warning).toHaveBeenCalledTimes(1);
    });
});

describe('notifyNoServerKey', () => {
    test('names the server as text, stays, and offers the key that was used before', () => {
        const toast = createToast();
        const onUse = jest.fn();
        notifyNoServerKey({ server: '<b>host</b>', isDeleted: false, previousKey: 'Cloud key', onUse }, { toast });

        const [message, title, options] = toast.warning.mock.calls[0];
        expect(title.textContent).toBe('<b>host</b>');
        expect(title.childElementCount).toBe(0);
        expect(options).toMatchObject({ timeOut: 0, extendedTimeOut: 0 });
        const body = message.querySelector('[data-sb-connection-notice]');
        expect(body.dataset.sbConnectionNotice).toBe(CONNECTION_NOTICE_KINDS.noServerKey);
        expect(body.textContent).toBe('No API key was sent to this server. Choose one in Manage API keys');

        const button = message.querySelector('button');
        expect(button.textContent).toBe('Use “Cloud key”');
        button.click();
        button.click();
        expect(onUse).toHaveBeenCalledTimes(1);
    });

    test('says that the key was deleted, has no button without another key, and closes on request', () => {
        const toast = createToast();
        const close = notifyNoServerKey({ server: 'host', isDeleted: true, onUse: jest.fn() }, { toast });

        const [message, , { onHidden }] = toast.warning.mock.calls[0];
        expect(message.textContent).toBe('The server\'s API key was deleted. Choose another one in Manage API keys');
        expect(message.querySelector('button')).toBeNull();
        onHidden();
        expect(fixToastrForDialogs).toHaveBeenCalledTimes(1);
        close();
        expect(toast.clear).toHaveBeenCalledWith(toast.warning.mock.results[0].value, { force: true });
    });
});

describe('watchServerKeys', () => {
    const settle = () => new Promise(resolve => setTimeout(resolve, 0));

    beforeAll(() => {
        new Function(readFileSync(new URL('../../../public/lib/jquery-3.5.1.min.js', import.meta.url), 'utf8')).call(window);
        watchServerKeys();
    });

    beforeEach(() => {
        resolveSecretKey.mockReturnValue('api_key_vllm');
        delete secretState.api_key_vllm;
        loadServerKeys.mockClear();
        serverKeys.settleServerKey.mockClear().mockReturnValue(null);
        serverKeys.startStatusCheck.mockClear();
        resultCheckStatus.mockClear();
    });

    test('loads its code with the first server that the user sets and that has a stored key, and not before', async () => {
        resolveSecretKey.mockReturnValue('api_key_openai');
        secretState.api_key_openai = [{}];
        expect(deferStatusCheck()).toBe(false);
        resolveSecretKey.mockReturnValue('api_key_vllm');
        expect(deferStatusCheck()).toBe(false);
        await expect(replaceDeletedKey('api_key_openai', 'id')).resolves.toBe('id');
        expect(loadServerKeys).not.toHaveBeenCalled();

        secretState.api_key_vllm = [{}];
        expect(deferStatusCheck()).toBe(true);
        await settle();
        expect(serverKeys.settleServerKey).toHaveBeenCalled();
        expect(serverKeys.startStatusCheck).toHaveBeenCalledTimes(1);

        // From now on the answer is there at once.
        serverKeys.settleServerKey.mockClear();
        expect(deferStatusCheck()).toBe(false);
        expect(serverKeys.settleServerKey).toHaveBeenCalledTimes(1);
        await expect(replaceDeletedKey('api_key_vllm')).resolves.toBe('deleted');
    });

    test('ends the loading state without a check when the key of the server could not be changed', async () => {
        const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
        window.toastr = { error: jest.fn() };
        secretState.api_key_vllm = [{}];
        serverKeys.settleServerKey.mockReturnValueOnce(Promise.reject(new Error('no answer')));
        serverKeys.startStatusCheck.mockClear();

        expect(deferStatusCheck()).toBe(true);
        await settle();

        expect(resultCheckStatus).toHaveBeenCalledTimes(1);
        expect(serverKeys.startStatusCheck).not.toHaveBeenCalled();
        expect(window.toastr.error.mock.calls).toEqual([['Could not select this server\'s API key']]);
        delete window.toastr;
        errors.mockRestore();
    });

    test('looks at an address when the user leaves its field or code sets it, and not at each key press', async () => {
        document.body.innerHTML = '<input id="vllm_api_url_text" data-server-history="vllm"><input id="custom_api_url_text"><input id="other">';
        secretState.api_key_vllm = [{}];
        // Load the module first, so that every check runs the mocked settleServerKey at once.
        deferStatusCheck();
        await settle();
        const field = document.getElementById('vllm_api_url_text');
        serverKeys.settleServerKey.mockClear();

        field.dispatchEvent(new Event('input', { bubbles: true }));
        document.getElementById('other').dispatchEvent(new Event('change', { bubbles: true }));
        expect(serverKeys.settleServerKey).not.toHaveBeenCalled();

        field.dispatchEvent(new Event('change', { bubbles: true }));
        expect(serverKeys.settleServerKey).toHaveBeenCalledTimes(1);
        $('#custom_api_url_text').trigger('input');
        expect(serverKeys.settleServerKey).toHaveBeenCalledTimes(2);
    });
});
