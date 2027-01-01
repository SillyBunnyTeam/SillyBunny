/**
 * @jest-environment jsdom
 */
/* global globalThis */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

// A message that stands for work has its row for as long as the work runs, and no longer, also when it fails.
const harness = useToastrHarness();
const { flush } = harness;

/** The message of each piece of work that runs, as its title and its text. */
const running = () => harness.toastQueue.notificationStore.works.map(({ element }) => [element.querySelector('.toast-title')?.textContent ?? '', element.querySelector('.toast-message').textContent]);
const text = (strings, ...values) => strings.reduce((all, part, index) => all + part + (values[index] ?? ''), '');

let settle;
const wait = () => new Promise((resolve, reject) => { settle = { resolve, reject }; });

/** A function of an app file, with what the test gives it in place of the rest of the app. */
function load(file, names, globals) {
    const context = vm.createContext({ console: { ...console, error: jest.fn(), log: jest.fn() }, t: text, toastr: harness.toastr, $: globalThis.jQuery, document, getRequestHeaders: () => ({}), ...globals });
    loadDeclarations(context, file, names);
    return context;
}

const DOWNLOADS = {
    textgen_settings: { server_urls: { ollama: 'http://ollama', tabby: 'http://tabby' }, type: 'tabby' },
    textgen_types: { OLLAMA: 'ollama', TABBY: 'tabby' }, POPUP_TYPE: {}, online_status: 'Online', tabbyDownloaderOptions: () => ({}),
    renderTemplateAsync: async () => '<div><input name="hf_repo_id" value="Author/Model"><input name="folder_name"><input name="revision"><input name="hf_token"><textarea name="tabby_download_include"></textarea><textarea name="tabby_download_exclude"></textarea></div>',
    callGenericPopup: async (content, type, value, { okButton }) => (typeof content === 'string' && okButton ? 'llama2:latest' : 1),
    fetch: () => wait(),
};
const IMAGES = { extension_settings: { sd: { source: 'auto', model: 'model' } }, sources: { extras: 'extras', auto: 'auto', vlad: 'vlad', google: 'google', zai: 'zai' } };

const CASES = [
    ['the download of an Ollama model', () => load('scripts/textgen-models.js', ['downloadOllamaModel'], DOWNLOADS).downloadOllamaModel(), ['llama2:latest', 'Download may take a while, please wait...']],
    ['the download of a model for TabbyAPI', () => load('scripts/textgen-models.js', ['downloadTabbyModel'], DOWNLOADS).downloadTabbyModel(), ['Author/Model', 'Check the Tabby console for progress…']],
    ['the prompt of an image', () => load('scripts/extensions/stable-diffusion/index.js', ['generatePrompt'], { ...IMAGES, generateQuietPrompt: () => wait(), processReply: reply => reply }).generatePrompt('Describe'), ['Image Generation', 'Generating image prompt with an LLM...']],
    ['the caption for an image', () => load('scripts/extensions/stable-diffusion/index.js', ['generateMultimodalPrompt'], { ...IMAGES, generationMode: { USER_MULTIMODAL: 1 }, getUserAvatarUrl: () => 'user.png', fetch: () => wait() }).generateMultimodalPrompt(1, 'Describe'), ['Image Generation', 'Generating multimodal caption...']],
];

beforeEach(() => { settle = null; });
afterEach(() => { jest.restoreAllMocks(); });

describe('the message of', () => {
    test.each(CASES)('%s goes when that fails', async (name, start, message) => {
        const run = start().catch(() => {});
        await flush();
        await flush();
        expect(running()).toEqual([message]);
        settle.reject(new Error('No server'));
        await run;
        await flush();
        expect(running()).toEqual([]);
    });
});

describe('the files that Vector Storage prepares', () => {
    /** The declarations of the extension that track a run, and what the row says. */
    function loadTracking() {
        const rows = [];
        const context = vm.createContext({ t: text, showRunningWork: (key, work) => rows.push(work && [work.text, work.progress, work.hasRing]) });
        loadDeclarations(context, 'scripts/extensions/vectors/index.js', ['fileRun', 'trackFiles', 'showFileProgress']);
        return { rows, trackFiles: context.trackFiles, showFileProgress: context.showFileProgress };
    }

    test('have one row, which comes with the first file that is not ready', () => {
        const { rows, trackFiles, showFileProgress } = loadTracking();
        for (const file of trackFiles(['ready', 'new', 'large', 'ready'], { isAsked: true })) {
            if (file === 'ready') continue;
            showFileProgress(0);
            if (file === 'large') showFileProgress(0.5);
        }
        expect(rows).toEqual([['2 of 4', 0.25, true], ['3 of 4', 0.5, true], ['3 of 4', 0.625, true], null]);
    });

    test('have no row after an error, and share one while two runs overlap', () => {
        const { rows, trackFiles, showFileProgress } = loadTracking();
        const other = trackFiles(['x', 'y']);
        other.next();
        expect(() => {
            for (const file of trackFiles(['a', 'b'])) {
                showFileProgress(0);
                throw new Error(file);
            }
        }).toThrow('a');
        expect(rows).toEqual([['1 of 4', 0, false]]);
        // The user asks for theirs while the other ones are prepared, so the ring shows until theirs are done.
        for (const file of trackFiles(['own'], { isAsked: true })) {
            showFileProgress(0);
            expect(rows.at(-1)).toEqual(['1 of 5', 0, true]);
            expect(file).toBe('own');
        }
        showFileProgress(0);
        expect(rows.at(-1)).toEqual(['2 of 5', 0.2, false]);
        other.return();
        expect(rows.at(-1)).toBeNull();
    });
});

test('Image Generation knows the models that make a video', () => {
    const makesVideo = (source, model) => load('scripts/extensions/stable-diffusion/index.js', ['isVideoModel'], { ...IMAGES, extension_settings: { sd: { source, model } } }).isVideoModel();
    expect([makesVideo('google', 'veo-3.0-generate-001'), makesVideo('zai', 'cogvideox-3'), makesVideo('zai', 'viduq1-text')]).toEqual([true, true, true]);
    expect([makesVideo('google', 'imagen-4'), makesVideo('zai', 'glm-image'), makesVideo('auto', 'veo-3.0')]).toEqual([false, false, false]);
});
