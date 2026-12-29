/**
 * Row heights of a virtual list. A list that mounts only a window of its rows still needs the offset of every row, so
 * it keeps the measured height of each row it has shown and estimates the others.
 *
 * - createRowHeights: the offset table of one list, built from measured and estimated heights.
 * - rowWindow: the rows to mount for a scroll position, with the padding that stands in for the rows left out.
 *
 * The caller decides when a list is virtual and how it mounts rows. Every row carries `data-sb-list-key`.
 */

/**
 * @param {{ estimate: number }} options The height of a row that has not been measured.
 */
export function createRowHeights({ estimate }) {
    const measured = new Map();
    let keys = [];
    let offsets = new Float64Array(1);
    let dirty = true;

    function rebuild() {
        if (offsets.length !== keys.length + 1) offsets = new Float64Array(keys.length + 1);
        let sum = 0;
        offsets[0] = 0;
        for (let index = 0; index < keys.length; index++) {
            const height = measured.get(keys[index]);
            sum += height > 0 ? height : estimate;
            offsets[index + 1] = sum;
        }
        dirty = false;
    }

    function ensureOffsets() {
        if (dirty) rebuild();
    }

    function offsetAt(index) {
        ensureOffsets();
        return offsets[Math.max(0, Math.min(keys.length, index))];
    }

    function heightAt(index) {
        ensureOffsets();
        if (index < 0 || index >= keys.length) return estimate;
        return offsets[index + 1] - offsets[index];
    }

    function total() {
        ensureOffsets();
        return offsets[keys.length];
    }

    function average() {
        ensureOffsets();
        return keys.length > 0 ? offsets[keys.length] / keys.length : estimate;
    }

    function indexAtOffset(offset) {
        ensureOffsets();
        const length = keys.length;
        if (length <= 0 || offset <= 0) return 0;
        if (offset >= offsets[length]) return length - 1;
        let low = 0;
        let high = length - 1;
        while (low <= high) {
            const middle = (low + high) >> 1;
            if (offsets[middle + 1] <= offset) low = middle + 1;
            else if (offsets[middle] > offset) high = middle - 1;
            else return middle;
        }
        return Math.max(0, Math.min(length - 1, low));
    }

    function measure(container) {
        let changed = false;
        for (const child of container.children) {
            const key = child.dataset?.sbListKey;
            const height = child.offsetHeight;
            if (key && Number.isFinite(height) && height > 0 && measured.get(key) !== height) {
                measured.set(key, height);
                changed = true;
            }
        }
        if (changed) dirty = true;
        return changed;
    }

    return {
        get count() {
            return keys.length;
        },
        keyAt(index) {
            return keys[index];
        },
        setKeys(nextKeys) {
            keys = [...nextKeys];
            dirty = true;
        },
        offsetAt,
        heightAt,
        total,
        average,
        indexAtOffset,
        measure,
        clear() {
            if (measured.size > 0) dirty = true;
            measured.clear();
        },
        hasMeasured() {
            return measured.size > 0;
        },
        prune(predicate) {
            for (const key of measured.keys()) {
                if (predicate(key)) {
                    measured.delete(key);
                    dirty = true;
                }
            }
        },
    };
}

/**
 * @param {object} options
 * @param {ReturnType<typeof createRowHeights>} options.heights
 * @param {number} options.count The number of rows of the list.
 * @param {number} options.scrollOffset The scroll position, measured from the top of the first row.
 * @param {number} options.viewportHeight
 * @param {number} options.overscan The rows to mount beyond each edge of the viewport.
 * @param {number} options.maxWindow The most rows to mount, unless more are on screen.
 */
export function rowWindow({ heights, count = heights.count, scrollOffset, viewportHeight, overscan, maxWindow }) {
    const totalHeight = heights.total();
    const firstVisible = heights.indexAtOffset(scrollOffset);
    const lastVisible = heights.indexAtOffset(scrollOffset + viewportHeight);
    let start = Math.max(0, firstVisible - overscan);
    let end = Math.min(count, lastVisible + 1 + overscan);
    if (end >= count) {
        const bottomViewStart = heights.indexAtOffset(Math.max(0, totalHeight - viewportHeight));
        start = Math.max(0, Math.min(start, bottomViewStart - overscan));
    }
    if (end - start > maxWindow) {
        // The cap trims the overscan. Rows on screen stay mounted, so a viewport taller than the cap shows no blank spacer.
        const windowSize = Math.max(maxWindow, lastVisible - firstVisible + 1);
        start = Math.max(0, Math.min(firstVisible, count - windowSize));
        end = Math.min(count, start + windowSize);
    }
    return {
        start,
        end,
        firstVisible,
        lastVisible,
        topPad: heights.offsetAt(start),
        bottomPad: Math.max(0, totalHeight - heights.offsetAt(end)),
    };
}
