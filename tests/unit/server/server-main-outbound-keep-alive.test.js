import http from 'node:http';
import https from 'node:https';
import { describe, expect, test } from '@jest/globals';

import { KEEP_ALIVE_IDLE_TIMEOUT_MS, KEEP_ALIVE_MAX_SOCKETS, KEEP_ALIVE_MSECS } from '../../../src/outbound-keep-alive.js';
import { bootServerMainHarness } from '../../support/util/server-main-harness.js';

describe('server-main outbound keep-alive wiring', () => {
    test.each([true, false])('enableKeepAlive %s reaches the global agents, the private request filter and the request proxy', async (enableKeepAlive) => {
        const harness = await bootServerMainHarness({ cliArgs: { enableKeepAlive } });
        try {
            for (const agent of [http.globalAgent, https.globalAgent]) {
                expect(agent.keepAlive).toBe(enableKeepAlive);
                expect(agent.maxSockets).toBe(enableKeepAlive ? KEEP_ALIVE_MAX_SOCKETS : Infinity);
                expect(agent.keepAliveMsecs).toBe(enableKeepAlive ? KEEP_ALIVE_MSECS : 1000);
                expect(agent.options.timeout).toBe(enableKeepAlive ? KEEP_ALIVE_IDLE_TIMEOUT_MS : undefined);
            }
            expect(harness.privateRequestFilterInit).toHaveBeenCalledWith(expect.objectContaining({ enableKeepAlive }));
            expect(harness.requestProxyInit).toHaveBeenCalledWith(expect.objectContaining({ enableKeepAlive }));
        } finally {
            harness.cleanup();
        }
    });
});
