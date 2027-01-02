/* global globalThis */

/** The channels that are open now, as every tab of the browser sees them. */
export const openChannels = new Set();

/** Gives jsdom a `BroadcastChannel`, which it does not have. A channel hears the others of its name, not itself. */
export function installBroadcastChannel() {
    globalThis.BroadcastChannel = class extends EventTarget {
        constructor(name) {
            super();
            this.name = name;
            openChannels.add(this);
        }

        postMessage() {
            for (const channel of openChannels) {
                if (channel !== this && channel.name === this.name) channel.dispatchEvent(new Event('message'));
            }
        }

        close() {
            openChannels.delete(this);
        }
    };
}
