/** @jest-environment jsdom */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { createI18nMock } from '../../support/util/i18n-mock.js';
import { loadDeclarations } from '../../support/util/load-declarations.js';

// One sprite in the making has one row among the running work, until its task is over.
let row = null;
const syncWork = jest.fn((key, work) => { row = work; });
jest.unstable_mockModule('../../../public/scripts/sillybunny-running-work.js', () => ({ syncWork }));
jest.unstable_mockModule('../../../public/scripts/extensions.js', () => ({ extension_settings: {}, getContext: () => ({}) }));
jest.unstable_mockModule('../../../public/script.js', () => ({ system_message_types: {} }));
jest.unstable_mockModule('../../../public/scripts/i18n.js', () => createI18nMock());

const { withSpriteWork } = await import('../../../public/scripts/extensions/expressions/expressions-agent.js');
const settle = () => new Promise(resolve => setTimeout(resolve, 10));

beforeEach(() => {
    row = null;
    syncWork.mockClear();
});

test('a sprite keeps its picture when Stop comes while the new one loses its background', async () => {
    let process;
    const uploadSpriteCommand = jest.fn(async () => 'joy');
    const context = vm.createContext({
        console, DOMException, URL: { revokeObjectURL: jest.fn() }, t: String.raw, toastr: {}, spriteCache: { Mona: [] }, inSpriteGeneration: true,
        extension_settings: { expressions: { agentSpriteRemoveBackground: true } },
        getExpressionGenerationTarget: () => ({ characterName: 'Mona', characterAvatar: 'Mona.png', uploadName: 'Mona' }),
        maybeGenerateExpressionSprite: async () => '/new.png',
        postProcessSpriteImage: () => new Promise((resolve) => { process = resolve; }),
        setExpressionGenerationBusy: () => {},
        uploadSpriteCommand,
    });
    loadDeclarations(context, 'scripts/extensions/expressions/index.js', ['expressionGenerationCancelRequested', 'isExpressionGenerationAbortError', 'throwIfExpressionGenerationStopped', 'generateAndUploadExpressionSprite']);
    const run = vm.runInContext('generateAndUploadExpressionSprite("joy", "Mona", { replaceExisting: true })', context).catch(error => error.name);
    await settle();
    vm.runInContext('expressionGenerationCancelRequested = true', context);
    process('blob:new');
    await expect(run).resolves.toBe('AbortError');
    expect(uploadSpriteCommand).not.toHaveBeenCalled();
});

describe('a sprite in the making', () => {
    test.each([
        ['it is there', async () => 'joy.png'],
        ['it fails', async () => { throw new Error('no'); }],
    ])('has its row until %s, and a late word of how far it is brings no row back', async (name, end) => {
        const stop = jest.fn();
        let report;
        let finish;
        const run = withSpriteWork('joy', { isAsked: true, stop }, (onProgress) => {
            report = onProgress;
            return new Promise((resolve) => { finish = () => resolve(end()); });
        }).catch(() => {});
        await settle();
        expect(row).toMatchObject({ title: 'Sprite generation', text: 'Generating a sprite for joy…', from: { extension: 'expressions' }, hasRing: true });
        row.controls[0].run();
        expect(stop).toHaveBeenCalledTimes(1);
        report(0.5);
        await settle();
        expect(row.progress).toBe(0.5);
        finish();
        await run;
        report(0.9);
        await settle();
        expect(row).toBeNull();
    });
});
