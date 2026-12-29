/**
 * SillyBunny: decides when the daily look for an update asks GitHub, and which administrators hear of an update. The state is the
 * server's, because every open page of every administrator asks, and the settings of an account would conflict between its tabs.
 */

import storage from 'node-persist';

const STORAGE_KEY = 'sillybunny-update-check';
/** The pause after a check that failed. The pages ask about once an hour. */
const RETRY_PAUSE_MS = 50 * 60 * 1000;

/** No check before this time, because the last one failed. */
let retryAt = 0;

/**
 * @typedef {{ commit: string, changes: number, version: string }} AvailableUpdate
 */

/**
 * @param {string} handle The administrator who asks
 * @param {(options: { isFetchDue: boolean }) => Promise<AvailableUpdate|null>} findUpdate Finds an update that can be installed now.
 *     Without `isFetchDue` it knows only what the last check of the day brought.
 * @returns {Promise<AvailableUpdate|null>} The update, once for each administrator
 */
export async function takeUpdateNews(handle, findUpdate) {
    const now = new Date();
    const last = { day: '', commit: '', told: [], ...await storage.getItem(STORAGE_KEY) };
    const isFetchDue = last.day !== now.toDateString() && now.getTime() >= retryAt;
    // Only a check can bring another update than the one that this administrator knows.
    if (!isFetchDue && last.told.includes(handle)) {
        return null;
    }

    let update;
    try {
        update = await findUpdate({ isFetchDue });
    } catch (error) {
        retryAt = now.getTime() + RETRY_PAUSE_MS;
        throw error;
    }
    const told = !update || update.commit === last.commit ? last.told : [];
    const isNews = update !== null && !told.includes(handle);
    await storage.setItem(STORAGE_KEY, {
        day: isFetchDue ? now.toDateString() : last.day,
        commit: update?.commit ?? last.commit,
        told: isNews ? [...told, handle] : told,
    });
    return isNews ? update : null;
}

export function resetUpdateCheckForTests() {
    retryAt = 0;
}
