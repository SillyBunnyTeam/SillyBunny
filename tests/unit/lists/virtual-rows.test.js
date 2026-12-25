import { describe, test, expect } from '@jest/globals';
import { createRowHeights, rowWindow } from '../../../public/scripts/sillybunny-editor/virtual-rows.js';

describe('virtual row heights', () => {
    test('uses estimates, then measured heights, for offsets and averages', () => {
        const heights = createRowHeights({ estimate: 10 });
        heights.setKeys(['a', 'b', 'c', 'd']);
        expect([heights.offsetAt(0), heights.offsetAt(2), heights.total(), heights.average()]).toEqual([0, 20, 40, 10]);
        const rows = { children: [
            { dataset: { sbListKey: 'a' }, offsetHeight: 7 },
            { dataset: { sbListKey: 'b' }, offsetHeight: 0 },
            { dataset: {}, offsetHeight: 90 },
            { offsetHeight: 90 },
            { dataset: { sbListKey: 'c' }, offsetHeight: 13 },
        ] };
        expect(heights.measure(rows)).toBe(true);
        expect(heights.measure(rows)).toBe(false);
        expect([heights.offsetAt(0), heights.offsetAt(1), heights.offsetAt(2), heights.offsetAt(3), heights.total(), heights.average()]).toEqual([0, 7, 17, 30, 40, 10]);
        expect(heights.measuredKeys()).toEqual(expect.anything());
        expect([...heights.measuredKeys()]).toEqual(['a', 'c']);
        heights.delete('c');
        expect(heights.heightAt(2)).toBe(10);
        heights.prune(key => key === 'a');
        expect(heights.hasMeasured()).toBe(false);
        expect(heights.heightAt(0)).toBe(10);
    });

    test('uses the old binary-search edge behavior and handles an empty list', () => {
        const heights = createRowHeights({ estimate: 10 });
        heights.setKeys(['a', 'b', 'c']);
        expect([0, 5, 10, 30, 31].map(value => heights.indexAtOffset(value))).toEqual([0, 0, 1, 2, 2]);
        heights.setKeys([]);
        expect(heights.indexAtOffset(10)).toBe(0);
        expect(heights.average()).toBe(10);
        expect(heights.total()).toBe(0);
        expect(heights.heightAt(0)).toBe(10);
    });

    test('calculates a window at the top, in the middle and at the bottom', () => {
        const heights = createRowHeights({ estimate: 10 });
        heights.setKeys(Array.from({ length: 8 }, (_, index) => String(index)));
        expect(rowWindow({ heights, count: 8, scrollOffset: 0, viewportHeight: 20, overscan: 1, maxWindow: 4 })).toMatchObject({ start: 0, end: 4, firstVisible: 0, lastVisible: 2, topPad: 0, bottomPad: 40 });
        expect(rowWindow({ heights, count: 8, scrollOffset: 20, viewportHeight: 20, overscan: 1, maxWindow: 4 })).toMatchObject({ start: 2, end: 6, firstVisible: 2, lastVisible: 4, topPad: 20, bottomPad: 20 });
        expect(rowWindow({ heights, count: 8, scrollOffset: 60, viewportHeight: 20, overscan: 1, maxWindow: 4 })).toMatchObject({ start: 5, end: 8, firstVisible: 6, lastVisible: 7, topPad: 50, bottomPad: 0 });
    });

    test('keeps visible rows mounted when the viewport is taller than the cap', () => {
        const heights = createRowHeights({ estimate: 10 });
        heights.setKeys(Array.from({ length: 30 }, (_, index) => String(index)));
        const window = rowWindow({ heights, count: 30, scrollOffset: 0, viewportHeight: 100, overscan: 1, maxWindow: 4 });
        expect(window.end - window.start).toBeGreaterThan(4);
        expect(window.start).toBe(0);
        expect(window.end).toBe(11);
    });

    test('mounts the whole list when it is shorter than the viewport', () => {
        const heights = createRowHeights({ estimate: 10 });
        heights.setKeys(['a', 'b', 'c']);
        expect(rowWindow({ heights, count: 3, scrollOffset: 0, viewportHeight: 100, overscan: 1, maxWindow: 4 })).toMatchObject({ start: 0, end: 3, topPad: 0, bottomPad: 0 });
    });
});
