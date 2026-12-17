import { EVERY_INPUT } from './hostile-file-names-harness.js';

// The handle of OPEN_MEMBER in tests/support/util/user-account-harness.js, which this module does not import because the coverage test loads it before any server setup.
const OPEN_HANDLE = 'open-user';

/*
 * One row for each field of an account route that takes a handle or a name. The rows run in tests/unit/server/hostile-file-names-users.test.js
 * on the account harness, not on the harness of ROUTE_TABLE, because the routes need the account storage and a session. They read
 * the fields that ROUTE_TABLE rows read (plain, reject, sanitized), plus `anonymous` (no session), `seedFolder` (the account
 * has a folder to archive), `slugText` (the answer must be a slug) and `createsFolder` (an accepted request makes the folder
 * that the answered handle names, and no other).
 */
export const USER_ROUTE_ROWS = [
    { path: '/api/users/disable', field: 'handle', plain: OPEN_HANDLE, reject: [400, 404] },
    { path: '/api/users/enable', field: 'handle', plain: OPEN_HANDLE, reject: [400, 404] },
    { path: '/api/users/promote', field: 'handle', plain: OPEN_HANDLE, reject: [400, 404] },
    { path: '/api/users/demote', field: 'handle', plain: OPEN_HANDLE, reject: [400, 404] },
    { path: '/api/users/delete', field: 'handle', fixed: { purge: true }, plain: OPEN_HANDLE, reject: [400, 404] },
    { path: '/api/users/create', field: 'handle', fixed: { name: 'Created' }, plain: 'created-user', reject: [400], sanitized: EVERY_INPUT, createsFolder: true },
    { path: '/api/users/slugify', field: 'text', plain: 'plain', reject: [400], sanitized: EVERY_INPUT, slugText: true },
    { path: '/api/users/backup', field: 'handle', plain: OPEN_HANDLE, reject: [400, 404], seedFolder: true },
    { path: '/api/users/change-avatar', field: 'handle', fixed: { avatar: '' }, plain: OPEN_HANDLE, reject: [400, 404] },
    { path: '/api/users/change-name', field: 'handle', fixed: { name: 'Renamed' }, plain: OPEN_HANDLE, reject: [400, 404] },
    { path: '/api/users/change-password', field: 'handle', fixed: { newPassword: 'changed' }, plain: OPEN_HANDLE, reject: [400, 404] },
    { path: '/api/users/login', field: 'handle', fixed: { password: '' }, plain: OPEN_HANDLE, reject: [400, 403], anonymous: true },
    { path: '/api/users/recover-step1', field: 'handle', plain: OPEN_HANDLE, reject: [400, 404], anonymous: true },
    { path: '/api/users/recover-step2', field: 'handle', fixed: { code: '000000', newPassword: 'changed' }, reject: [400, 403, 404], anonymous: true },
].map(row => ({ method: 'POST', ...row }));
