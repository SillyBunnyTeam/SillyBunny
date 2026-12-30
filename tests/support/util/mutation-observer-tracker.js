/* global globalThis */
export function installMutationObserverTracker(OriginalMutationObserver) {
    const records = [];
    globalThis.MutationObserver = class TrackingMutationObserver extends OriginalMutationObserver {
        constructor(callback) {
            super(callback);
            this._record = { targets: [], disconnected: false };
            records.push(this._record);
        }

        observe(target, options) {
            this._record.targets.push(target);
            this._record.disconnected = false;
            return super.observe(target, options);
        }

        disconnect() {
            this._record.disconnected = true;
            return super.disconnect();
        }
    };
    return records;
}
