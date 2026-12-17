import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from '@jest/globals';

const conversationDirectory = fileURLToPath(new URL('../../../public/scripts/sillybunny-conversation/', import.meta.url));

// The writers skip the check of the target when `validateTarget` is not given, so a path that nobody is waiting for and
// that forgets it writes into a chat that was deleted while the reply was made. This reads the source because the
// omission is a missing argument at a call, which no running test of one caller can tell from a correct call.
// The picture that may follow a message is a writer too: its request is long, and it writes the picture itself.
const WRITERS = ['postCharacterReply', 'postMemberConversationReply', 'generateSelfieFromContext', 'maybeGenerateSpontaneousImage'];
const DEFINITIONS = 'generation.js';
// The user starts these and sees the result at once, and a deleted chat is not drawn, so they pass no check.
const USER_DRIVEN = ['timeline-render.js', 'timeline-slash-commands.js'];

const CALL = new RegExp(`(?<!function\\s)\\b(?:${WRITERS.join('|')})\\(`, 'g');
const GIVEN = /\bvalidateTarget\b(?!\s*:\s*(?:null|undefined)\b)/;

function listSources(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            return entry.name === 'data' ? [] : listSources(file);
        }
        return entry.name.endsWith('.js') ? [file] : [];
    });
}

/** The text between the parenthesis that opens at `start` and its pair, with quoted text skipped. */
function readArguments(source, start) {
    let depth = 0;
    let quote = null;
    for (let index = start; index < source.length; index++) {
        const char = source[index];
        if (quote) {
            if (char === '\\') {
                index++;
            } else if (char === quote) {
                quote = null;
            }
        } else if (char === '\'' || char === '"' || char === '`') {
            quote = char;
        } else if (char === '(') {
            depth++;
        } else if (char === ')' && --depth === 0) {
            return source.slice(start + 1, index);
        }
    }
    throw new Error('A call that never closes');
}

function findCalls(file) {
    const source = readFileSync(file, 'utf8');
    return [...source.matchAll(CALL)]
        .map(match => ({
            writer: match[0].slice(0, -1),
            line: source.slice(0, match.index).split('\n').length,
            given: GIVEN.test(readArguments(source, match.index + match[0].length - 1)),
        }));
}

const calls = new Map(listSources(conversationDirectory).map(file => [path.relative(conversationDirectory, file).split(path.sep).join('/'), findCalls(file)]));

describe('the callers of the writers of an automatic message', () => {
    test('pass validateTarget, except for the actions that the user starts', () => {
        const missing = [...calls]
            .filter(([file]) => file !== DEFINITIONS && !USER_DRIVEN.includes(file))
            .flatMap(([file, found]) => found.filter(call => !call.given).map(call => `${file}:${call.line} ${call.writer}`));

        expect(missing).toEqual([]);
    });

    test('are found, so that the check above cannot pass by reading nothing', () => {
        const checked = [...calls].filter(([file]) => file !== DEFINITIONS && !USER_DRIVEN.includes(file)).flatMap(([, found]) => found);

        expect(checked.length).toBeGreaterThanOrEqual(8);
        expect(checked.every(call => call.given)).toBe(true);
    });

    test('keep the list of user-driven files to files that still call a writer without it', () => {
        for (const file of USER_DRIVEN) {
            expect(calls.get(file)?.some(call => !call.given)).toBe(true);
        }
    });
});
