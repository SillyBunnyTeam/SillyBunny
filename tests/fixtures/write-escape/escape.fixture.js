import { test } from '@playwright/test';
import { createServer } from 'node:http';
import { stubWrites } from '../../support/app/writes.js';

/*
 * Not a spec of the suite (it does not end in `.e2e.js`). tests/support-modules.e2e.js runs it as a child process and reads
 * which of its tests failed and with what message. The page needs no app: a server that answers every request is enough to
 * tell a stub from the server.
 */

let server;
let origin;

test.beforeAll(async () => {
    server = createServer((request, response) => {
        response.setHeader('content-type', request.url === '/' ? 'text/html' : 'application/json');
        response.end(request.url === '/' ? '<!doctype html><title>fixture</title>' : '{"answeredBy":"server"}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => server.close());

const saveSettings = page => page.evaluate(() => fetch('/api/settings/save', { method: 'POST', body: JSON.stringify({ _version: 1 }) }).then(answer => answer.json()));

test('a save through a route that ends in continue() while the test goes on', async ({ page }) => {
    await stubWrites(page);
    await page.route('**/*', route => route.continue());
    await page.goto(origin);

    await saveSettings(page);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
});

test('a save through a route that ends in continue() as the last step of the test', async ({ page }) => {
    await stubWrites(page);
    await page.route('**/*', route => route.continue());
    await page.goto(origin);

    await saveSettings(page);
});

test('a save through a route that ends in fallback()', async ({ page }) => {
    await stubWrites(page);
    await page.route('**/*', route => route.fallback());
    await page.goto(origin);

    await saveSettings(page);
});

test('a test that follows a failed one is not blamed', async ({ page }) => {
    await stubWrites(page);
    await page.goto(origin);

    await saveSettings(page);
});
