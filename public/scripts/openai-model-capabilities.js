/**
 * Removes request parameters that are unsupported by the selected Claude model.
 * Fable and the Claude 5 family also lose their reasoning fields when the route
 * does not read them. Opus 4.7 and 4.8 lose their samplers only: they accept a
 * reasoning effort on every route.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @param {object} [options] Constraint options
 * @param {boolean} [options.preserveReasoning=false] Keep reasoning fields for native Claude handlers
 * @returns {Record<string, any>} The request data
 */
export function applyClaudeModelParameterConstraints(generateData, { preserveReasoning = false } = {}) {
    const model = String(generateData?.model ?? '').trim().toLowerCase();
    const hasRestrictedSampling = /(?:^|[/:~.\]])claude-(?:fable|opus-5|sonnet-5|haiku-5)(?:[-./:@]|$)/.test(model);
    // Anthropic returns 400 for a non-default sampler on these models, and SillyBunny's default top_p of 1 is not their default.
    const hasFixedSampling = /(?:^|[/:~.\]])claude-opus-4[-.][78](?:[-./:@]|$)/.test(model);

    if (!hasRestrictedSampling && !hasFixedSampling) {
        return generateData;
    }

    delete generateData.temperature;
    delete generateData.top_p;
    delete generateData.top_k;
    delete generateData.frequency_penalty;
    delete generateData.presence_penalty;
    if (hasRestrictedSampling && !preserveReasoning) {
        delete generateData.reasoning_effort;
        delete generateData.custom_reasoning_param_name;
    }

    return generateData;
}

/**
 * Keeps one of `temperature` and `top_p` for Claude Sonnet 4.5 and Haiku 4.5.
 * AWS Bedrock returns 400 when a request sets both, and proxies such as
 * OpenRouter forward both. Run it after the sampling policy, with the policy's
 * decisions. A sampler that the policy already removed leaves the other one
 * alone. When the user sends exactly one sampler, that one stays. When the user
 * sends both, both stay. Otherwise the rule of the native Claude handler on the
 * server applies: `top_p` below 1 wins, otherwise `temperature` does.
 * A `claude_disable_temperature` or `claude_disable_top_p` flag counts as a
 * sampler that is already gone, because the server removes it and the other
 * sampler must stay.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @param {object} [options] Options
 * @param {ReadonlyArray<{ parameter: string, reason: string }>} [options.decisions] Decisions of the sampling policy
 * @returns {Record<string, any>} The request data
 */
export function applyClaude45SamplerExclusion(generateData, { decisions = [] } = {}) {
    const model = String(generateData?.model ?? '').trim().toLowerCase();

    if (!/(?:^|[/:~.\]])claude-(?:sonnet|haiku)-4[-.]5(?:[-./:@]|$)/.test(model)) {
        return generateData;
    }

    if (generateData.temperature === undefined || generateData.top_p === undefined) {
        return generateData;
    }

    if (generateData.claude_disable_temperature || generateData.claude_disable_top_p) {
        return generateData;
    }

    const isSent = parameter => decisions.some(decision => decision.parameter === parameter && decision.reason === 'explicit-include');
    const temperatureSent = isSent('temperature');
    const topPSent = isSent('top_p');

    if (temperatureSent && topPSent) {
        return generateData;
    }

    if (topPSent) {
        delete generateData.temperature;
    } else if (temperatureSent) {
        delete generateData.top_p;
    } else if (generateData.top_p < 1) {
        delete generateData.temperature;
    } else {
        delete generateData.top_p;
    }

    return generateData;
}

/**
 * Removes penalty samplers that Grok reasoning models reject.
 * xAI errors the request instead of ignoring them, and proxies that relay Grok through an
 * OpenAI-compatible endpoint forward whatever they are given. Matches the model set the native
 * xAI path already strips these for, including provider-prefixed and tag-prefixed IDs.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @returns {Record<string, any>} The request data
 */
export function applyGrokModelParameterConstraints(generateData) {
    const model = String(generateData?.model ?? '').toLowerCase();

    if (!/grok-(?:3-mini|4|code)/.test(model)) {
        return generateData;
    }

    delete generateData.frequency_penalty;
    delete generateData.presence_penalty;

    return generateData;
}

/**
 * Checks whether a Z.AI model accepts the top-level `reasoning_effort` parameter.
 * Z.AI documents it from GLM-5.2 onwards; older GLM releases only take `thinking.type`.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model accepts a reasoning effort
 */
export function zaiSupportsReasoningEffort(model) {
    const normalizedModel = String(model ?? '').trim().toLowerCase();
    const version = normalizedModel.match(/(?:^|[/:])glm-(\d+)(?:\.(\d+))?/);

    if (!version) {
        return false;
    }

    const major = Number(version[1]);
    const minor = Number(version[2] ?? 0);

    return major > 5 || (major === 5 && minor >= 2);
}

/**
 * Checks whether a model ID targets Kimi K3, including provider-prefixed IDs.
 *
 * @param {unknown} model Model identifier
 * @returns {boolean} Whether the model is Kimi K3
 */
export function isKimiK3Model(model) {
    const normalizedModel = String(model ?? '').trim().toLowerCase();
    return /(?:^|[/:])kimi-k3(?:[-/:]|$)/.test(normalizedModel);
}

/**
 * Removes request parameters fixed by the Kimi K3 API.
 *
 * @param {Record<string, any>} generateData Chat Completion request data
 * @returns {Record<string, any>} The request data
 */
export function applyKimiK3ModelParameterConstraints(generateData) {
    if (!isKimiK3Model(generateData?.model)) {
        return generateData;
    }

    delete generateData.temperature;
    delete generateData.top_p;
    delete generateData.frequency_penalty;
    delete generateData.presence_penalty;
    delete generateData.n;
    delete generateData.thinking;

    return generateData;
}
