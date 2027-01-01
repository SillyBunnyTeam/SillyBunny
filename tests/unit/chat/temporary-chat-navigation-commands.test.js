/** @jest-environment jsdom */
/* global globalThis */
import { afterEach, describe, expect, jest, test } from '@jest/globals';
import { importPowerUserModule } from '../../support/util/power-user-harness.js';

const activeCleanups = [];

function cleanupHarnesses() {
    while (activeCleanups.length) {
        activeCleanups.pop()();
    }
}

afterEach(() => {
    jest.restoreAllMocks();
    cleanupHarnesses();
    document.body.innerHTML = '';
});

describe('/random navigation seam', () => {
    async function setupRandom({ opened = true } = {}) {
        cleanupHarnesses();
        jest.resetModules();
        const characters = [
            { name: 'Bunny', avatar: 'bunny.png', chat: 'bunny-chat' },
            { name: 'Seraphina', avatar: 'seraphina.png', chat: 'seraphina-chat' },
        ];
        const selectCharacterById = jest.fn(async () => opened);

        const loaded = await importPowerUserModule({ script: { characters, selectCharacterById } });
        activeCleanups.push(loaded.cleanup);
        await loaded.runReady();

        jest.spyOn(Math, 'random').mockReturnValue(0.99);

        const randomCmd = loaded.mocks.registeredCommands.get('random');
        expect(randomCmd).toBeTruthy();
        return { ...loaded, selectCharacterById, runRandom: randomCmd.callback };
    }

    test('/random opens the character through the seam of a click, which asks before it leaves a temporary chat', async () => {
        const harness = await setupRandom();

        await expect(harness.runRandom(null, '')).resolves.toBe('Seraphina');

        expect(harness.selectCharacterById.mock.calls).toEqual([[1, { switchMenu: false }]]);
        expect(harness.mocks.script.setActiveCharacter).toHaveBeenCalledWith('seraphina.png');
    });

    test('/random opens nothing when there is no character to pick', async () => {
        const harness = await setupRandom();

        await expect(harness.runRandom(null, 'nobody')).resolves.toBeUndefined();

        expect(harness.selectCharacterById).not.toHaveBeenCalled();
        expect(globalThis.toastr.error).toHaveBeenCalled();
    });

    test('/random reports no character when the character did not open', async () => {
        const harness = await setupRandom({ opened: false });

        await expect(harness.runRandom(null, '')).resolves.toBe('');

        expect(harness.mocks.script.setActiveCharacter).not.toHaveBeenCalled();
    });
});
