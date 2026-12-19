import { afterEach, describe, expect, test } from '@jest/globals';

import { bootServerMainHarness } from '../../support/util/server-main-harness.js';

describe('server-main error handler order', () => {
    let harness;

    afterEach(() => {
        harness?.cleanup();
        harness = null;
    });

    test('mounts the route error handler after every other layer of the app', async () => {
        harness = await bootServerMainHarness();

        // Express 4 keeps the layers in `app._router.stack`; Express 5 moves them to `app.router`.
        const stack = harness.app._router?.stack ?? harness.app.router?.stack;
        expect(Array.isArray(stack)).toBe(true);

        const errorHandlerIndexes = stack
            .map((layer, index) => layer.handle?.name === 'handleRouteError' ? index : -1)
            .filter(index => index !== -1);

        // A layer that is mounted after the handler cannot reach it, so its errors end the request without the handler.
        expect(errorHandlerIndexes).toEqual([stack.length - 1]);
        expect(stack.length).toBeGreaterThan(10);
    });
});
