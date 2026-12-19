import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from '@jest/globals';

import { setConfigFilePath } from '../../../src/util.js';

setConfigFilePath(fileURLToPath(new URL('../../../default/config.yaml', import.meta.url)));
const { migrateGroupChatsMetadataFormat, GROUPS_MIGRATION_VERSION } = await import('../../../src/endpoints/groups.js');

/*
 * The marker of a user lists the group files that a migration run has seen, plus GROUPS_MIGRATION_VERSION. A group file
 * that is unchanged since that run is never read again, so a step that is added or changed in
 * migrateGroupChatsMetadataFormat() only reaches those users when the version goes up.
 * This pin ties the version to the code of the function. When the hash changes, decide whether the migration gained or
 * changed a step. If it did, raise GROUPS_MIGRATION_VERSION in src/endpoints/groups.js. Then update both values here.
 * A comment or a change of layout does not change the hash.
 */
const PINNED_VERSION = 1;
const PINNED_CODE_HASH = 'defa17c0167427eb56475775f43886621fac0d54ef3bee3452b1e6f7508c8f2c';

function hashOfCode(fn) {
    const code = fn.toString().replace(/\/\/.*$/gm, '').replace(/\s+/g, ' ').trim();
    return createHash('sha256').update(code).digest('hex');
}

describe('group migration version', () => {
    test('goes up together with the code of the migration', () => {
        expect({ version: GROUPS_MIGRATION_VERSION, codeHash: hashOfCode(migrateGroupChatsMetadataFormat) })
            .toEqual({ version: PINNED_VERSION, codeHash: PINNED_CODE_HASH });
    });
});
