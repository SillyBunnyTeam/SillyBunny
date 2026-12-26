import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { createI18nMock } from '../../support/util/i18n-mock.js';

if (!global.localStorage) {
    global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
}
if (!global.MutationObserver) {
    global.MutationObserver = class {
        observe() {}
        disconnect() {}
        takeRecords() { return []; }
    };
}

await jest.unstable_mockModule('../../../public/scripts/power-user.js', () => ({
    registerDebugFunction: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/secrets.js', () => ({
    updateSecretDisplay: jest.fn(),
}));
await jest.unstable_mockModule('../../../public/scripts/sillybunny-settings-macros.js', () => ({
    formatSettingsMacroExamples: jest.fn(),
}));

const { t: realT, translate: realTranslate } = await import('../../../public/scripts/i18n.js');
const { t: mockT, translate: mockTranslate } = createI18nMock();

afterEach(() => {
    jest.restoreAllMocks();
});

describe('the shared i18n test adapter', () => {
    test.each([
        [['plain text'], [], 'plain text'],
        [['Hello ', ', count ', ''], ['Ada', 7], 'Hello Ada, count 7'],
        [['zero=', ' empty=', ''], [0, ''], 'zero=0 empty='],
        [['before ', ' after'], [undefined], 'before  after'],
        [['value=', ''], [null], 'value=null'],
        [['values=', ' and ', ''], ['$1', '${0}'], 'values=$1 and ${0}'],
        [['first=', ', second=', ''], ['second', 'first'], 'first=second, second=first'],
    ])('matches t for %j', (strings, values, expected) => {
        expect(mockT(strings, ...values)).toBe(expected);
        expect(realT(strings, ...values)).toBe(expected);
        expect(mockT(strings, ...values)).toBe(realT(strings, ...values));
    });

    test.each(['plain text', '', 0, null, undefined])('matches translate for %j', text => {
        jest.spyOn(console, 'trace').mockImplementation(() => {});
        expect(mockTranslate(text)).toBe(realTranslate(text));
    });

    test.each([
        ['plain text', 'a key'],
        [null, 'a key'],
        [undefined, 'a key'],
        ['', 'a key'],
        ['plain text', ''],
    ])('matches translate for %j with the key %j', (text, key) => {
        jest.spyOn(console, 'trace').mockImplementation(() => {});
        expect(mockTranslate(text, key)).toBe(realTranslate(text, key));
    });
});
