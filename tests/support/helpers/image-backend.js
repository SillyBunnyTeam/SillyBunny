import { crc32, deflateSync } from 'node:zlib';

const WIDTH = 120;
const HEIGHT = 80;

/** A picture with a run of colour: Quick Image Gen refuses a blank one. */
const PNG = (() => {
    const number = (value) => {
        const bytes = Buffer.alloc(4);
        bytes.writeUInt32BE(value);
        return bytes;
    };
    const chunk = (name, data) => {
        const body = Buffer.concat([Buffer.from(name), data]);
        return Buffer.concat([number(data.length), body, number(crc32(body))]);
    };
    const row = y => Buffer.from([0, ...Array.from({ length: WIDTH }, (_, x) => [20 + x, 110 + y, 200]).flat()]);
    return Buffer.concat([
        Buffer.from('89504e470d0a1a0a', 'hex'),
        chunk('IHDR', Buffer.concat([number(WIDTH), number(HEIGHT), Buffer.from([8, 2, 0, 0, 0])])),
        chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: HEIGHT }, (_, y) => row(y))))),
        chunk('IEND', Buffer.alloc(0)),
    ]);
})();
const ADDRESS = 'http://127.0.0.1:18487';
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': '*', 'access-control-allow-headers': '*' };

/**
 * A stand-in for an image server, ComfyUI and AUTOMATIC1111, that answers the requests of the page. An image is ready when the spec says so.
 * @param {import('@playwright/test').Page} page
 */
export async function serveImages(page) {
    /** @type {{ id: string, result: 'image' | 'error' | null, finish: (result: 'image' | 'error') => void, done: Promise<'image' | 'error'> }[]} */
    const jobs = [];
    const startJob = () => {
        let settle = () => {};
        const done = new Promise((resolve) => { settle = resolve; });
        const job = { id: `job-${jobs.length + 1}`, result: null, done, finish(result) { job.result = result; settle(result); } };
        jobs.push(job);
        return job;
    };
    await page.route(`${ADDRESS}/**`, async (route) => {
        const request = route.request();
        const { pathname } = new URL(request.url());
        const answer = (json, status = 200) => route.fulfill({ status, json, headers: CORS }).catch(() => {});
        if (request.method() !== 'POST' && pathname === '/view') {
            return route.fulfill({ body: PNG, contentType: 'image/png', headers: CORS });
        }
        if (request.method() === 'POST' && pathname === '/prompt') return answer({ prompt_id: startJob().id, number: 1, node_errors: {} });
        if (pathname.startsWith('/history/')) {
            const job = jobs.find(({ id }) => id === pathname.split('/').pop());
            if (!job?.result) return answer({});
            return answer({ [job.id]: job.result === 'image'
                ? { status: { status_str: 'success', completed: true }, outputs: { 9: { images: [{ filename: 'sample.png', type: 'output', subfolder: '' }] } } }
                : { status: { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'Fixture error' }]] }, outputs: {} } });
        }
        if (pathname === '/sdapi/v1/progress') return answer({ progress: 0.42 });
        if (request.method() === 'POST' && pathname === '/sdapi/v1/txt2img') {
            return await startJob().done === 'image' ? answer({ images: [PNG.toString('base64')], info: '{}' }) : answer({ detail: 'Fixture error' }, 500);
        }
        return answer({});
    });
    return {
        jobs,
        /** The settings of Quick Image Gen for this server. @param {'comfyui'|'a1111'} [localType] */
        settings: (localType = 'comfyui') => ({ setupWizardSeen: true, provider: 'local', localType, localUrl: ADDRESS, localModel: 'fixture.safetensors', confirmBeforeGenerate: false, reviewBeforeGenerate: false, autoInsert: false }),
    };
}
