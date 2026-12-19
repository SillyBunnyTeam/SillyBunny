import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';
import { SURFACES } from '../../support/helpers/surfaces/index.js';
import { LEFT_OUT_SOURCES } from '../../support/helpers/surfaces/left-out.js';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** The calls that open a dialog, a window, a popover, an action menu, a side panel or a popup. */
const OPEN_CALL = /\b(?:openDialog|openWindow|openPopover|openActionMenu|openSidePanel|callGenericPopup)\(|new Popup\(/;
/** Code that SillyBunny does not own or that is not a surface: vendored libraries, third-party extensions, generated output. */
const SKIPPED_DIRECTORIES = new Set(['lib', 'third-party', 'quick-image-gen', 'node_modules']);

function sourceFiles(directory) {
    return fs.readdirSync(path.join(repositoryRoot, directory), { withFileTypes: true }).flatMap(entry => {
        const relative = `${directory}/${entry.name}`;
        if (entry.isDirectory()) {
            return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourceFiles(relative);
        }
        return entry.name.endsWith('.js') ? [relative] : [];
    });
}

const filesThatOpenSomething = ['public/script.js', ...sourceFiles('public/scripts')]
    .filter(file => OPEN_CALL.test(fs.readFileSync(path.join(repositoryRoot, file), 'utf8')))
    .sort();
const registeredSources = new Set(SURFACES.flatMap(surface => surface.sources));

describe('the surface registry covers what opens a surface', () => {
    test('every file that opens a dialog, menu or popup is a source of a surface or is left out with a reason', () => {
        const unaccounted = filesThatOpenSomething.filter(file => !registeredSources.has(file) && !(file in LEFT_OUT_SOURCES));
        // A file named here opens a surface and is in neither the registry nor helpers/surfaces/left-out.js: register a surface for it, or list it with the reason.
        expect(unaccounted).toEqual([]);
    });

    test('a file that is left out opens a surface, and no surface names it', () => {
        const stale = Object.keys(LEFT_OUT_SOURCES).filter(file => !filesThatOpenSomething.includes(file));
        const registered = Object.keys(LEFT_OUT_SOURCES).filter(file => registeredSources.has(file));
        // Stale entries no longer open a dialog, menu or popup; registered ones are a surface's source now. Remove both from left-out.js.
        expect({ stale, registered }).toEqual({ stale: [], registered: [] });
    });

    test('every reason says something', () => {
        const short = Object.entries(LEFT_OUT_SOURCES).filter(([, reason]) => reason.trim().length <= 20).map(([file]) => file);
        expect(short).toEqual([]);
    });
});
