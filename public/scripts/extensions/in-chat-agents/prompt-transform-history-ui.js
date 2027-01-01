import { DiffMatchPatch } from '../../../lib.js';
import { Popup, POPUP_TYPE } from '../../popup.js';
import { escapeHtml } from '../../utils.js';
import { chat } from '../../../script.js';
import { t } from '../../i18n.js';
import { reportFailure } from '../../sillybunny-request-errors.js';
import {
    getPreGenerationInterceptHistoryForMessage,
    getPromptTransformHistoryForMessage,
    redoPromptTransform,
    undoPromptTransform,
} from './agent-runner.js';

function buildPromptTransformDiffMarkup(beforeText, afterText) {
    const dmp = new DiffMatchPatch();
    const diffs = dmp.diff_main(String(beforeText ?? ''), String(afterText ?? ''));
    dmp.diff_cleanupSemantic(diffs);

    return diffs.map(([operation, text]) => {
        const escapedText = escapeHtml(text);
        if (operation === 1) {
            return `<span class="ica-transform-diff-part--ins">${escapedText}</span>`;
        }
        if (operation === -1) {
            return `<span class="ica-transform-diff-part--del">${escapedText}</span>`;
        }
        return `<span>${escapedText}</span>`;
    }).join('');
}

function getPreGenerationInterceptModeLabel(entry) {
    const mode = String(entry?.applyMode ?? 'replace');
    const timing = entry?.timing === 'post-main-generation' ? 'post-main' : 'pre-gen';
    if (mode === 'wrap') {
        return `${timing} wrap`;
    }
    if (mode === 'patch') {
        return `${timing} patch`;
    }
    return `${timing} replace`;
}

function parseChatInterceptSummaryMessages(value) {
    let parsed;
    try {
        parsed = JSON.parse(String(value ?? ''));
    } catch {
        return { ok: false, reason: 'parse-error' };
    }

    if (!Array.isArray(parsed)) {
        return { ok: false, reason: 'shape-error' };
    }

    const messages = [];
    for (const [index, message] of parsed.entries()) {
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
            return { ok: false, reason: 'shape-error' };
        }

        if (typeof message.role !== 'string' || typeof message.content !== 'string') {
            return { ok: false, reason: 'shape-error' };
        }

        messages.push({
            index,
            role: message.role,
            content: message.content,
        });
    }

    return { ok: true, messages };
}

export function summarizeChatInterceptChange(beforeText, afterText) {
    const beforeResult = parseChatInterceptSummaryMessages(beforeText);
    const afterResult = parseChatInterceptSummaryMessages(afterText);

    if (!beforeResult.ok) {
        return { ok: false, reason: beforeResult.reason };
    }

    if (!afterResult.ok) {
        return { ok: false, reason: afterResult.reason };
    }

    const beforeMessages = beforeResult.messages;
    const afterMessages = afterResult.messages;
    const matchedBefore = new Set();
    const matchedAfter = new Set();

    for (const beforeMessage of beforeMessages) {
        const afterMessage = afterMessages.find(candidate =>
            !matchedAfter.has(candidate.index) &&
            candidate.role === beforeMessage.role &&
            candidate.content === beforeMessage.content,
        );

        if (!afterMessage) {
            continue;
        }

        matchedBefore.add(beforeMessage.index);
        matchedAfter.add(afterMessage.index);
    }

    const changes = [];
    for (const beforeMessage of beforeMessages) {
        if (matchedBefore.has(beforeMessage.index)) {
            continue;
        }

        const afterMessage = afterMessages[beforeMessage.index];
        if (!afterMessage || matchedAfter.has(afterMessage.index)) {
            continue;
        }

        matchedBefore.add(beforeMessage.index);
        matchedAfter.add(afterMessage.index);
        changes.push({
            changeKind: 'modified',
            role: afterMessage.role || beforeMessage.role,
            beforeIndex: beforeMessage.index,
            afterIndex: afterMessage.index,
            beforeContent: beforeMessage.content,
            afterContent: afterMessage.content,
        });
    }

    for (const beforeMessage of beforeMessages) {
        if (matchedBefore.has(beforeMessage.index)) {
            continue;
        }

        changes.push({
            changeKind: 'removed',
            role: beforeMessage.role,
            beforeIndex: beforeMessage.index,
            afterIndex: null,
            beforeContent: beforeMessage.content,
            afterContent: '',
        });
    }

    for (const afterMessage of afterMessages) {
        if (matchedAfter.has(afterMessage.index)) {
            continue;
        }

        changes.push({
            changeKind: 'added',
            role: afterMessage.role,
            beforeIndex: null,
            afterIndex: afterMessage.index,
            beforeContent: '',
            afterContent: afterMessage.content,
        });
    }

    const changeKindOrder = {
        removed: 0,
        modified: 1,
        added: 2,
    };
    changes.sort((left, right) => {
        const leftIndex = left.afterIndex ?? left.beforeIndex ?? 0;
        const rightIndex = right.afterIndex ?? right.beforeIndex ?? 0;
        if (leftIndex !== rightIndex) {
            return leftIndex - rightIndex;
        }

        return changeKindOrder[left.changeKind] - changeKindOrder[right.changeKind];
    });

    return { ok: true, changes };
}

function buildPreGenerationChatChangeMarkup(change) {
    let diffMarkup = '';
    if (change.changeKind === 'added') {
        diffMarkup = `<span class="ica-transform-diff-part--ins">${escapeHtml(change.afterContent)}</span>`;
    } else if (change.changeKind === 'removed') {
        diffMarkup = `<span class="ica-transform-diff-part--del">${escapeHtml(change.beforeContent)}</span>`;
    } else {
        diffMarkup = buildPromptTransformDiffMarkup(change.beforeContent, change.afterContent);
    }

    return `
        <div class="ica-preintercept-message-change">
            <div class="ica-preintercept-message-header">
                <span class="ica-preintercept-role">${escapeHtml(change.role || 'message')}</span>
                <span class="ica-preintercept-change-kind">${escapeHtml(change.changeKind)}</span>
            </div>
            <div class="ica-transform-diff">${diffMarkup}</div>
        </div>
    `;
}

function buildPreGenerationInterceptSummaryMarkup(entry) {
    const beforeText = entry.beforeText ?? '';
    const outputText = String(entry.outputText ?? '').trim();
    const afterText = entry.contextFormat === 'chat' && entry.status === 'error' && outputText
        ? outputText
        : entry.afterText ?? '';

    if (entry.contextFormat !== 'chat') {
        return `
            <div class="ica-transform-output-title">Prompt Diff</div>
            <div class="ica-transform-diff">${buildPromptTransformDiffMarkup(beforeText, afterText)}</div>
        `;
    }

    try {
        const summary = summarizeChatInterceptChange(beforeText, afterText);
        if (!summary.ok) {
            return `
                <div class="ica-preintercept-fallback-notice">Could not summarize chat messages; showing raw diff.</div>
                <div class="ica-transform-output-title">Context Diff</div>
                <div class="ica-transform-diff">${buildPromptTransformDiffMarkup(beforeText, afterText)}</div>
            `;
        }

        const changesMarkup = summary.changes.length > 0
            ? summary.changes.map(buildPreGenerationChatChangeMarkup).join('')
            : '<div class="ica-preintercept-empty">No effective change.</div>';

        return `
            <div class="ica-transform-output-title">Chat Changes</div>
            ${changesMarkup}
        `;
    } catch (error) {
        console.warn('[InChatAgents] Failed to summarize pre-generation intercept history entry:', error);
        return `
            <div class="ica-preintercept-fallback-notice">Could not summarize chat messages; showing raw diff.</div>
            <div class="ica-transform-output-title">Context Diff</div>
            <div class="ica-transform-diff">${buildPromptTransformDiffMarkup(beforeText, afterText)}</div>
        `;
    }
}

function buildPreGenerationInterceptEntryMarkup(entry, i) {
    const timestamp = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : '';
    const status = String(entry.status ?? 'changed');
    const statusText = status === 'error'
        ? `Error: ${entry.error || 'unknown error'}`
        : `${entry.changed ? 'Changed' : 'No visible change'} the ${entry.contextFormat === 'chat' ? 'chat message array' : 'text prompt'}`;
    const modeLabel = getPreGenerationInterceptModeLabel(entry);
    const output = String(entry.outputText ?? '').trim();

    return `
        <div class="ica-transform-history-entry ica-preintercept-history-entry" data-index="${i}">
            <h5>${escapeHtml(entry.agentName || 'Agent')} <small>(${escapeHtml(modeLabel)})</small></h5>
            <small>${escapeHtml(timestamp)}${timestamp ? ' · ' : ''}${escapeHtml(statusText)}</small>
            ${buildPreGenerationInterceptSummaryMarkup(entry)}
            <details class="ica-preintercept-raw">
                <summary>Raw agent output</summary>
                <pre class="ica-transform-diff">${escapeHtml(output)}</pre>
            </details>
        </div>
    `;
}

export async function openPromptTransformHistoryPopup(messageIndex) {
    const numericMessageIndex = Number(messageIndex);
    if (!Number.isInteger(numericMessageIndex) || !chat[numericMessageIndex]) {
        return;
    }

    const message = chat[numericMessageIndex];
    const preGenerationHistory = getPreGenerationInterceptHistoryForMessage(message);
    const history = getPromptTransformHistoryForMessage(message);
    if ((!Array.isArray(preGenerationHistory) || preGenerationHistory.length === 0) && (!Array.isArray(history) || history.length === 0)) {
        toastr.info('No agent document history available');
        return;
    }

    const preGenerationEntries = preGenerationHistory.map(buildPreGenerationInterceptEntryMarkup).join('');
    const postGenerationEntries = history.map((entry, i) => {
        const timestamp = entry.timestamp ? new Date(entry.timestamp).toLocaleString() : '';
        return `
            <div class="ica-transform-history-entry" data-index="${i}">
                <h5>${escapeHtml(entry.agentName || 'Agent')} <small>(${escapeHtml(entry.mode || 'replace')})</small></h5>
                <small>${escapeHtml(`Order ${entry.order ?? 'n/a'} | Model: ${entry.modelLabel || entry.profileLabel || 'Current model'}`)}</small>
                <small>${escapeHtml(timestamp)}</small>
                <div class="ica-transform-diff">${buildPromptTransformDiffMarkup(entry.beforeText ?? '', entry.afterText ?? '')}</div>
                <div class="ica-transform-actions">
                    <button class="ica-undo-btn menu_button" data-mesid="${numericMessageIndex}">Undo</button>
                    <button class="ica-redo-btn menu_button" data-mesid="${numericMessageIndex}">Redo</button>
                </div>
            </div>
        `;
    }).join('');

    const html = $(`<div class="ica-transform-history">
        ${preGenerationEntries ? `<section class="ica-transform-history-section"><h4>Generation Intercepts</h4>${preGenerationEntries}</section>` : ''}
        ${postGenerationEntries ? `<section class="ica-transform-history-section"><h4>Post-Generation Changes</h4>${postGenerationEntries}</section>` : ''}
    </div>`);

    let historyActionPending = false;
    const actionButtons = html.find('.ica-undo-btn, .ica-redo-btn');

    const runHistoryAction = async (button, action, successText, failureText, failureTitle) => {
        if (historyActionPending) {
            return;
        }
        historyActionPending = true;
        actionButtons.prop('disabled', true);
        try {
            const idx = Number($(button).data('mesid'));
            if (await action(idx)) {
                toastr.success(successText);
            } else {
                toastr.warning(failureText);
            }
        } catch (error) {
            reportFailure(failureTitle, error);
        } finally {
            historyActionPending = false;
            actionButtons.prop('disabled', false);
        }
    };

    html.find('.ica-undo-btn').on('click', function () {
        return runHistoryAction(this, undoPromptTransform, 'Transform undone', 'Could not undo transform', t`The agent’s changes could not be undone`);
    });

    html.find('.ica-redo-btn').on('click', function () {
        return runHistoryAction(this, redoPromptTransform, 'Transform redone', 'Could not redo transform', t`The agent’s changes could not be redone`);
    });

    await new Popup(html, POPUP_TYPE.TEXT, '', {
        tier: 'window',
        title: t`View Agent Changes`,
        wide: true,
        large: true,
        allowVerticalScrolling: true,
        leftAlign: true,
    }).show();
}
