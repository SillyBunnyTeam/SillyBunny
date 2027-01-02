/** @jest-environment jsdom */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { loadUpstreamExtension, settled } from '../../support/util/upstream-extension-harness.js';

const FILES = ['/user/files/one.txt', '/user/files/two.txt', '/user/files/three.txt'];

/** @param {string[]} failing The files whose index the server cannot delete */
async function loadVectors(failing) {
    // The name of a collection is made from the hash of the address, which is the address itself here.
    global.fetch = jest.fn(async (_url, { body }) => ({ ok: !failing.some(url => JSON.parse(body).collectionId === `file_${url}`) }));
    return loadUpstreamExtension('vectors', {
        html: '<div id="vectors_container"></div>',
        settings: { vectors: { enabled_files: true, source: 'transformers' } },
        context: { chat: [] },
        script: { extension_prompt_types: {}, extension_prompt_roles: {}, getCurrentChatId: () => 'chat', setExtensionPrompt: jest.fn(), generateRaw: jest.fn(), substituteParamsExtended: text => text, is_send_press: false },
        extensions: { ModuleWorkerWrapper: class { update() {} }, doExtrasFetch: jest.fn(), getApiUrl: () => '', openThirdPartyExtensionMenu: jest.fn(), renderExtensionTemplateAsync: async () => '<div id="vectors_files_purge"></div>' },
        modules: {
            'scripts/chats.js': { getDataBankAttachments: () => FILES.map(url => ({ url, name: url })), getDataBankAttachmentsForSource: () => [], getFileAttachment: jest.fn() },
            'scripts/constants.js': { debounce_timeout: {} },
            'scripts/extensions/shared.js': { generateWebLlmChatPrompt: jest.fn(), isWebLlmSupported: () => false },
            'scripts/extensions/vectors/webllm.js': { WebLlmVectorProvider: class {} },
            'scripts/openai.js': { oai_settings: {} },
            'scripts/power-user.js': { collapseNewlines: text => text, registerDebugFunction: jest.fn() },
            'scripts/reasoning.js': { removeReasoningFromString: text => text },
            'scripts/secrets.js': { SECRET_KEYS: {}, secret_state: {} },
            'scripts/sillybunny-editor/adapters/utility-dialogs.js': { adoptPositionRadios: jest.fn() },
            'scripts/sillybunny-editor/dialog.js': { openAlert: jest.fn() },
            'scripts/slash-commands/SlashCommandReturnHelper.js': { slashCommandReturnHelper: { enumList: () => [] } },
            'scripts/textgen-settings.js': { textgen_types: {}, textgenerationwebui_settings: {} },
            'scripts/utils.js': {
                debounce: run => run, escapeHtml: text => text, getStringHash: text => text, isTrueBoolean: () => false, onlyUnique: () => true,
                splitRecursive: text => [text], trimToEndSentence: text => text, trimToStartSentence: text => text, waitUntilCondition: jest.fn(),
            },
            'scripts/world-info.js': { getSortedEntries: jest.fn() },
        },
    });
}

beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('Purge Files', () => {
    test('says how many files it could not purge, and does not report success', async () => {
        const { toastr } = await loadVectors([FILES[1]]);

        document.getElementById('vectors_files_purge').click();
        await settled(() => expect(toastr.error).toHaveBeenCalledWith('1 of 3 files could not be purged', 'Purge failed'));

        expect(global.fetch).toHaveBeenCalledTimes(3);
        expect(toastr.success).not.toHaveBeenCalled();
    });

    test('reports success when every file is purged', async () => {
        const { toastr } = await loadVectors([]);

        document.getElementById('vectors_files_purge').click();
        await settled(() => expect(toastr.success).toHaveBeenCalledWith('All files purged', 'Purge successful'));

        expect(toastr.error).not.toHaveBeenCalled();
    });
});

describe('/db-purge', () => {
    test('says how many files it could not purge, and still returns an empty text', async () => {
        const { commands, toastr } = await loadVectors(FILES);

        await expect(commands.get('db-purge')({}, '')).resolves.toBe('');

        expect(toastr.error).toHaveBeenCalledTimes(1);
        expect(toastr.error).toHaveBeenCalledWith('3 of 3 files could not be purged', 'Purge failed');
    });

    test('says nothing when every file is purged', async () => {
        const { commands, toastr } = await loadVectors([]);

        await expect(commands.get('db-purge')({}, '')).resolves.toBe('');

        expect(toastr.error).not.toHaveBeenCalled();
        expect(toastr.success).not.toHaveBeenCalled();
    });
});
