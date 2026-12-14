import { DOMPurify } from '../../../lib.js';
import { Popup, POPUP_TYPE, POPUP_RESULT } from '../../popup.js';
import { escapeHtml, escapeRegex } from '../../utils.js';
import { generateQuietPrompt, normalizeContentText, substituteParams } from '../../../script.js';
import { t } from '../../i18n.js';
import {
    DEFAULT_AGENT_MAX_TOKENS,
    MAX_AGENT_MAX_TOKENS,
    getCompanionConfig,
    getGlobalSettings,
    resolveConnectionProfileForRequest,
} from './agent-store.js';
import {
    AGENT_REGEX_PLACEMENT,
    AGENT_REGEX_SUBSTITUTE,
    applyRegexScriptList,
    normalizeRegexScript,
} from './regex-scripts.js';
import { buildFallbackPromptText, extractProfileResponseText } from './llm-utils.js';
import { appendHelperPrefillMessages } from '../helper-prefill.js';
import { getConnectionManagerRequestService } from './profile-utils.js';

let dialogAdaptersPromise;

function loadDialogAdapters() {
    if (dialogAdaptersPromise) return dialogAdaptersPromise;
    dialogAdaptersPromise = import('./ui/dialog-adapters.js').catch(error => {
        dialogAdaptersPromise = null;
        throw error;
    });
    return dialogAdaptersPromise;
}

function normalizeMultilineInput(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').trim();
}

function toTitleCase(value) {
    return String(value ?? '')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\b\w/g, char => char.toUpperCase());
}

function slugifyIdentifier(value, fallback = 'tracker_data') {
    const slug = String(value ?? '')
        .trim()
        .toLowerCase()
        .replace(/^agent_/i, '')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '');

    return slug || fallback;
}

function escapeRegexPattern(value) {
    return escapeRegex(String(value ?? ''));
}

export function parseTrackerFormat(formatText) {
    const normalized = normalizeMultilineInput(formatText);
    if (!normalized) {
        return null;
    }

    const lines = normalized
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean);

    const openLine = lines.find(line => /^\[[^\]]+\]$/.test(line) && !/^\[\/[^\]]+\]$/.test(line));
    if (!openLine) {
        return null;
    }

    const closeLine = [...lines].reverse().find(line => /^\[\/[^\]]+\]$/.test(line)) ?? '';
    const openInner = openLine.slice(1, -1).trim();
    const openParts = openInner.split('|').map(part => part.trim());
    const tagToken = openParts[0] ?? '';
    const closeTag = closeLine
        ? closeLine.slice(2, -1).trim()
        : (tagToken.includes(':') ? tagToken.split(':')[0].trim() : tagToken);
    const baseTag = (closeTag || tagToken.split(':')[0] || tagToken || 'TRACKER').trim();

    return {
        normalized,
        lines,
        openLine,
        closeLine,
        tagToken,
        closeTag,
        baseTag,
        headerFields: openParts.slice(1).filter(Boolean),
        bodyLines: lines.filter(line => line !== openLine && (!closeLine || line !== closeLine)),
    };
}

function buildTrackerPromptScaffold(agentName, description, definition, rulesText) {
    const title = agentName?.trim() || `${toTitleCase(definition.baseTag)} Tracker`;
    const descriptionText = description?.trim()
        || `Track ${toTitleCase(definition.baseTag).toLowerCase()} changes when they become relevant.`;
    const customRules = normalizeMultilineInput(rulesText)
        .split('\n')
        .map(line => line.trim())
        .filter(Boolean)
        .map(line => line.startsWith('-') ? line : `- ${line}`);

    const ruleLines = [
        '- Keep the opening and closing tags exactly as shown.',
        definition.headerFields.length > 0
            ? `- Keep the pipe-separated field order exactly as shown: ${definition.headerFields.join(' | ')}.`
            : '',
        definition.bodyLines.length > 0
            ? '- Preserve any extra body lines or labels exactly as shown, and do not leave required lines empty.'
            : '',
        '- Only emit this tracker when it becomes relevant or meaningfully changes.',
        ...customRules,
    ].filter(Boolean);

    return [
        `### ${title}`,
        descriptionText,
        'Use this EXACT format:',
        definition.normalized,
        'Rules:',
        ...ruleLines,
    ].join('\n');
}

function buildGenericTrackerRegexScript(definition, trackerTitle) {
    const openToken = escapeRegexPattern(definition.tagToken);
    const closeToken = escapeRegexPattern(definition.closeTag || definition.baseTag);
    const headerCaptures = definition.headerFields.map(() => '([^|\\]]+)').join('\\|');
    const openPattern = definition.headerFields.length > 0
        ? `\\[${openToken}\\|${headerCaptures}\\]`
        : `\\[${openToken}\\]`;
    const bodyPattern = definition.closeLine
        ? `\\n*([\\s\\S]*?)(?:\\n*\\[\\/${closeToken}\\])(?=\\n|$)`
        : '(?:\\n*([\\s\\S]*?))?(?=\\n|$)';
    const bodyGroupIndex = definition.headerFields.length + 1;
    const bodyLabel = definition.bodyLines.find(line => line.includes(':'))?.split(':')[0]?.trim() || 'Details';
    const summaryValue = definition.headerFields.length > 0
        ? '<span style="opacity:0.82">·</span> <span style="color:#f8f8f2">$1</span>'
        : '';
    const fieldGrid = definition.headerFields.length > 0
        ? `<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(132px,1fr));gap:8px;margin-bottom:${definition.bodyLines.length > 0 ? '10px' : '0'}">${definition.headerFields.map((field, index) => `
                <div style="padding:8px 10px;background:rgba(255,255,255,0.05);border:1px solid rgba(159,195,239,0.18);border-radius:8px">
                    <div style="font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:#9fc3ef;margin-bottom:4px">${escapeHtml(field)}</div>
                    <div style="color:#f8f8f2;font-size:11px">$${index + 1}</div>
                </div>
            `).join('')}</div>`
        : '';
    const bodyBlock = `
        <div style="padding:9px 11px;background:rgba(255,255,255,0.04);border-left:3px solid #7ba3d4;border-radius:8px;white-space:pre-line">
            <div style="font-size:10px;letter-spacing:0.08em;text-transform:uppercase;color:#9fc3ef;margin-bottom:4px">${escapeHtml(bodyLabel)}</div>
            <div style="color:#f8f8f2">$${bodyGroupIndex}</div>
        </div>
    `;

    return normalizeRegexScript({
        scriptName: `Render ${trackerTitle}`,
        findRegex: `/${openPattern}${bodyPattern}/g`,
        replaceString: `<details style="margin:10px 0"><summary style="padding:10px 13px;background:linear-gradient(135deg,rgba(21,26,34,0.97),rgba(43,78,126,0.68));border-radius:12px;border:1px solid rgba(123,163,212,0.5);box-shadow:0 10px 24px rgba(0,0,0,0.28);color:#9fc3ef;font-family:monospace;font-size:11px;cursor:pointer">${escapeHtml(trackerTitle)} ${summaryValue}</summary><div style="padding:13px;background:linear-gradient(180deg,rgba(20,22,28,0.97),rgba(34,37,46,0.96));border-radius:0 0 12px 12px;border:1px solid rgba(123,163,212,0.32);border-top:none;font-size:11px;line-height:1.68;color:#f8f8f2">${fieldGrid}${bodyBlock}</div></details>`,
        placement: [AGENT_REGEX_PLACEMENT.AI_OUTPUT],
        disabled: false,
        markdownOnly: true,
        promptOnly: false,
        runOnEdit: true,
        substituteRegex: AGENT_REGEX_SUBSTITUTE.NONE,
        minDepth: null,
        maxDepth: null,
    });
}

export function buildTrackerFallbackKit({ agentName, description, formatText, rulesText }) {
    const definition = parseTrackerFormat(formatText);
    if (!definition) {
        return null;
    }

    const trackerTitle = agentName?.trim() || `${toTitleCase(definition.baseTag)} Tracker`;
    const extractPattern = definition.closeLine
        ? `\\[${escapeRegexPattern(definition.tagToken)}(?:\\|[^\\]]*)?\\][\\s\\S]*?\\[\\/${escapeRegexPattern(definition.closeTag || definition.baseTag)}\\]`
        : `\\[${escapeRegexPattern(definition.tagToken)}(?:\\|[^\\]]*)?\\]`;

    return {
        name: trackerTitle,
        description: description?.trim() || `Custom ${toTitleCase(definition.baseTag).toLowerCase()} tracker`,
        phase: 'pre',
        prompt: buildTrackerPromptScaffold(agentName, description, definition, rulesText),
        postProcess: {
            enabled: true,
            type: 'extract',
            extractPattern,
            extractVariable: slugifyIdentifier(`${definition.baseTag}_data`),
        },
        regexScripts: [buildGenericTrackerRegexScript(definition, trackerTitle)],
        usedFallback: true,
    };
}

export function extractJsonObject(text) {
    const trimmed = String(text ?? '').trim();
    if (!trimmed) {
        return '';
    }

    const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fencedMatch?.[1]) {
        return fencedMatch[1].trim();
    }

    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
        return trimmed.slice(start, end + 1).trim();
    }

    return trimmed;
}

export function normalizeTrackerKitResponse(rawResult, fallbackKit) {
    const rawPostProcess = rawResult?.postProcess && typeof rawResult.postProcess === 'object'
        ? rawResult.postProcess
        : {};
    const normalizedScripts = Array.isArray(rawResult?.regexScripts)
        ? rawResult.regexScripts
            .map(script => normalizeRegexScript({
                ...script,
                placement: Array.isArray(script?.placement) && script.placement.length > 0
                    ? script.placement
                    : [AGENT_REGEX_PLACEMENT.AI_OUTPUT],
                markdownOnly: script?.markdownOnly === undefined ? true : Boolean(script.markdownOnly),
                promptOnly: Boolean(script?.promptOnly),
                runOnEdit: script?.runOnEdit === undefined ? true : Boolean(script.runOnEdit),
            }))
            .filter(script => script.findRegex?.trim())
        : [];

    return {
        ...fallbackKit,
        name: typeof rawResult?.name === 'string' && rawResult.name.trim() ? rawResult.name.trim() : fallbackKit.name,
        description: typeof rawResult?.description === 'string' && rawResult.description.trim() ? rawResult.description.trim() : fallbackKit.description,
        phase: ['pre', 'post', 'both'].includes(String(rawResult?.phase)) ? String(rawResult.phase) : fallbackKit.phase,
        prompt: typeof rawResult?.prompt === 'string' && rawResult.prompt.trim() ? rawResult.prompt.trim() : fallbackKit.prompt,
        postProcess: {
            ...fallbackKit.postProcess,
            enabled: true,
            type: 'extract',
            extractPattern: typeof rawPostProcess.extractPattern === 'string' && rawPostProcess.extractPattern.trim()
                ? rawPostProcess.extractPattern.trim()
                : fallbackKit.postProcess.extractPattern,
            extractVariable: slugifyIdentifier(
                typeof rawPostProcess.extractVariable === 'string' && rawPostProcess.extractVariable.trim()
                    ? rawPostProcess.extractVariable.trim()
                    : fallbackKit.postProcess.extractVariable,
                fallbackKit.postProcess.extractVariable,
            ),
        },
        regexScripts: normalizedScripts.length > 0 ? normalizedScripts : fallbackKit.regexScripts,
        usedFallback: false,
    };
}

function buildTrackerHtmlPreviewNode(generatedKit, sampleText) {
    const sampleOutput = normalizeMultilineInput(sampleText);
    let renderedOutput = sampleOutput;
    let previewError = '';

    try {
        renderedOutput = applyRegexScriptList(
            sampleOutput,
            generatedKit.regexScripts,
            AGENT_REGEX_PLACEMENT.AI_OUTPUT,
            {
                isMarkdown: true,
                substituteParamsFn: substituteParams,
            },
        );
    } catch (error) {
        previewError = error instanceof Error ? error.message : String(error);
    }

    const hasRenderedPreview = Boolean(renderedOutput && renderedOutput !== sampleOutput && !previewError);
    const previewNode = $(`
        <div class="ica--editor-section ica--regex-subsection">
            <div class="ica--tracker-preview-heading">
                <strong>HTML Preview</strong>
                <span class="ica--tracker-preview-status">${hasRenderedPreview ? 'Rendered from sample' : 'No regex match'}</span>
            </div>
            <div class="ica--regex-note">Rendered from the pasted tracker format example, using the generated regex beautifier.</div>
            <div class="ica--tracker-preview-frame"></div>
            ${previewError ? `<div class="ica--regex-note">Preview failed: ${escapeHtml(previewError)}</div>` : ''}
            ${!hasRenderedPreview && !previewError ? '<div class="ica--regex-note">No generated regex matched the sample, so the raw tracker example is shown instead.</div>' : ''}
        </div>
    `);
    const previewFrame = previewNode.find('.ica--tracker-preview-frame').get(0);

    if (previewFrame) {
        previewFrame.innerHTML = hasRenderedPreview
            ? DOMPurify.sanitize(renderedOutput)
            : `<pre class="ica--tracker-preview-source">${escapeHtml(sampleOutput || '(empty tracker sample)')}</pre>`;
    }

    return previewNode;
}

export function buildTrackerPreviewPopupContent(generatedKit, sampleText, extraInstructions = '') {
    const regexItems = generatedKit.regexScripts
        .map(script => `<li><strong>${escapeHtml(script.scriptName || 'Regex Script')}</strong><br><code>${escapeHtml(script.findRegex || '')}</code></li>`)
        .join('');
    const previewContent = $(`
        <div class="ica--regex-editor">
            ${generatedKit.usedFallback ? '<div class="ica--regex-note"><strong>Fallback scaffold used.</strong> The builder produced a safe starter kit locally because the AI response was unavailable or invalid. You can still apply and tweak it.</div>' : ''}
            <div class="ica--tracker-preview-slot"></div>
            <div class="ica--editor-section ica--regex-subsection">
                <strong>Prompt</strong>
                <pre class="ica--tracker-preview-prompt">${escapeHtml(generatedKit.prompt)}</pre>
            </div>
            <div class="ica--editor-section ica--regex-subsection">
                <strong>Extraction</strong>
                <div class="ica--regex-note"><b>Variable:</b> <code>${escapeHtml(generatedKit.postProcess.extractVariable)}</code></div>
                <pre class="ica--tracker-preview-extraction">${escapeHtml(generatedKit.postProcess.extractPattern)}</pre>
            </div>
            <div class="ica--editor-section ica--regex-subsection">
                <strong>Regex Beautifiers</strong>
                <ul style="margin:0;padding-left:18px">${regexItems || '<li>No regex scripts generated.</li>'}</ul>
            </div>
            <div class="ica--editor-section ica--regex-subsection">
                <label>Extra Instructions for Regeneration <small>(optional)</small>
                    <textarea id="ica--tracker-builder-extra-instructions" class="text_pole textarea_compact" rows="4" placeholder="Example: Make the card denser, use warmer colors, and put note text first."></textarea>
                </label>
                <div class="ica--regex-note">Use Regenerate to update the tracker kit and preview before applying it.</div>
            </div>
        </div>
    `);

    previewContent.find('.ica--tracker-preview-slot').replaceWith(buildTrackerHtmlPreviewNode(generatedKit, sampleText));
    previewContent.find('#ica--tracker-builder-extra-instructions').val(extraInstructions);

    return previewContent;
}

export function buildCompanionFallbackKit({ agentName, description, currentPrompt, goalText }) {
    const name = agentName?.trim() || 'Companion Agent';
    const goal = normalizeContentText(goalText || description || currentPrompt || 'watch for useful side notes').trim();
    const prompt = currentPrompt?.trim() || [
        'Read the latest assistant reply and recent context as a companion note taker.',
        `Goal: ${goal}`,
        'Write a concise side note for the user. Focus only on evidence present in the chat. Do not rewrite the assistant reply and do not invent new facts.',
        'Return markdown bullets. If there is nothing useful to add, write exactly: No companion note needed.',
    ].join('\n');

    return {
        name,
        description: description?.trim() || 'Companion note saved under assistant replies',
        prompt,
        companion: getCompanionConfig({
            companion: {
                trigger: 'manual',
                displayMode: 'card',
                format: 'markdown',
                contextMessages: 10,
                includeHistory: true,
                historyDepth: 2,
                feedback: { enabled: false, depth: 1 },
                batch: false,
                maxTokens: MAX_AGENT_MAX_TOKENS,
            },
        }),
        usedFallback: true,
    };
}

export function normalizeCompanionKitResponse(rawResult, fallbackKit) {
    return {
        ...fallbackKit,
        name: typeof rawResult?.name === 'string' && rawResult.name.trim() ? rawResult.name.trim() : fallbackKit.name,
        description: typeof rawResult?.description === 'string' && rawResult.description.trim() ? rawResult.description.trim() : fallbackKit.description,
        prompt: typeof rawResult?.prompt === 'string' && rawResult.prompt.trim() ? rawResult.prompt.trim() : fallbackKit.prompt,
        companion: getCompanionConfig({ companion: rawResult?.companion ?? fallbackKit.companion }),
        usedFallback: false,
    };
}

/**
 * Makes an LLM call for prompt refinement or kit generation, using CMRS if a profile is selected.
 * @param {string} systemPrompt
 * @param {string} userPrompt
 * @param {string} [connectionProfile]
 * @returns {Promise<string>}
 */
export async function refineLLMCall(systemPrompt, userPrompt, connectionProfile = '') {
    const profileId = await resolveConnectionProfileForRequest(connectionProfile);
    const messages = appendHelperPrefillMessages([
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
    ], getGlobalSettings().helperPrefillMessages);

    if (!profileId) {
        return await generateQuietPrompt({
            quietPrompt: buildFallbackPromptText(messages),
            skipWIAN: true,
        });
    }

    const CMRS = getConnectionManagerRequestService();

    if (!CMRS) {
        return await generateQuietPrompt({
            quietPrompt: buildFallbackPromptText(messages),
            skipWIAN: true,
        });
    }

    try {
        const response = await CMRS.sendRequest(profileId, messages, DEFAULT_AGENT_MAX_TOKENS, {
            extractData: true,
            includePreset: true,
            includeInstruct: true,
            stream: false,
        });
        const responseText = extractProfileResponseText(response);
        if (responseText.trim()) {
            return responseText;
        }
    } catch (error) {
        console.warn(`[InChatAgents] Prompt refinement via profile "${profileId}" failed, retrying with fallback prompt formatting.`, error);
    }

    let fallbackPrompt = '';
    if (typeof CMRS.constructPrompt === 'function') {
        try {
            fallbackPrompt = CMRS.constructPrompt(messages, profileId) ?? '';
        } catch (error) {
            console.warn(`[InChatAgents] Failed to construct fallback prompt for profile "${profileId}" during prompt refinement.`, error);
        }
    }
    const fallbackRequestPrompt = Array.isArray(fallbackPrompt)
        ? fallbackPrompt
        : (normalizeContentText(fallbackPrompt).trim() ? normalizeContentText(fallbackPrompt) : buildFallbackPromptText(messages));
    const fallbackResponse = await CMRS.sendRequest(
        profileId,
        fallbackRequestPrompt,
        DEFAULT_AGENT_MAX_TOKENS,
        {
            extractData: true,
            includePreset: true,
            includeInstruct: false,
            stream: false,
        },
    );
    return extractProfileResponseText(fallbackResponse);
}

export async function generateCompanionKitWithAI({ agentName, description, currentPrompt, goalText, connectionProfile = '' }) {
    const fallbackKit = buildCompanionFallbackKit({ agentName, description, currentPrompt, goalText });
    const systemPrompt = `You build companion agents for SillyBunny's in-chat agents extension. Return strict JSON only, with no markdown fences and no explanation.

The JSON shape must be:
{
  "name": "Companion name",
  "description": "Short description",
  "prompt": "Full companion prompt text",
  "companion": {
    "trigger": "auto",
    "displayMode": "card",
    "format": "markdown",
    "contextMessages": 10,
    "includeHistory": true,
    "historyDepth": 2,
    "feedback": { "enabled": false, "depth": 1 },
    "batch": false,
    "maxTokens": 64000
  }
}

Requirements:
- Companion agents run after the main assistant reply and save a separate note card.
- The prompt must never ask the model to rewrite or continue the assistant reply.
- Prefer concise markdown unless the user specifically needs HTML or plain text.
- Use trigger "manual" for occasional diagnostics and "auto" for notes that should run after most replies.
- Use displayMode "hidden" only when the note is mainly for feedback into future generations.
- Keep maxTokens between 512 and 64000. Use 64000 by default unless the user asks for a smaller, cheaper companion.`;

    const userPrompt = [
        `Agent name: ${agentName || '(blank)'}`,
        `Description: ${description || '(blank)'}`,
        '',
        'Companion goal:',
        goalText || '(none)',
        '',
        'Existing prompt text to preserve if useful:',
        currentPrompt || '(none)',
    ].join('\n');

    try {
        const rawResponse = await refineLLMCall(systemPrompt, userPrompt, connectionProfile);
        const parsedResponse = JSON.parse(extractJsonObject(rawResponse));
        return normalizeCompanionKitResponse(parsedResponse, fallbackKit);
    } catch (error) {
        console.warn('[InChatAgents] Custom companion generation fell back to local scaffold.', error);
        return fallbackKit;
    }
}

export async function generateTrackerKitWithAI({
    agentName,
    description,
    currentPrompt,
    formatText,
    rulesText,
    styleNotes,
    connectionProfile = '',
    extraInstructions = '',
}) {
    const fallbackKit = buildTrackerFallbackKit({ agentName, description, formatText, rulesText });
    if (!fallbackKit) {
        throw new Error('Tracker format example is missing a valid opening tag.');
    }

    const systemPrompt = `You build custom tracker agent kits for SillyBunny's in-chat agents extension. Return strict JSON only, with no markdown fences and no explanation.

The JSON shape must be:
{
  "name": "Tracker name",
  "description": "Short description",
  "phase": "pre",
  "prompt": "Full tracker prompt text",
  "postProcess": {
    "enabled": true,
    "type": "extract",
    "extractPattern": "regex string",
    "extractVariable": "snake_case_variable"
  },
  "regexScripts": [
    {
      "scriptName": "Human-readable name",
      "findRegex": "/pattern/g",
      "replaceString": "<details>...</details>",
      "placement": [2],
      "markdownOnly": true,
      "promptOnly": false,
      "runOnEdit": true,
      "disabled": false
    }
  ]
}

Requirements:
- This is a tracker, so phase should usually be "pre".
- The prompt must instruct the model to use the exact tracker format and obey the supplied rules.
- extractPattern must capture the full tracker block, including body lines and closing tags when present.
- extractVariable must be snake_case and must not include the "agent_" prefix.
- regexScripts must be valid ST-style regex scripts for AI output rendering.
- Use inline HTML/CSS only in replaceString. No script tags.
- Preserve the tracker's body text in the rendered output; do not drop note/detail lines.
- Keep the rendered output compact, readable, and visually consistent with SillyBunny's existing tracker cards.
- Prefer one regex script unless multiple variants are genuinely needed.
- Escape backslashes correctly for JSON.`;

    const userPrompt = [
        `Agent name: ${agentName || '(blank)'}`,
        `Description: ${description || '(blank)'}`,
        '',
        'Tracker format example:',
        formatText,
        '',
        'Additional behavior rules:',
        rulesText || '(none)',
        '',
        'HTML/style notes:',
        styleNotes || '(none)',
        '',
        'Existing prompt text to preserve if useful:',
        currentPrompt || '(none)',
        '',
        'Extra custom instructions for this generation:',
        extraInstructions || '(none)',
    ].join('\n');

    try {
        const rawResponse = await refineLLMCall(systemPrompt, userPrompt, connectionProfile);
        const parsedResponse = JSON.parse(extractJsonObject(rawResponse));
        return normalizeTrackerKitResponse(parsedResponse, fallbackKit);
    } catch (error) {
        console.warn('[InChatAgents] Custom tracker generation fell back to local scaffold.', error);
        return fallbackKit;
    }
}

/**
 * Opens a refinement mode picker and calls the LLM to refine the given prompt.
 * @param {string} currentPrompt
 * @param {string} category
 * @param {string} phase
 * @param {string} [connectionProfile]
 * @param {() => boolean} [isCurrent]
 * @returns {Promise<string|null>}
 */
export async function refinePromptWithAI(currentPrompt, category, phase, connectionProfile = '', isCurrent = () => true) {
    if (!isCurrent()) return null;
    if (!currentPrompt.trim()) {
        toastr.warning('Write a prompt first before refining');
        return null;
    }

    const modes = [
        { label: 'Improve clarity', instruction: 'Make this prompt clearer and more effective for an LLM. Preserve the original intent.' },
        { label: 'Make concise', instruction: 'Shorten this prompt while preserving all meaning. Every token counts in context.' },
        { label: 'Add specificity', instruction: 'Add more detailed, specific instructions to make this prompt more effective.' },
        { label: 'Fix anti-slop', instruction: 'Add guards against common AI writing tics (purple prose, cliches, repetitive body language) while preserving the original prompt.' },
    ];

    const modeHtml = modes.map((m, i) =>
        `<label class="checkbox_label"><input type="radio" name="ica-refine-mode" value="${i}" ${i === 0 ? 'checked' : ''} /><span>${m.label}</span></label>`,
    ).join('');

    const html = $(`
        <div>
            <p>Choose How to Refine This Prompt:</p>
            ${modeHtml}
            <label class="checkbox_label"><input type="radio" name="ica-refine-mode" value="custom" /><span>Custom Instruction:</span></label>
            <input type="text" id="ica--refine-custom" class="text_pole" placeholder="Your custom refinement instruction…" />
        </div>
    `);

    const { prepareRefinePromptDialog } = await loadDialogAdapters();
    if (!isCurrent()) return null;
    prepareRefinePromptDialog(html);
    const result = await new Popup(html, POPUP_TYPE.CONFIRM, '', {
        okButton: t`Refine`,
        cancelButton: t`Cancel`,
        tier: 'dialog',
        title: t`Refine`,
    }).show();

    if (result !== POPUP_RESULT.AFFIRMATIVE || !isCurrent()) return null;

    const selectedVal = html.find('input[name="ica-refine-mode"]:checked').val();
    let instruction;
    if (selectedVal === 'custom') {
        instruction = html.find('#ica--refine-custom').val()?.toString().trim();
        if (!instruction) {
            toastr.warning('Please enter a custom instruction');
            return null;
        }
    } else {
        instruction = modes[Number(selectedVal)].instruction;
    }

    const systemPrompt = 'You are a prompt engineering assistant for a roleplay chat application. The user has written a prompt module that will be injected into an LLM\'s context during roleplay generation. Improve it based on their request. Use {{char}} and {{user}} macros where appropriate. Be concise -- every token counts. Output ONLY the improved prompt text, nothing else.';

    const userText = `Here is my current prompt:\n---\n${currentPrompt}\n---\nCategory: ${category}\nPhase: ${phase}\n\nRequest: ${instruction}`;

    toastr.info('Refining prompt…', '', { timeOut: 0, extendedTimeOut: 0 });

    try {
        const refined = await refineLLMCall(systemPrompt, userText, connectionProfile);
        toastr.clear();
        if (!isCurrent()) return null;

        if (!refined || !refined.trim()) {
            toastr.error('AI returned an empty response');
            return null;
        }

        const diffHtml = $(`
            <div>
                <h4>Original</h4>
                <pre style="white-space:pre-wrap;max-height:200px;overflow-y:auto;padding:8px;border:1px solid var(--SmartThemeBorderColor);border-radius:4px;">${escapeHtml(currentPrompt)}</pre>
                <h4>Refined</h4>
                <pre style="white-space:pre-wrap;max-height:200px;overflow-y:auto;padding:8px;border:1px solid var(--SmartThemeBorderColor);border-radius:4px;">${escapeHtml(refined.trim())}</pre>
            </div>
        `);

        const acceptResult = await new Popup(diffHtml, POPUP_TYPE.CONFIRM, '', {
            okButton: t`Accept`,
            cancelButton: t`Cancel`,
            tier: 'dialog',
            title: t`Refine`,
            wide: true,
        }).show();

        if (acceptResult === POPUP_RESULT.AFFIRMATIVE) {
            return refined.trim();
        }
        return null;
    } catch (e) {
        toastr.clear();
        toastr.error('Refinement failed: ' + e.message);
        return null;
    }
}
