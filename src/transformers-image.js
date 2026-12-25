import { Buffer } from 'node:buffer';

// Leading bytes of each image format that the server's jimp decodes, as [offset, hex] pairs.
const IMAGE_SIGNATURES = [
    [[0, '89504e470d0a1a0a']], // PNG and APNG
    [[0, 'ffd8ff']], // JPEG
    [[0, '47494638']], // GIF
    [[0, '424d']], // BMP
    [[0, '49492a00']], // TIFF, little-endian
    [[0, '4d4d002a']], // TIFF, big-endian
    [[0, '52494646'], [8, '57454250']], // WebP
    [[4, '6674797061766966']], // AVIF
].map(parts => parts.map(([offset, hex]) => ({ offset, bytes: Buffer.from(hex, 'hex') })));

/** @type {Promise<{ Jimp: typeof import('./jimp.js').Jimp, JimpRawImage: any }>|null} */
let decoderPromise = null;

/**
 * Builds the jimp-backed RawImage class on first use.
 * SillyBunny: sillytavern-transformers and jimp load only when an image is decoded, not at server boot.
 * @returns {Promise<{ Jimp: typeof import('./jimp.js').Jimp, JimpRawImage: any }>} jimp and the RawImage subclass
 */
function loadDecoder() {
    if (!decoderPromise) {
        decoderPromise = (async () => {
            const { RawImage } = await import('sillytavern-transformers');
            const { Jimp } = await import('./jimp.js');
            /**
             * RawImage that resizes with the server's jimp and cuts and pads with plain pixel copies. On the browser
             * code path, which sillytavern-transformers takes under Bun, RawImage.resize(), crop(), center_crop() and
             * pad() need OffscreenCanvas, which Bun lacks.
             */
            class JimpRawImage extends RawImage {
                /**
                 * Copies this image into a new transparent black RGBA image. Pixels that fall outside the new image are cut.
                 * @param {number} width Width of the new image
                 * @param {number} height Height of the new image
                 * @param {number} offsetX Column of the new image that receives the left edge of this image
                 * @param {number} offsetY Row of the new image that receives the top edge of this image
                 * @returns {InstanceType<typeof RawImage>} New image with the same number of channels as this one
                 */
                #placeInto(width, height, offsetX, offsetY) {
                    const rgba = this.channels === 4 ? this : this.clone().rgba();
                    const data = new Uint8ClampedArray(width * height * 4);
                    const fromX = Math.max(0, -offsetX);
                    const count = Math.min(this.width, width - offsetX) - fromX;
                    for (let sourceY = Math.max(0, -offsetY); sourceY < this.height && sourceY + offsetY < height && count > 0; sourceY++) {
                        const start = (sourceY * this.width + fromX) * 4;
                        data.set(rgba.data.subarray(start, start + count * 4), ((sourceY + offsetY) * width + fromX + offsetX) * 4);
                    }
                    return new JimpRawImage(data, width, height, 4).convert(this.channels);
                }

                /**
                 * @param {number[]} bounds Left, top, right and bottom pixel of the area to keep, inclusive
                 * @returns {Promise<InstanceType<typeof RawImage>>} Cropped image
                 */
                async crop([xMin, yMin, xMax, yMax]) {
                    xMin = Math.max(xMin, 0);
                    yMin = Math.max(yMin, 0);
                    xMax = Math.min(xMax, this.width - 1);
                    yMax = Math.min(yMax, this.height - 1);
                    if (xMin === 0 && yMin === 0 && xMax === this.width - 1 && yMax === this.height - 1) {
                        return this;
                    }
                    return this.#placeInto(xMax - xMin + 1, yMax - yMin + 1, -xMin, -yMin);
                }

                /**
                 * @param {number} cropWidth Width of the result
                 * @param {number} cropHeight Height of the result
                 * @returns {Promise<InstanceType<typeof RawImage>>} Image with the middle of this one, padded where the target is larger
                 */
                async center_crop(cropWidth, cropHeight) {
                    if (this.width === cropWidth && this.height === cropHeight) {
                        return this;
                    }
                    // An odd difference leaves half a pixel, which goes to the right and the bottom.
                    return this.#placeInto(cropWidth, cropHeight, Math.trunc((cropWidth - this.width) / 2), Math.trunc((cropHeight - this.height) / 2));
                }

                /**
                 * @param {number[]} padding Pixels to add on the left, right, top and bottom
                 * @returns {Promise<InstanceType<typeof RawImage>>} Image with the added border
                 */
                async pad([left, right, top, bottom]) {
                    left = Math.max(left, 0);
                    right = Math.max(right, 0);
                    top = Math.max(top, 0);
                    bottom = Math.max(bottom, 0);
                    if (left === 0 && right === 0 && top === 0 && bottom === 0) {
                        return this;
                    }
                    return this.#placeInto(this.width + left + right, this.height + top + bottom, left, top);
                }

                /**
                 * @param {number} width New width
                 * @param {number} height New height
                 * @returns {Promise<InstanceType<typeof RawImage>>} Resized image with the same number of channels
                 */
                async resize(width, height) {
                    const rgba = this.channels === 4 ? this : this.clone().rgba();
                    const image = new Jimp({ data: Buffer.from(rgba.data), width: this.width, height: this.height });
                    image.resize({ w: width, h: height });
                    const { data, width: newWidth, height: newHeight } = image.bitmap;
                    return new JimpRawImage(new Uint8ClampedArray(data), newWidth, newHeight, 4).convert(this.channels);
                }
            }
            return { Jimp, JimpRawImage };
        })().catch((error) => {
            decoderPromise = null;
            throw error;
        });
    }
    return decoderPromise;
}

/**
 * Checks that a buffer starts with the signature of a supported image format.
 * jimp finds the format with file-type, and file-type before 21.3.1 loops forever
 * on a malformed ASF header (GHSA-5v7r-6r5c-r473), so other input must not reach jimp.
 * @param {Buffer} buffer Encoded image
 * @returns {boolean} True if the buffer has a supported image signature
 */
function hasImageSignature(buffer) {
    return IMAGE_SIGNATURES.some(parts => parts.every(({ offset, bytes }) => buffer.subarray(offset, offset + bytes.length).equals(bytes)));
}

/**
 * Decodes an encoded image for a transformers.js pipeline.
 * RawImage.fromBlob() is not used because sillytavern-transformers takes its browser code path
 * when `self` is defined, as it is under Bun, and that path needs createImageBitmap(), which Bun lacks.
 * @param {Buffer} buffer Encoded image
 * @returns {Promise<import('sillytavern-transformers').RawImage>} Decoded RGBA image
 * @throws {Error} If the buffer is not a supported image or cannot be decoded
 */
export async function decodeRawImage(buffer) {
    if (!hasImageSignature(buffer)) {
        throw new Error('Unsupported image format');
    }

    const { Jimp, JimpRawImage } = await loadDecoder();
    const image = await Jimp.fromBuffer(buffer);
    const { data, width, height } = image.bitmap;
    return new JimpRawImage(new Uint8ClampedArray(data), width, height, 4);
}
