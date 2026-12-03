import { ResizeStrategy } from '@jimp/plugin-resize';

/** @typedef {InstanceType<typeof import('./jimp.js').Jimp>} JimpImage */

// Cap intermediate resizes, and targets that enlarge the source, at ~128 MiB RGBA so extreme aspect ratios
// or hostile crop requests cannot force multi-gigabyte allocations before the final crop.
export const MAX_SAFE_COVER_DIMENSION = 8192;
export const MAX_SAFE_COVER_PIXELS = 33_554_432;

function exceedsSafeCoverBounds(width, height) {
    return (
        width > MAX_SAFE_COVER_DIMENSION
        || height > MAX_SAFE_COVER_DIMENSION
        || width * height > MAX_SAFE_COVER_PIXELS
    );
}

function assertValidTargetDimensions(w, h, sourceWidth, sourceHeight) {
    if (typeof w !== 'number' || typeof h !== 'number' || !Number.isFinite(w) || !Number.isFinite(h)) {
        throw new RangeError('safeCover target dimensions must be finite numbers');
    }

    const targetWidth = Math.round(w);
    const targetHeight = Math.round(h);
    if (targetWidth < 1 || targetHeight < 1) {
        throw new RangeError(`safeCover target dimensions (${targetWidth}x${targetHeight}) must be positive`);
    }

    // A target inside the decoded source allocates no more than the source already holds, so only an
    // enlarging target needs the cap.
    const enlargesSource = targetWidth > sourceWidth || targetHeight > sourceHeight;
    if (enlargesSource && exceedsSafeCoverBounds(targetWidth, targetHeight)) {
        throw new RangeError(
            `safeCover target dimensions (${targetWidth}x${targetHeight}) exceed limit (${MAX_SAFE_COVER_DIMENSION}px max side, ${MAX_SAFE_COVER_PIXELS} max pixels)`,
        );
    }

    return { targetWidth, targetHeight };
}

function assertJimpLikeImage(image) {
    if (
        !image?.bitmap
        || typeof image.bitmap.width !== 'number'
        || typeof image.bitmap.height !== 'number'
        || !Number.isFinite(image.bitmap.width)
        || !Number.isFinite(image.bitmap.height)
        || image.bitmap.width <= 0
        || image.bitmap.height <= 0
    ) {
        throw new TypeError('Expected a Jimp-like image instance');
    }
}

function clampCropRegion(image, { x = 0, y = 0, w = image.bitmap.width, h = image.bitmap.height } = {}) {
    const sourceWidth = Math.max(1, Math.round(image.bitmap.width));
    const sourceHeight = Math.max(1, Math.round(image.bitmap.height));

    let cropX = Number.isFinite(x) ? Math.round(x) : 0;
    let cropY = Number.isFinite(y) ? Math.round(y) : 0;
    let cropWidth = Number.isFinite(w) ? Math.round(w) : sourceWidth;
    let cropHeight = Number.isFinite(h) ? Math.round(h) : sourceHeight;

    cropWidth = Math.max(1, cropWidth);
    cropHeight = Math.max(1, cropHeight);
    cropX = Math.max(0, Math.min(cropX, sourceWidth - 1));
    cropY = Math.max(0, Math.min(cropY, sourceHeight - 1));
    cropWidth = Math.max(1, Math.min(cropWidth, sourceWidth - cropX));
    cropHeight = Math.max(1, Math.min(cropHeight, sourceHeight - cropY));

    return { x: cropX, y: cropY, w: cropWidth, h: cropHeight };
}

function ensureBitmapBuffer(image) {
    if (!Buffer.isBuffer(image.bitmap.data)) {
        image.bitmap.data = Buffer.from(image.bitmap.data);
    }

    return image.bitmap.data;
}

/**
 * Bun currently throws inside Buffer.writeUInt32BE(), which breaks Jimp's crop/cover plugins.
 * Copy rows directly so image processing stays stable on Bun.
 * @param {JimpImage} image
 * @param {{x?: number, y?: number, w?: number, h?: number}} options
 * @returns {JimpImage}
 */
export function safeCrop(image, options = {}) {
    assertJimpLikeImage(image);

    const { x, y, w, h } = clampCropRegion(image, options);
    const sourceData = ensureBitmapBuffer(image);
    const sourceWidth = image.bitmap.width;
    const rowBytes = w * 4;
    const bitmap = Buffer.allocUnsafe(rowBytes * h);

    for (let row = 0; row < h; row++) {
        const sourceStart = (((y + row) * sourceWidth) + x) * 4;
        sourceData.copy(bitmap, row * rowBytes, sourceStart, sourceStart + rowBytes);
    }

    image.bitmap.data = bitmap;
    image.bitmap.width = w;
    image.bitmap.height = h;
    return image;
}

/**
 * Resizes to fill the target box, then crops the overflow.
 * Mirrors Jimp's cover behavior without relying on the broken crop plugin.
 * A source smaller than the box is enlarged unless `withoutEnlargement` is set. Avatar
 * crops rely on the enlargement to reach their fixed output size; thumbnails opt out.
 * @param {JimpImage} image
 * @param {{w: number, h: number, mode?: ResizeStrategy, withoutEnlargement?: boolean}} options
 * @returns {JimpImage}
 */
export function safeCover(image, { w, h, mode = ResizeStrategy.BILINEAR, withoutEnlargement = false }) {
    assertJimpLikeImage(image);

    const sourceWidth = Math.max(1, image.bitmap.width);
    const sourceHeight = Math.max(1, image.bitmap.height);
    const { targetWidth, targetHeight } = assertValidTargetDimensions(w, h, sourceWidth, sourceHeight);
    if (targetWidth === image.bitmap.width && targetHeight === image.bitmap.height) {
        return image;
    }

    const rawScale = targetWidth / targetHeight > sourceWidth / sourceHeight
        ? targetWidth / sourceWidth
        : targetHeight / sourceHeight;
    // With withoutEnlargement the scale stops at 1, so the crop box shrinks instead of the source growing.
    const scale = withoutEnlargement ? Math.min(1, rawScale) : rawScale;

    let cropWidth = targetWidth;
    let cropHeight = targetHeight;

    if (withoutEnlargement && rawScale > 1) {
        const downscaleFactor = 1 / rawScale;
        cropWidth = Math.max(1, Math.min(sourceWidth, Math.round(targetWidth * downscaleFactor)));
        cropHeight = Math.max(1, Math.min(sourceHeight, Math.round(targetHeight * downscaleFactor)));
    } else {
        let resizedWidth = Math.max(targetWidth, Math.round(sourceWidth * scale));
        let resizedHeight = Math.max(targetHeight, Math.round(sourceHeight * scale));

        if (exceedsSafeCoverBounds(resizedWidth, resizedHeight)) {
            // Center pre-crop the source to the span that projects onto the target box so extreme aspect
            // ratios never materialize an oversized intermediate bitmap before cropping.
            const preCropWidth = Math.min(sourceWidth, Math.max(1, Math.ceil(targetWidth / scale)));
            const preCropHeight = Math.min(sourceHeight, Math.max(1, Math.ceil(targetHeight / scale)));
            if (preCropWidth < sourceWidth || preCropHeight < sourceHeight) {
                safeCrop(image, {
                    x: Math.floor((sourceWidth - preCropWidth) / 2),
                    y: Math.floor((sourceHeight - preCropHeight) / 2),
                    w: preCropWidth,
                    h: preCropHeight,
                });
            }

            resizedWidth = Math.max(targetWidth, Math.round(image.bitmap.width * scale));
            resizedHeight = Math.max(targetHeight, Math.round(image.bitmap.height * scale));
            if (exceedsSafeCoverBounds(resizedWidth, resizedHeight)) {
                resizedWidth = targetWidth;
                resizedHeight = targetHeight;
            }
        }

        if (resizedWidth !== image.bitmap.width || resizedHeight !== image.bitmap.height) {
            image.resize({
                w: resizedWidth,
                h: resizedHeight,
                mode,
            });
        }
    }

    if (image.bitmap.width === cropWidth && image.bitmap.height === cropHeight) {
        return image;
    }

    return safeCrop(image, {
        x: Math.round((image.bitmap.width - cropWidth) / 2),
        y: Math.round((image.bitmap.height - cropHeight) / 2),
        w: cropWidth,
        h: cropHeight,
    });
}
