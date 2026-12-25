import { Transform, pipeline } from 'node:stream';
import zlib from 'node:zlib';

/**
 * The deflate level of backup entries. `archiver('zip')` deflated at zlib's best-speed level when no level was given,
 * so the backup size and time stay what they were.
 */
export const BACKUP_DEFLATE_LEVEL = 1;

const EMPTY_CHUNK = new Uint8Array(0);
const ZIP_OS_UNIX = 3;
const UNIX_FILE_TYPE_REGULAR = 0o100000;
const UNIX_FILE_TYPE_DIRECTORY = 0o040000;
const UNIX_PERMISSION_MASK = 0o7777;
const DOS_ATTRIBUTE_ARCHIVE = 0x20;
const DOS_ATTRIBUTE_DIRECTORY = 0x10;

/** @type {Int32Array | null} */
let crcTable = null;

/**
 * CRC-32 for runtimes whose `node:zlib` has no `crc32()`.
 * @param {Uint8Array} chunk Bytes to add
 * @param {number} [previous=0] CRC of the bytes before this chunk
 * @returns {number} CRC-32 of all bytes so far, as an unsigned integer
 */
export function crc32Fallback(chunk, previous = 0) {
    if (!crcTable) {
        crcTable = new Int32Array(256);
        for (let n = 0; n < 256; n++) {
            let c = n;
            for (let k = 0; k < 8; k++) {
                c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
            }
            crcTable[n] = c;
        }
    }

    let crc = ~previous;
    for (let i = 0; i < chunk.length; i++) {
        crc = crcTable[(crc ^ chunk[i]) & 0xff] ^ (crc >>> 8);
    }
    return ~crc >>> 0;
}

/**
 * Running CRC-32: `crc32(chunk, crcOfEarlierBytes)`. The native one is an order of magnitude faster than any JavaScript loop.
 * @type {(chunk: Uint8Array, previous?: number) => number}
 */
export const crc32 = typeof zlib.crc32 === 'function' ? zlib.crc32 : crc32Fallback;

/**
 * Builds the `os` and `attrs` fields that fflate writes to a ZIP entry so that an extractor restores the Unix permissions.
 * The layout is the one that the earlier archiver backup wrote: the Unix mode (with its file type) in the high 16 bits of
 * the external attributes, plus the DOS archive or directory bit.
 * @param {number} mode `st_mode` of the file or folder; only its permission bits are used
 * @param {boolean} [directory=false] Whether the entry is a folder
 * @returns {{ os: number, attrs: number }} Fields to assign to an fflate ZIP entry before it is added
 */
export function getZipUnixAttributes(mode, directory = false) {
    const fileType = directory ? UNIX_FILE_TYPE_DIRECTORY : UNIX_FILE_TYPE_REGULAR;
    const dosAttribute = directory ? DOS_ATTRIBUTE_DIRECTORY : DOS_ATTRIBUTE_ARCHIVE;
    // Multiplication, not a shift: the result can pass 2^31 and a shift would make it negative.
    const attrs = ((mode & UNIX_PERMISSION_MASK) | fileType) * 0x10000 + dosAttribute;
    return { os: ZIP_OS_UNIX, attrs };
}

/**
 * Cleans a path inside the user folder into a portable ZIP entry name accepted by `yauzl` on restore.
 * A Linux file name can hold backslashes, colons, or `..` after a backslash, and `yauzl` refuses the whole archive
 * for any entry with a backslash, a drive prefix such as `C:`, a leading slash, or a `..` path segment.
 * Repeats normalization to a fixed point because resolving `..` or stripping slashes can expose another drive prefix
 * or leading slash.
 * @param {string} relativePath Path below the user folder, with forward slashes; a folder ends in `/`
 * @returns {string} Name for the ZIP entry, or an empty string when nothing is left of the path
 */
export function getZipEntryName(relativePath) {
    const clean = (name) => {
        const isDirectory = /[/\\]$/.test(name);
        const collapsed = name.split(/[/\\]+/).join('/').replace(/^\w+:/, '').replace(/^\/+/, '');
        const segments = [];
        for (const segment of collapsed.split('/')) {
            if (!segment || segment === '.') {
                continue;
            }
            if (segment === '..') {
                if (segments.length > 0) {
                    segments.pop();
                }
                continue;
            }
            segments.push(segment);
        }
        if (segments.length === 0) {
            return '';
        }
        return isDirectory ? `${segments.join('/')}/` : segments.join('/');
    };

    let name = relativePath;
    let cleaned = clean(name);
    while (cleaned !== name) {
        name = cleaned;
        cleaned = clean(name);
    }
    return name;
}

/**
 * The general-purpose flag bits that tell an extractor how hard the entry was deflated (same values as fflate's own entries).
 * @param {number} level zlib level
 * @returns {number} Value for the `flag` field of an fflate ZIP entry
 */
function getDeflateFlag(level) {
    if (level === 1) {
        return 3;
    }
    if (level < 6) {
        return 2;
    }
    return level === 9 ? 1 : 0;
}

/**
 * An entry for fflate's `Zip` writer whose data is deflated by native zlib.
 * fflate only needs the fields below, with `size` and `crc` (of the uncompressed data) final when the last chunk is
 * delivered to `ondata`, which `Zip.add()` installs. fflate stays the container writer; this class replaces its
 * JavaScript deflate, and computes the CRC-32 and the size on the stream that goes into the compressor.
 */
export class NativeDeflateZipEntry {
    /**
     * @param {string} filename Name of the entry inside the archive
     * @param {object} [options] Entry metadata, set before the entry is added to the `Zip`
     * @param {Date} [options.mtime] Modification time (1980 to 2099)
     * @param {number} [options.mode] `st_mode` of the source file
     * @param {number} [options.maxUncompressedBytes] Exclusive byte limit; reaching it aborts the stream before a ZIP32 header can wrap
     */
    constructor(filename, { mtime = undefined, mode = undefined, maxUncompressedBytes = undefined } = {}) {
        this.filename = filename;
        this.compression = 8;
        this.flag = getDeflateFlag(BACKUP_DEFLATE_LEVEL);
        this.size = 0;
        this.crc = 0;
        this.maxUncompressedBytes = typeof maxUncompressedBytes === 'number' && Number.isFinite(maxUncompressedBytes)
            ? maxUncompressedBytes
            : undefined;
        /** @type {((error: Error | null, chunk: Uint8Array | null, final: boolean) => void) | undefined} */
        this.ondata = undefined;
        /** @type {import('node:stream').Stream[]} */
        this.streams = [];
        if (mtime !== undefined) {
            this.mtime = mtime;
        }
        if (mode !== undefined) {
            Object.assign(this, getZipUnixAttributes(mode));
        }
    }

    /**
     * Starts compressing a source stream. The source's bytes go through a checksum step into the deflate stream, so
     * the size and CRC always describe exactly the bytes that were compressed, whatever happens to the file meanwhile.
     * Backpressure holds along the whole chain: the caller reads the returned stream and the source is paused behind it.
     * @param {import('node:stream').Readable} source Uncompressed data
     * @returns {import('node:zlib').DeflateRaw} Stream of compressed chunks
     */
    start(source) {
        const deflate = zlib.createDeflateRaw({ level: BACKUP_DEFLATE_LEVEL });
        // The entry's fields are updated inside the stream's own callbacks, so `this` is captured here.
        const entry = this;
        const checksum = new Transform({
            transform(chunk, _encoding, callback) {
                if (entry.maxUncompressedBytes !== undefined && entry.size + chunk.length >= entry.maxUncompressedBytes) {
                    callback(new Error(`Backup entry ${JSON.stringify(entry.filename)} grew past the ZIP32 size limit while reading.`));
                    return;
                }
                entry.crc = crc32(chunk, entry.crc);
                entry.size += chunk.length;
                callback(null, chunk);
            },
        });

        this.streams = [source, checksum, deflate];
        // A failure of any step destroys the others with the same error, and the reader of `deflate` receives it.
        // fflate's Zip keeps every entry until the archive ends, so the streams are released as soon as this chain is
        // over. Otherwise each entry would keep the zlib buffers of its deflate stream for the whole backup.
        pipeline(source, checksum, deflate, () => {
            this.streams = [];
        });
        return deflate;
    }

    /**
     * Delivers the last (empty) chunk. Call it after the compressed stream ended without an error.
     * @returns {void}
     */
    finish() {
        this.ondata?.(null, EMPTY_CHUNK, true);
    }

    /**
     * Stops the compression and releases the source, for an aborted backup.
     * @returns {void}
     */
    destroy() {
        const streams = this.streams;
        this.streams = [];
        for (const stream of streams) {
            stream.destroy();
        }
    }

    /**
     * Called by `Zip.terminate()`.
     * @returns {void}
     */
    terminate() {
        this.destroy();
    }
}
