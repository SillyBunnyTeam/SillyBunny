/**
 * Frame timing of a dialog page slide, measured in real time on the page.
 *
 * `installSlideProbe(page)` adds `window.__slideFrames(trigger)`. It runs `trigger`, then records the time of every
 * animation frame until no animation in the dialog host runs any more. It also records the long animation frames the
 * browser reports (with the scripts that filled them), and puts `slide-start` and `slide-end` marks on the user
 * timing track, so a trace of the same run can be cut at the slide.
 */

export async function installSlideProbe(page) {
    await page.evaluate(() => {
        // The slide is over when no page is covered or leaving. Reading the classes forces no style or layout, which
        // `document.getAnimations()` would, on every frame of the run it measures. The pins and the height motion end
        // together with the slide, so they need no check of their own.
        const slideRunning = host => host.querySelector('.is-underlay, .is-leaving') !== null;
        window.__slideFrames = trigger => new Promise((resolve) => {
            const host = document.querySelector('dialog.sb-dialog-host:not([closing])');
            const longFrames = [];
            let observer = null;
            try {
                observer = new PerformanceObserver(list => longFrames.push(...list.getEntries()));
                observer.observe({ type: 'long-animation-frame', buffered: false });
            } catch {
                observer = null;
            }
            const stamps = [];
            const startedAt = performance.now();
            performance.mark('slide-start');
            trigger();
            let idleFrames = 0;
            let sawAnimation = false;
            const tick = (now) => {
                stamps.push(now);
                const running = slideRunning(host);
                sawAnimation ||= running;
                idleFrames = running ? 0 : idleFrames + 1;
                if ((sawAnimation && idleFrames >= 2) || now - startedAt > 4000) {
                    performance.mark('slide-end');
                    const records = observer ? observer.takeRecords() : [];
                    observer?.disconnect();
                    longFrames.push(...records);
                    resolve({
                        startedAt,
                        stamps,
                        longFrames: longFrames.map(entry => ({
                            start: entry.startTime,
                            duration: entry.duration,
                            blocking: entry.blockingDuration,
                            styleAndLayoutStart: entry.styleAndLayoutStart,
                            renderStart: entry.renderStart,
                            scripts: entry.scripts.map(script => ({
                                duration: script.duration,
                                type: script.invokerType,
                                invoker: script.invoker,
                                source: script.sourceURL?.split('/').slice(-2).join('/'),
                                fn: script.sourceFunctionName,
                                position: script.sourceCharPosition,
                                forcedStyleAndLayout: script.forcedStyleAndLayoutDuration,
                            })),
                        })),
                    });
                    return;
                }
                requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
        });
    });
}
