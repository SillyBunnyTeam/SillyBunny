import { setImmediate } from 'node:timers/promises';

export async function closeUserStorage(instance) {
    // node-persist creates the queue and starts its timers only after init() has made the folder.
    // A store without a queue therefore has no timer to stop and no write to drain.
    if (!instance?.q) {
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
