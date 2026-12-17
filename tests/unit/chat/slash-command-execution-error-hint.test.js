import { describe, expect, test } from '@jest/globals';

import { SlashCommandExecutionError } from '../../../public/scripts/slash-commands/SlashCommandExecutionError.js';

function errorAt(script, commandText) {
    const start = script.indexOf(commandText);
    return new SlashCommandExecutionError(null, 'boom', 'bogus', start, start + commandText.length, commandText, script);
}

describe('SlashCommandExecutionError.hint', () => {
    test('shows the whole error line when more lines follow', () => {
        const hint = errorAt('/echo one\n/bogus two\n/echo three', '/bogus').hint;

        expect(hint.split('\n')).toContain('1:  /bogus two');
    });

    test('shows the whole error line at the end of the script', () => {
        const hint = errorAt('/echo one\n/bogus two', '/bogus').hint;

        expect(hint.split('\n')).toContain('1:  /bogus two');
    });

    test('shows the whole line of a script with one line', () => {
        const hint = errorAt('/bogus two\n', '/bogus').hint;

        expect(hint.split('\n')[0]).toBe('0:  /bogus two');
    });
});
