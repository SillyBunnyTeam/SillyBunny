/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import { loadExpressionsModule } from '../../support/util/expressions-module-harness.js';
import { settled } from '../../support/util/upstream-extension-harness.js';

const scripts = '../../../public/scripts';
const LABELS = ['joy', 'sadness', 'surprise'];

let harness;
let refused;

/** The extension with a chat open, three expressions, no sprites, and a server that refuses the sprites of `refused`. */
async function loadExpressions() {
    harness = await loadExpressionsModule({
        chat: [{ name: 'Bunny', is_user: false, mes: 'Hi!' }],
        // The local classifier, which takes its list of expressions from the server.
        expressionsSettings: { api: 0, agentSpriteGenerationMode: 'individual' },
        fetch: jest.fn(async (url, options) => {
            if (url === '/api/extra/classify/labels') return { ok: true, json: async () => ({ labels: [...LABELS] }) };
            if (String(url).startsWith('/api/sprites/get')) return { ok: true, json: async () => [] };
            if (url === '/api/sprites/upload') {
                const isRefused = refused.includes(options.body.get('label'));
                return { ok: !isRefused, status: isRefused ? 500 : 200, json: async () => ({ ok: true }) };
            }
            return { ok: true, blob: async () => new Blob(['picture'], { type: 'image/png' }) };
        }),
    });
    document.body.insertAdjacentHTML('beforeend', '<div id="expressions_generate_missing_sprites"></div><div id="image_list"></div>');
    const [{ SlashCommandParser }, { Popup }, agent] = await Promise.all([
        import(`${scripts}/slash-commands/SlashCommandParser.js`),
        import(`${scripts}/popup.js`),
        import(`${scripts}/extensions/expressions/expressions-agent.js`),
    ]);
    Popup.show.confirm.mockResolvedValue(1);
    agent.maybeGenerateExpressionSprite.mockResolvedValue('/user/images/generated.png');
    await harness.expressionsModule.init();
    $('#image_list').data('name', 'Bunny');
    return { toastr: harness.toastr, upload: SlashCommandParser.addCommandObject.mock.calls.map(([command]) => command).find(({ name }) => name === 'expression-upload').callback };
}

beforeEach(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    refused = [];
});

afterEach(() => harness?.cleanup());

describe('/expression-upload', () => {
    test('returns no name when the server refuses the sprite', async () => {
        refused = ['joy'];
        const { toastr, upload } = await loadExpressions();

        await expect(upload({ name: 'Bunny', label: 'joy', folder: 'Bunny' }, '/picture.png')).resolves.toBe('');

        expect(toastr.error).toHaveBeenCalledWith('Failed to upload image');
    });

    test('returns the name of the sprite that it stored', async () => {
        const { toastr, upload } = await loadExpressions();

        await expect(upload({ name: 'Bunny', label: 'joy', folder: 'Bunny' }, '/picture.png')).resolves.toBe('joy');

        expect(toastr.error).not.toHaveBeenCalled();
    });
});

describe('Generate Missing Sprites', () => {
    test('counts only the sprites that the server stored', async () => {
        refused = ['sadness', 'surprise'];
        const { toastr } = await loadExpressions();

        toastr.info.mockReturnValue($('<div>'));

        document.getElementById('expressions_generate_missing_sprites').click();
        await settled(() => expect(toastr.success).toHaveBeenCalledWith('Generated 1 expression sprite(s)', 'Sprite generation', expect.any(Object)));

        expect(toastr.warning).toHaveBeenCalledWith('2 expression sprite(s) could not be generated. Check Quick Image Gen settings and the console.', 'Sprite generation');
    });
});
