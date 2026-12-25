import { fileURLToPath } from 'node:url';
import { stampCssCacheKeys } from '../../../scripts/stamp-css-cache-keys.js';

const PUBLIC = fileURLToPath(new URL('../../../public', import.meta.url));

let keys;

/**
 * The URL that code under test passes for a stylesheet: the path below `public/` with the key that `npm run stamp:css`
 * writes. A test that names the key by hand breaks on every edit of the sheet.
 * @param {string} sheet Path below `public/`, such as `css/sillybunny-tabs.css`.
 * @returns {string}
 */
export function stylesheetHref(sheet) {
    keys ??= stampCssCacheKeys(PUBLIC).keys;
    if (!keys.has(sheet)) {
        throw new Error(`No reference names ${sheet}, so it has no cache key.`);
    }
    return `${sheet}?v=${keys.get(sheet)}`;
}
