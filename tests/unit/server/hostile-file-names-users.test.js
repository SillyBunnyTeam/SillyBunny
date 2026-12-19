import { afterAll, beforeAll, describe, expect, test } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';

import { USER_ROUTE_ROWS as ROWS } from '../../support/util/hostile-file-names-users-routes.js';
import { ADMIN, OPEN_MEMBER, readReply, startAccountServer } from '../../support/util/user-account-harness.js';
import { diffTrees, EVERY_INPUT, hashTree, inputsForRow } from '../../support/util/hostile-file-names-harness.js';
import { ROW_TIMEOUT_MS } from '../../support/util/hostile-file-names-suite.js';

/*
 * The account routes take a handle. A handle is the key of an account in the storage, and it becomes a folder name only
 * for an account that exists (backup, purge). The rows (tests/support/util/hostile-file-names-users-routes.js) check that no hostile
 * handle ends in a folder, a 500, or a success that the row does not allow, and that nothing changes in the data root
 * apart from the storage. The routes are the real ones, behind the real session, on the harness of the account tests.
 */
const harness = await startAccountServer();
const OUTSIDE_FILE_TEXT = 'outside-file-contents';
const outsideRoot = path.join(harness.dataRoot, 'outside');

const SLUG = /^[a-z0-9-]*$/;
let admin;
let addresses = 0;

async function send(row, value) {
    await harness.reset();
    fs.mkdirSync(outsideRoot, { recursive: true });
    fs.writeFileSync(path.join(outsideRoot, 'sentinel'), OUTSIDE_FILE_TEXT);
    // Each anonymous request comes from a new address, so that the login and recovery limits do not answer instead of the route.
    if (row.seedFolder) {
        fs.mkdirSync(harness.userRoot(OPEN_MEMBER.handle), { recursive: true });
        fs.writeFileSync(path.join(harness.userRoot(OPEN_MEMBER.handle), 'settings.json'), '{}');
    }
    const client = row.anonymous ? harness.client(`10.9.${Math.floor(addresses / 250)}.${(addresses++ % 250) + 1}`) : admin;
    const baseline = hashTree(harness.dataRoot);
    const reply = await readReply(await client.post(row.path, { ...row.fixed, [row.field]: value }));
    const changes = diffTrees(baseline, hashTree(harness.dataRoot));
    return { ...reply, changes };
}

beforeAll(async () => {
    await harness.reset();
    admin = await harness.loginAs(ADMIN);
});

afterAll(async () => {
    await harness.close();
});

// The standard list of the table, without the rows that name the data root of another harness.
const inputs = inputsForRow({}, { outsideRoot });

describe('hostile handles and names on the account routes', () => {
    test.each(ROWS)('POST $path $field refuses hostile names or keeps them inside the data root', async (row) => {
        const failures = [];
        const sanitized = row.sanitized === EVERY_INPUT ? null : new Set(row.sanitized ?? []);
        if (row.plain !== undefined) {
            const { status } = await send(row, row.plain);
            if (status < 200 || status >= 300) {
                failures.push(`plain value ${row.plain}: answered ${status}, so this row does not reach the name handling`);
            }
        }
        for (const { label, value } of inputs) {
            const { status, body, changes } = await send(row, value);
            const isSuccess = status >= 200 && status < 300;
            if (isSuccess && sanitized && !sanitized.has(label)) {
                failures.push(`${label}: accepted with ${status}, but this row must refuse it`);
            }
            if (status >= 500) {
                failures.push(`${label}: answered ${status}`);
            }
            if (!isSuccess && status < 500 && !row.reject.includes(status)) {
                failures.push(`${label}: answered ${status}, which is not in the reject set ${row.reject.join(', ')}`);
            }
            if (isSuccess && row.createsFolder && !SLUG.test(String(body?.handle))) {
                failures.push(`${label}: answered the handle ${JSON.stringify(body?.handle)}, which is not a slug`);
            }
            // Creating an account makes the folders of every account that has none, and no other folder.
            const folders = row.createsFolder ? await harness.users.getAllUserHandles() : [];
            const stray = changes.filter(change => !isStorageEntry(change) && !folders.includes(change.split('/')[0]));
            if (stray.length > 0) {
                failures.push(`${label}: changed the data root: ${stray.join(', ')}`);
            }
            if (JSON.stringify(body).includes(OUTSIDE_FILE_TEXT)) {
                failures.push(`${label}: answered with contents from outside`);
            }
            if (isSuccess && row.slugText && !SLUG.test(String(body))) {
                failures.push(`${label}: answered ${JSON.stringify(body)}, which is not a slug`);
            }
        }
        expect(failures).toEqual([]);
    }, ROW_TIMEOUT_MS);
});

const isStorageEntry = change => change.startsWith('_storage') || change.startsWith('_uploads');
