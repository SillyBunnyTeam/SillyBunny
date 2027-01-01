import http from 'node:http';
import { expect } from '@playwright/test';

/**
 * An OpenAI-compatible model that holds each request until the test answers it, and keeps what it was asked.
 */
export class GatedModel {
    constructor() {
        this.requests = [];
        this.server = null;
    }

    async start() {
        this.server = http.createServer((request, response) => {
            if (request.method === 'GET' && request.url.endsWith('/models')) {
                response.writeHead(200, { 'Content-Type': 'application/json' });
                response.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model', object: 'model' }] }));
                return;
            }
            const chunks = [];
            request.on('data', chunk => chunks.push(chunk));
            request.on('end', () => {
                let body = {};
                try {
                    body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
                } catch {
                    // The request body was not JSON; the entry keeps an empty body.
                }
                this.requests.push({ body, text: JSON.stringify(body.messages ?? []), response, answered: false });
            });
            // A page that leaves does not end this connection: the server of the app holds it until the model answers.
        });
        await new Promise(resolve => this.server.listen(0, '127.0.0.1', resolve));
        this.port = this.server.address().port;
    }

    async stop() {
        this.server?.closeAllConnections?.();
        await new Promise(resolve => this.server?.close(resolve) ?? resolve());
    }

    /** Answers the request at `index` with `text` as the whole completion. */
    answer(index, text) {
        const entry = this.requests[index];
        entry.answered = true;
        entry.response.writeHead(200, { 'Content-Type': 'application/json' });
        entry.response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', index: 0, message: { role: 'assistant', content: text } }], created: 0, model: 'fake-model' }));
    }

    async waitForRequests(count) {
        await expect.poll(() => this.requests.length, { message: `the model has ${count} request(s)`, timeout: 60_000, intervals: [100] }).toBeGreaterThanOrEqual(count);
    }
}
