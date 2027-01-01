/** @jest-environment jsdom */
/* global globalThis, toastr */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { StatedError, createAnswerError, describeFailure, reasonOf, reportFailure, runAfterSave } from '../../../public/scripts/sillybunny-request-errors.js';

const OFFLINE = 'Check the server connection, then try again';
const TECHNICAL = 'Please check your browser’s console for details';
let log;

beforeEach(() => {
    globalThis.toastr = { error: jest.fn(), warning: jest.fn() };
    log = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    delete globalThis.toastr;
    jest.restoreAllMocks();
});

describe('the line under the title', () => {
    test.each([
        ['Chromium', new TypeError('Failed to fetch')],
        ['Firefox', new TypeError('NetworkError when attempting to fetch resource.')],
        ['Safari', new TypeError('Load failed')],
        ['a stream that broke off', new TypeError('network error')],
        ['a module in Chromium', new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1/scripts/a.js')],
        ['a module in Firefox', new TypeError('error loading dynamically imported module: http://127.0.0.1/scripts/a.js')],
        ['a module in Safari', new TypeError('Importing a module script failed.')],
        ['a request that took too long', new DOMException('signal timed out', 'TimeoutError')],
        ['a request of jQuery', { readyState: 0, status: 0, statusText: 'error' }],
        ['an error that names one of these as its cause', new Error('The list could not be read', { cause: new TypeError('Failed to fetch') })],
    ])('asks for the server connection when the server was not reached: %s', (_name, error) => {
        expect(describeFailure(error)).toBe(OFFLINE);
    });

    test.each([
        ['an error of the code', new TypeError('Cannot read properties of undefined (reading \'name\')')],
        ['an answer without words', createAnswerError(500, {})],
        ['the page of a proxy', createAnswerError(502, '<!DOCTYPE html><html><body>Bad gateway</body></html>')],
        ['a status', new Error('Got response status 502')],
        ['nothing', undefined],
        ['a text', 'plain'],
    ])('sends the user to the console for %s', (_name, error) => {
        expect(describeFailure(error)).toBe(TECHNICAL);
    });

    test.each([
        ['the error of the server', createAnswerError(409, { error: 'A group with this name exists' }), 'A group with this name exists'],
        ['its message', createAnswerError(400, { message: 'The name is too long' }), 'The name is too long'],
        ['its text', createAnswerError(507, 'Not enough free storage.'), 'Not enough free storage.'],
        ['a rule of the app', new StatedError('This chat does not have enough message text to label'), 'This chat does not have enough message text to label'],
        ['a provider’s sentence in a raw JSON body', new Error('{"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}}'), 'Incorrect API key provided'],
        ['a provider’s body that was thrown as it is', { error: true, status: 429, response: '{"error":{"message":"Slow down"}}' }, 'Slow down'],
    ])('says %s', (_name, error, reason) => {
        expect(reasonOf(error)).toBe(reason);
        expect(describeFailure(error)).toBe(reason);
    });
});

test('the error of an answer keeps the status and the answer for its caller', () => {
    expect(createAnswerError(409, { error: 'integrity' })).toMatchObject({ name: 'StatedError', status: 409, data: { error: 'integrity' } });
    expect(createAnswerError(500, '<html></html>')).toMatchObject({ name: 'Error', status: 500 });
});

test('a failure shows its title and its cause as text, and the console gets the error', () => {
    const error = createAnswerError(400, { error: '<img src=x onerror=alert(1)>' });
    reportFailure('“Nova” could not be saved', error);
    expect(toastr.error).toHaveBeenCalledWith('<img src=x onerror=alert(1)>', '“Nova” could not be saved', { escapeHtml: true });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('“Nova” could not be saved'), error);
});

test('a failure that costs nothing is a warning', () => {
    reportFailure('Could not load models', new TypeError('Failed to fetch'), { type: 'warning' });
    expect(toastr.warning).toHaveBeenCalledWith(OFFLINE, 'Could not load models', { escapeHtml: true });
    expect(toastr.error).not.toHaveBeenCalled();
});

test.each([
    ['the Stop button', new DOMException('Aborted', 'AbortError')],
    ['the Stop button during a stream', new Error('Clicked stop button')],
])('a request that ended with %s is no failure, and the console has it', (_name, error) => {
    reportFailure('Nova could not reply', error);
    expect(toastr.error).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(1);
});

describe('a step after a change that is saved', () => {
    test('gives its value', async () => {
        await expect(runAfterSave('The list could not be updated', async () => 'done')).resolves.toBe('done');
        expect(toastr.error).not.toHaveBeenCalled();
    });

    test('is reported under its own title, and the caller goes on', async () => {
        await expect(runAfterSave('The list could not be updated', () => { throw new Error('no list'); })).resolves.toBeUndefined();
        expect(toastr.error).toHaveBeenCalledWith(TECHNICAL, 'The list could not be updated', { escapeHtml: true });
    });
});
