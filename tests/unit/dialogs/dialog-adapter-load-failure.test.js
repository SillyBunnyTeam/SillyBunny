import { describe, expect, jest, test } from '@jest/globals';
import { simple } from 'acorn-walk';
import vm from 'node:vm';
import { importOrReport } from '../../../public/scripts/deferred-module.js';
import { readClientModule } from '../../support/util/load-declarations.js';

const ADAPTER_IMPORT = /^\.\/(?:scripts\/)?sillybunny-editor\/adapters\//;

// Files whose dialog openers load an adapter on demand. A failed fetch must reach importOrReport() and stop the opener.
const FILES = [
    'script.js',
    'scripts/chats.js',
    'scripts/extensions.js',
    'scripts/openai.js',
    'scripts/personas.js',
    'scripts/power-user.js',
    'scripts/preset-manager.js',
    'scripts/user.js',
    'scripts/world-info.js',
];

// The Extensions manager adapter loads inside a try block with its own handler, from before the dialog openers moved.
const EXEMPT = new Set(['./sillybunny-editor/adapters/extensions-manager-dialog.js']);

function findAdapterImports(file) {
    const { ast } = readClientModule(file);
    const found = [];
    simple(ast, {
        ImportExpression(node) {
            if (typeof node.source.value === 'string' && ADAPTER_IMPORT.test(node.source.value)) found.push(node);
        },
    });
    return found;
}

function findReportedImports(file) {
    const { ast } = readClientModule(file);
    const reported = new Set();
    simple(ast, {
        CallExpression(node) {
            if (node.callee.type === 'Identifier' && node.callee.name === 'importOrReport') reported.add(node.arguments[0]);
        },
    });
    return reported;
}

describe('a dialog adapter that fails to load', () => {
    test.each(FILES)('%s loads every dialog adapter through importOrReport()', file => {
        const reported = findReportedImports(file);
        const bare = findAdapterImports(file)
            .filter(node => !EXEMPT.has(node.source.value) && !reported.has(node))
            .map(node => `${file}:${node.loc?.start.line ?? node.start} ${node.source.value}`);
        expect(bare).toEqual([]);
    });

    test('the dialog opener reports the failure once and does not open', async () => {
        const { source, ast } = readClientModule('scripts/user.js');
        const node = ast.body.find(item => item.type === 'FunctionDeclaration' && item.id.name === 'changePassword');
        // A vm script has no module loader, so the opener's import() is the call that this test makes fail.
        const opener = source.slice(node.start, node.end).replace(/(?<![.\w])import\(/g, '__import(');

        const toastr = { error: jest.fn() };
        const callGenericPopup = jest.fn();
        const callback = jest.fn();
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const context = vm.createContext({
            console,
            toastr,
            callGenericPopup,
            importOrReport,
            renderTemplateAsync: async () => '<div></div>',
            __import: () => Promise.reject(new Error('Failed to fetch dynamically imported module: misc-dialogs.js')),
        });
        global.toastr = toastr;
        try {
            const changePassword = vm.runInContext(`(${opener.replace(/^async function changePassword/, 'async function')})`, context);
            await changePassword('user', callback);
        } finally {
            delete global.toastr;
            consoleError.mockRestore();
        }

        expect(toastr.error).toHaveBeenCalledTimes(1);
        expect(toastr.error).toHaveBeenCalledWith('Check the server connection, then reload the page', 'A part of SillyBunny could not be loaded', { preventDuplicates: true });
        expect(callGenericPopup).not.toHaveBeenCalled();
        expect(callback).not.toHaveBeenCalled();
    });
});
