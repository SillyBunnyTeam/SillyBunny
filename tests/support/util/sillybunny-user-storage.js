import { setImmediate } from 'node:timers/promises';

export async function closeUserStorage(instance) {
    if (!instance) {
        return;
    }
    instance.stopExpiredKeysInterval();
    instance.stopWriteQueueInterval();
    // processWriteQueue returns immediately if another batch is still writing.
    while (instance.processingWriteQueue) {
        await setImmediate();
    }
    await instance.processWriteQueue();
}
