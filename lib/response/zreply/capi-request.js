import { withAIRequest, AIRequestError } from '../../api/ai-request.js';

const extractTextValue = (value) => {
    if (typeof value === "string") {
        return value;
    }
    if (Array.isArray(value)) {
        return value
            .map((item) => extractTextValue(item))
            .filter((text) => text.trim() !== "")
            .join("\n");
    }
    if (value && typeof value === "object") {
        return extractTextValue(value.text ?? value.content ?? value.summary ?? "");
    }
    return "";
};
const normalizeAssistantToolCalls = (toolCalls) => {
    if (!Array.isArray(toolCalls) || toolCalls.length === 0) {
        return [];
    }
    return toolCalls
        .filter((item) => item?.function?.name)
        .map((item, index) => ({
        id: String(item.id || "").trim() || `call_${Date.now()}_${index}`,
        type: item.type || "function",
        function: {
            name: String(item.function.name),
            arguments: typeof item.function.arguments === "string"
                ? item.function.arguments
                : JSON.stringify(item.function.arguments ?? {}),
        },
    }));
};
const checkFinish = (reason, hasToolCalls) => {
    if (reason === "content_filter")
        throw new AIRequestError("filtered");
    if (reason === "length" && hasToolCalls)
        throw new AIRequestError("incomplete");
};
/** 只重试模型请求，不在这里写入历史或执行工具。 */
const requestCapiCompletion = ({ client, params, signal, timeoutMs, onTextDelta, }) => withAIRequest(async (attemptSignal, markStreamStarted) => {
    const response = await client.chat.completions.create(params, {
        signal: attemptSignal,
        maxRetries: 0,
    });
    if (response?.error)
        throw response;
    if (!params.stream) {
        const choice = response?.choices?.[0];
        const message = choice?.message;
        checkFinish(choice?.finish_reason, !!message?.tool_calls?.length);
        if (!message || typeof message !== "object" || (!message.content && !message.tool_calls?.length)) {
            throw new AIRequestError("invalid");
        }
        return response;
    }
    let content = "";
    let reasoningContent = "";
    const toolCalls = new Map();
    let finishReason;
    let usage;
    if (typeof response?.[Symbol.asyncIterator] !== "function")
        throw new AIRequestError("invalid");
    for await (const chunk of response) {
        if (chunk?.error)
            throw chunk;
        markStreamStarted();
        if (chunk?.usage)
            usage = chunk.usage;
        const choice = chunk?.choices?.[0];
        if (choice?.finish_reason)
            finishReason = choice.finish_reason;
        const delta = choice?.delta;
        if (!delta)
            continue;
        const text = extractTextValue(delta.content);
        if (text) {
            content += text;
            await onTextDelta?.(text);
        }
        reasoningContent += extractTextValue(delta.reasoning_content ?? delta.reasoningContent);
        if (!Array.isArray(delta.tool_calls))
            continue;
        for (const item of delta.tool_calls) {
            const index = Number(item.index ?? 0);
            if (!Number.isSafeInteger(index) || index < 0)
                throw new AIRequestError("invalid");
            const call = toolCalls.get(index) ?? {
                id: "", type: "function", function: { name: "", arguments: "" },
            };
            toolCalls.set(index, call);
            if (item.id)
                call.id = item.id;
            if (item.type)
                call.type = item.type;
            call.function.name += item.function?.name || "";
            call.function.arguments += item.function?.arguments || "";
        }
    }
    // 部分兼容服务的纯文本流只有 [DONE]，工具调用则必须确认参数已完整接收。
    checkFinish(finishReason, toolCalls.size > 0);
    if (!finishReason && (toolCalls.size || !content))
        throw new AIRequestError("incomplete");
    const calls = normalizeAssistantToolCalls([...toolCalls].sort(([a], [b]) => a - b).map(([, call]) => call));
    if (calls.length !== toolCalls.size || (!calls.length && !content))
        throw new AIRequestError("invalid");
    return {
        usage,
        choices: [{
                message: {
                    role: "assistant",
                    content,
                    ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
                    tool_calls: calls.length ? calls : undefined,
                },
            }],
    };
}, { signal, timeoutMs });

export { extractTextValue, normalizeAssistantToolCalls, requestCapiCompletion };
