/* global globalThis */
import { afterAll, beforeEach, expect, test } from '@jest/globals';

import { startAccountServer } from '../../support/util/user-account-harness.js';

const accounts = await startAccountServer();
const originalArguments = globalThis.COMMAND_LINE_ARGS;

beforeEach(() => accounts.reset());

afterAll(async () => {
    globalThis.COMMAND_LINE_ARGS = originalArguments;
    await accounts.close();
});

test.each([
    // The seed has two accounts without a password that are enabled, and one that is disabled.
    ['on the network', { listen: true }, { networkOpen: false, csrfDisabled: false, accountsWithoutPassword: 2 }],
    ['on this machine only', { listen: false }, { networkOpen: false, csrfDisabled: false, accountsWithoutPassword: 0 }],
    ['without CSRF protection', { listen: false, disableCsrf: true }, { networkOpen: false, csrfDisabled: true, accountsWithoutPassword: 0 }],
])('a server with accounts that listens %s', async (_name, args, risks) => {
    globalThis.COMMAND_LINE_ARGS = args;
    expect(await accounts.users.getSecurityRisks()).toEqual(risks);
});
