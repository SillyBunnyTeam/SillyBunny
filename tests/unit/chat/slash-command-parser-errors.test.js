import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'acorn';
import { describe, expect, test } from '@jest/globals';

const publicRoot = fileURLToPath(new URL('../../../public/', import.meta.url));

/** @returns {string[]} Paths under public/ of the page scripts that construct a SlashCommandParserError */
function listConstructingFiles(directory = '') {
    return readdirSync(join(publicRoot, directory)).flatMap((name) => {
        const relative = join(directory, name);
        if (['lib', 'third-party', 'quick-image-gen'].includes(name)) {
            return [];
        }
        if (statSync(join(publicRoot, relative)).isDirectory()) {
            return listConstructingFiles(relative);
        }
        return name.endsWith('.js') && readFileSync(join(publicRoot, relative), 'utf8').includes('new SlashCommandParserError(') ? [relative] : [];
    });
}

function walk(node, visit) {
    if (!node || typeof node.type !== 'string') {
        return;
    }
    visit(node);
    for (const value of Object.values(node)) {
        for (const child of Array.isArray(value) ? value : [value]) {
            if (child && typeof child === 'object') {
                walk(child, visit);
            }
        }
    }
}

const isThisProperty = (node, name) => node?.type === 'MemberExpression' && node.object.type === 'ThisExpression' && node.property.name === name;

describe('every SlashCommandParserError is built with the whole script text', () => {
    const files = listConstructingFiles().map(file => file.split('\\').join('/'));
    const sites = files.flatMap((file) => {
        const found = [];
        walk(parse(readFileSync(join(publicRoot, file), 'utf8'), { ecmaVersion: 'latest', sourceType: 'module', locations: true }), (node) => {
            if (node.type === 'NewExpression' && node.callee.name === 'SlashCommandParserError') {
                found.push({ file, line: node.loc.start.line, args: node.arguments });
            }
        });
        return found;
    });

    test('the parser builds them, and the scan finds its throw sites', () => {
        expect(files).toContain('scripts/slash-commands/SlashCommandParser.js');
        expect(sites.length).toBeGreaterThanOrEqual(11);
    });

    test('each site passes the message, this.text and an index', () => {
        const wrong = sites
            .filter(({ args }) => args.length !== 3 || !isThisProperty(args[1], 'text'))
            .map(({ file, line }) => `${file}:${line}`);

        expect(wrong).toEqual([]);
    });
});
