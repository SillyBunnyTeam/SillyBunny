/** @jest-environment jsdom */
import { describe, expect, test } from '@jest/globals';

import { LIVE_API_COMMANDS } from '../../../public/scripts/extensions/connection-manager/profile-change-model.js';
import { importConnectionManagerModule } from '../../support/util/connection-manager-harness.js';

/**
 * Every command that the profile read runs, with what its slash command reads when no argument is given:
 * `live` follows the live Backend Type (`main_api`, the live Chat Completion source or the live Text Completion type),
 * `settings` reads a settings object that does not change with the live Backend Type.
 * A command that is new to the profile read fails the coverage test until it is added here.
 */
const COMMAND_READS = {
    // live: the backend's own control, key or preset manager.
    'api': 'live',
    'preset': 'live',
    'api-url': 'live',
    'model': 'live',
    'secret-id': 'live',
    'service-tier': 'live',
    'custom-endpoint-profile': 'live',
    'openrouter-providers': 'live',
    'additional-parameters': 'live',
    // settings: one settings object each.
    'proxy': 'settings',
    'stop-strings': 'settings',
    'start-reply-with': 'settings',
    'reasoning-template': 'settings',
    'request-reasoning': 'settings',
    'reasoning-effort': 'settings',
    'verbosity': 'settings',
    'enable-web-search': 'settings',
    'request-images': 'settings',
    'request-image-resolution': 'settings',
    'request-image-aspect-ratio': 'settings',
    'custom-reasoning-preset': 'settings',
    'custom-reasoning-param-format': 'settings',
    'custom-reasoning-param-name': 'settings',
    'custom-reasoning-enabled-value': 'settings',
    'custom-reasoning-disabled-value': 'settings',
    'custom-include-body': 'settings',
    'custom-exclude-body': 'settings',
    'custom-include-headers': 'settings',
    'prompt-post-processing': 'settings',
    'regex-preset': 'settings',
    'sysprompt': 'settings',
    'sysprompt-state': 'settings',
    'instruct': 'settings',
    'context': 'settings',
    'instruct-state': 'settings',
    'tokenizer': 'settings',
};

/** The commands the profile read runs, taken from the tables the Connection Manager lends to the dirty state. */
async function readRegisteredCommands() {
    const { mocks } = await importConnectionManagerModule();
    const [source] = mocks.dirtyState.registerProfileDirtySource.mock.calls[0];
    return { tables: source.tables, ids: [...new Set([...source.tables.ccCommands, ...source.tables.tcCommands])] };
}

describe('profile commands that read the live Backend Type', () => {
    test('every command of the profile read is classified, so a new command cannot skip the question', async () => {
        const { ids } = await readRegisteredCommands();

        expect(ids.filter(id => !Object.hasOwn(COMMAND_READS, id))).toEqual([]);
        expect(Object.keys(COMMAND_READS).filter(id => !ids.includes(id))).toEqual([]);
    });

    test('LIVE_API_COMMANDS names exactly the commands that read the live Backend Type', async () => {
        const { ids } = await readRegisteredCommands();
        // The atomic Custom connection of #6101 is read from the live Custom connection, without a command of its own.
        const live = [...ids.filter(id => COMMAND_READS[id] === 'live'), 'custom-connection'];

        expect([...LIVE_API_COMMANDS].sort()).toEqual(live.sort());
    });
});
