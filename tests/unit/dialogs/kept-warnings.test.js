/**
 * @jest-environment jsdom
 */
import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { parse } from 'acorn';
import { full } from 'acorn-walk';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { loadDeclarations } from '../../support/util/load-declarations.js';
import { useToastrHarness } from '../../support/util/toastr-harness.js';

const harness = useToastrHarness();
const { advance, finishAnimations } = harness;
const publicRoot = fileURLToPath(new URL('../../../public/', import.meta.url));

/** Vendored code, and an extension that is kept as its author wrote it. */
const NOT_OURS = /^(?:lib|scripts\/extensions\/(?:third-party|quick-image-gen))\//;

/** Every `toastr.error()` and `toastr.warning()` that passes a `timeOut` of 0. */
function findStayingCalls() {
    const found = [];
    for (const file of readdirSync(publicRoot, { recursive: true }).map(name => name.split(path.sep).join('/'))) {
        if (!file.endsWith('.js') || NOT_OURS.test(file)) {
            continue;
        }
        const source = readFileSync(path.join(publicRoot, file), 'utf8');
        if (!source.includes('toastr') || !source.includes('timeOut: 0')) {
            continue;
        }
        full(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }), (node) => {
            if (node.type === 'CallExpression' && ['error', 'warning'].includes(node.callee.property?.name) && /toastr?$|toast$/.test(source.slice(node.callee.object?.start, node.callee.object?.end))
                && node.arguments.some(argument => argument.type === 'ObjectExpression' && argument.properties.some(option => option.key?.name === 'timeOut' && option.value.value === 0))) {
                found.push(file);
            }
        });
    }
    return found;
}

test('only a page that could not finish starting has a message of its own that stays; every other one asks for it as critical', () => {
    expect(findStayingCalls()).toEqual(['script.js']);
});

describe('the warning about the old Guided Generations fork', () => {
    let dismissed;

    beforeEach(() => {
        dismissed = jest.fn();
        const context = vm.createContext({
            extensionNames: [], oldExtensionName: '', shouldWarnOldExtensionDeprecated: () => true,
            markOldExtensionWarningDismissed: dismissed,
            notificationStore: harness.toastQueue.notificationStore,
            toastr: harness.toastr,
        });
        loadDeclarations(context, 'scripts/extensions/guided-generations/index.js', ['maybeWarnOldExtensionDeprecated']);
        context.maybeWarnOldExtensionDeprecated();
    });

    test('comes back at the next start while it is only in the notification centre, and not once Clear has removed it', async () => {
        await advance(4000);
        await finishAnimations();
        expect(harness.toastQueue.notificationStore.entries).toHaveLength(1);
        expect(dismissed).not.toHaveBeenCalled();

        harness.toastQueue.notificationStore.clear();
        await finishAnimations();
        expect(dismissed).toHaveBeenCalledTimes(1);
    });

    test('does not come back after Dismiss on its banner', async () => {
        harness.toastQueue.getNotificationQueue().shown[0].querySelector('.toast-close-button').click();
        await finishAnimations();
        expect(dismissed).toHaveBeenCalledTimes(1);
    });
});
