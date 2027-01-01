import { jest } from '@jest/globals';

export function makeFakeDialog() {
    let resolveClosed;
    const closed = new Promise(resolve => { resolveClosed = resolve; });
    const page = document.createElement('section');
    const body = document.createElement('div');
    page.append(body);
    const pagesNode = document.createElement('div');
    pagesNode.append(page);
    document.body.append(pagesNode);
    const pushed = [];
    const dialog = {
        isOpen: true,
        surface: document.createElement('div'),
        body,
        page,
        closed,
        search: { report: jest.fn() },
        setSubtitle: jest.fn(),
        close: jest.fn(() => {
            dialog.isOpen = false;
            return Promise.resolve(true);
        }),
        finishClose: (result = { response: 'close' }) => {
            dialog.isOpen = false;
            resolveClosed(result);
        },
        push: jest.fn(({ title, content }) => {
            const pushedBody = document.createElement('div');
            content(pushedBody);
            pagesNode.append(pushedBody);
            let resolvePageClosed;
            const pageClosed = new Promise(resolve => { resolvePageClosed = resolve; });
            const handle = {
                title,
                body: pushedBody,
                closed: pageClosed,
                setTitle: jest.fn(next => { handle.title = next; }),
                forceClose: jest.fn(() => {
                    pushedBody.remove();
                    resolvePageClosed();
                }),
                closePage: () => {
                    pushedBody.remove();
                    resolvePageClosed();
                },
            };
            pushed.push(handle);
            return handle;
        }),
        pushed,
        pagesNode,
    };
    return dialog;
}
