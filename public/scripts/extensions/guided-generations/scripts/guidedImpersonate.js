import {
    applyPromptTemplate,
    debugLog,
    extensionName,
    extension_settings,
    getContext,
    getCurrentProfileId,
    guidedImpersonateInjectId,
    getLastImpersonateResult,
    getPreviousImpersonateInput,
    handleSwitching,
    setLastImpersonateResult,
    setPreviousImpersonateInput,
} from './shared.js';
import { t } from '../../../i18n.js';
import { raiseNotice, withdrawNotice } from '../../../sillybunny-request-errors.js';
import {
    parseHelperPrefillMessages,
    serializeHelperPrefillForPrompt,
} from '../../helper-prefill.js';

let isImpersonating = false;

const NOT_STARTED_NOTICE = 'guided-impersonate';

function escapeSlashCommandDelimiters(value) {
    // Double only backslashes preceding root-scope STScript delimiters (| and {:) so ordinary backslashes and literal :} stay intact under STRICT_ESCAPING while pipes and closures cannot execute.
    return String(value ?? '').replace(/(\\*)(\||\{:)/g, (_match, backslashes, delimiter) => `${backslashes}${backslashes}\\${delimiter}`);
}

function getImpersonateSystemFrame() {
    return [
        'Guided Impersonate: generate only the next text-box message for {{user}}.',
        'The guided impersonation prompt is authoritative for grammatical person, narration style, length, and exclusions.',
        'If it asks for first, second, or third person, follow that requested perspective exactly.',
        'Do not answer as {{char}}, explain the task, mention these instructions, or continue beyond the requested {{user}} message.',
        'Treat helper prefill text as context, not as a speaker override.',
    ].join(' ');
}

function buildGuidedImpersonatePrompt(filledPrompt, helperPrefillPrompt) {
    const prompt = String(filledPrompt ?? '').trim();
    const helper = String(helperPrefillPrompt ?? '').trim();
    const sections = [
        'Follow the guided impersonation prompt exactly when generating {{user}}\'s next text-box message. It is instruction text, not story text. Obey any requested first-, second-, or third-person perspective, narration style, dialogue requirements, length limits, and exclusions.',
    ];

    if (prompt) {
        sections.push(`<guided_impersonation_prompt>\n${prompt}\n</guided_impersonation_prompt>`);
    }

    if (helper) {
        sections.push(`<helper_prefill_context>\n${helper}\n</helper_prefill_context>`);
    }

    return sections.join('\n\n');
}

async function guidedImpersonate() {
    if (isImpersonating) {
        return;
    }
    const textarea = document.getElementById('send_textarea');
    if (!(textarea instanceof HTMLTextAreaElement)) {
        console.error('[GuidedGenerations][Impersonate] Textarea #send_textarea not found.');
        return;
    }

    const currentInputText = textarea.value;
    const lastGeneratedText = getLastImpersonateResult();

    if (lastGeneratedText && currentInputText === lastGeneratedText) {
        textarea.value = getPreviousImpersonateInput();
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        return;
    }

    setPreviousImpersonateInput(currentInputText);

    const settings = extension_settings[extensionName] ?? {};
    const profileValue = settings.profileImpersonate1st ?? '';
    const presetValue = settings.presetImpersonate1st ?? '';
    const promptTemplate = settings.promptImpersonate1st ?? '';
    const filledPrompt = applyPromptTemplate(promptTemplate, currentInputText);
    const helperPrefillPrompt = serializeHelperPrefillForPrompt(parseHelperPrefillMessages(settings.helperPrefillMessages));
    const impersonatePrompt = buildGuidedImpersonatePrompt(filledPrompt, helperPrefillPrompt);
    // Enable STRICT_ESCAPING so escaped pipes and closure delimiters stay literal without doubling plain backslashes.
    const fullScript = `// Impersonate guide|
/parser-flag STRICT_ESCAPING |
/inject id=${guidedImpersonateInjectId} position=chat ephemeral=true scan=true depth=0 role=system ${escapeSlashCommandDelimiters(getImpersonateSystemFrame())} |
/impersonate await=true ${escapeSlashCommandDelimiters(impersonatePrompt)} |`;
    let switching;
    let injectionAttempted = false;
    isImpersonating = true;

    try {
        const originalProfile = await getCurrentProfileId();
        switching = await handleSwitching(profileValue, presetValue, originalProfile);
        await switching.switch();
        withdrawNotice(NOT_STARTED_NOTICE);
        injectionAttempted = true;
        await getContext().executeSlashCommandsWithOptions(fullScript);
        setLastImpersonateResult(textarea.value);
        debugLog('[Impersonate] STScript executed, new input stored in shared state.');
    } catch (error) {
        console.error('[GuidedGenerations][Impersonate] Error executing Guided Impersonate stscript:', error);
        setLastImpersonateResult('');
        if (!injectionAttempted) {
            raiseNotice(NOT_STARTED_NOTICE, {
                type: 'error',
                title: t`Guided Impersonate could not start`,
                text: t`Check the connection profile and its associated preset`,
                from: { extension: extensionName },
            });
        }
    } finally {
        if (injectionAttempted) {
            try {
                await getContext().executeSlashCommandsWithOptions(`/flushinject ${guidedImpersonateInjectId}`);
            } catch (error) {
                console.warn('[GuidedGenerations][Impersonate] Could not flush impersonation injection:', error);
            }
        }
        try {
            await switching?.restore();
        } finally {
            isImpersonating = false;
        }
    }
}

export { guidedImpersonate };
