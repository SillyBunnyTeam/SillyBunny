import { createArchive, planArchiveNames } from '../sillybunny-conversation/details/bulk-archive.js';
import { download } from '../utils.js';

/** Loaded when an export starts, so that nothing of the library is fetched at start-up. */
export async function loadJsZip() {
    if (!globalThis.JSZip) await import('../../lib/jszip.min.js');
    return globalThis.JSZip;
}

/**
 * Hands the user the files of an Export action: one file as it is, several as one ZIP of those files, which is what the
 * single export of each item gives. Nothing is downloaded when there is no file.
 * @param {{ name: string, text: string }[]} files `name` is the item's name, without the extension.
 * @param {{ fallback: string, archiveName: string }} options `fallback` names a file whose item name has nothing usable
 *     left, and `archiveName` is the ZIP's name without its extension.
 */
export async function downloadJsonFiles(files, { fallback, archiveName }) {
    if (files.length === 1) {
        download(files[0].text, `${files[0].name}.json`, 'application/json');
    } else if (files.length > 1) {
        const names = planArchiveNames(files.map(file => ({ name: file.name, fallback })), '.json');
        const blob = await createArchive(await loadJsZip(), files.map((file, index) => ({ name: names[index], data: file.text })));
        download(blob, `${archiveName}.zip`, 'application/zip');
    }
}
