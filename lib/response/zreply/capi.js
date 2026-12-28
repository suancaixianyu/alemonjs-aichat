import { randomUUID } from 'node:crypto';
import { enqueueAITurn } from '../../api/ai-queue.js';
import { prepareGPTImage } from '../../api/gpt-image-delivery.js';
import { useMessage, Text, Image, ImageURL, ImageFile, Audio, Mention } from 'alemonjs';
import { log } from 'console';
import OpenAI from 'openai';
import { isImageUrlToolContent } from '../../api/image-url-tool.js';
import { sendSpeechToolResult } from '../../api/speech.js';
import { getOpenAIProxyFetch } from '../../api/openaiProxy.js';
import { getAiChatConfigValue } from '../../config/app.js';
import { beginAITurn, throwIfAITurnAborted, awaitWithAITurnAbort, isAITurnAbortError } from '../../api/ai-turn.js';
import { removePublicIpFromOutput, availableTools, bindToolCallPermissions } from '../../api/aitools.js';
import redisClient, { DEFAULT_CAPI_CONTEXT_LIMIT } from '../../config.js';
import { getChatConfig, shouldSkipAIReply, buildUserMessage, bindDescribeImageUrl } from './getChatConfig.js';
import { executeAlemonCommand } from '../../routes/commands.js';
import { removeThinkContent, parseAIReply, sendAIReplyToOutput } from './tools.js';
import { shouldSuppressFollowupReply } from './followup-reply.js';
import { AIRequestError, parseToolArguments, formatAIError } from '../../api/ai-request.js';
import { requestCapiCompletion, normalizeAssistantToolCalls, extractTextValue } from './capi-request.js';
import { requestRapiCompletion } from './rapi.js';
import { requestGeminiCompletion } from '../../api/gemini.js';
import { recoverCompletionTextToolCalls, createToolMarkupStreamFilter, TEXT_TOOL_CALL_RETRY_PROMPT, stripTextToolCallMarkup } from './text-tool-calls.js';
import { getProviderBuiltinToolParams } from './provider-tools.js';
import { normalizeProgressImage, createScbbsProgress } from './scbbs-progress.js';
import { buildXianyuGameSession } from '../../api/xianyu-game.js';
import { getLockedAIMessage } from '../../api/ai-lock.js';
import { annotatePermissionBoundary } from '../../api/user-permission.js';
import { isEmptyAtBotMessage } from '../../api/empty-at.js';
import { isOwnerPrivateEvent, toolCallForDisplay, redactSavedCredentialContext } from '../../api/owner-private.js';
import { createTurnToolState, MAX_TOOL_ROUNDS } from '../../api/tool-search.js';
import { getDeepThoughtReasoning } from '../../api/deep-thought.js';

const selects = onSelects(["message.create", "private.message.create"]);
const CAPI_CONTEXT_COMPRESSION_RATIO = 0.9;
const CAPI_CONTEXT_RETAIN_RATIO = 0.35;
const AUTO_SUMMARY_DETAIL_MAX_LENGTH = 2000;
const applyProviderBuiltinTools = (params, cfg) => {
    const native = getProviderBuiltinToolParams(cfg.config);
    if (cfg.config.provider === "gemini") {
        params.builtinTools = native.rapiTools;
        return params;
    }
    if (cfg.config.apiMode === "rapi") {
        params.builtinTools = native.rapiTools;
        params.builtinIncludes = native.include;
    }
    else {
        Object.assign(params, native.capiParams ?? {});
    }
    return params;
};
const sendAIReply = async (reply, cfg, e, message) => {
    const safeReply = removePublicIpFromOutput(reply, e.IsMaster === true);
    const aireply = await parseAIReply(safeReply, cfg, e, message);
    console.log("aireply", aireply);
    if (await sendAIReplyToOutput(message, aireply)) {
        return aireply;
    }
    if (aireply?.replyMessages) {
        for (const msg of aireply.replyMessages) {
            await message.send(format(Text(msg.text), ...(msg.images || []).map((img) => {
                return /^https?:\/\//.test(img) ? ImageURL(img) : ImageFile(img);
            }), ...(msg.audios || [])
                .map((url) => String(url || "").trim())
                .filter((url) => /^https?:\/\//.test(url))
                .map((url) => Audio(url)), ...(msg.at || []).map((uid) => Mention(uid))));
        }
    }
    return aireply;
};
const sendOutputText = async (message, text, isMaster) => {
    const safeText = removePublicIpFromOutput(text, isMaster === true);
    if (typeof message?.sendText === "function") {
        return await message.sendText(safeText);
    }
    return await message.send(format(Text(safeText)));
};
const appendPendingGuidanceMessages = async (guid, platform, messages, turnId, closeWhenEmpty = false) => {
    const queuedMessages = await redisClient.drainAIGuidanceMessages(guid, platform, turnId, closeWhenEmpty);
    if (!queuedMessages.length) {
        return [];
    }
    const guidanceMessages = queuedMessages
        .map((item) => item?.capiMessage || item)
        .filter(Boolean);
    if (!guidanceMessages.length) {
        return [];
    }
    messages.push(...guidanceMessages);
    await redisClient.addAIChatHistoryBatch(guid, guidanceMessages);
    return guidanceMessages;
};
const getToolCallDisplayContent = (message) => {
    const content = removeThinkContent(extractTextValue(message?.content));
    if (content.trim() !== "") {
        return content;
    }
    const reasoningContent = extractTextValue(message?.reasoning_content ??
        message?.reasoningContent ??
        message?.reasoning);
    const closingThinkTags = [...reasoningContent.matchAll(/<\/think\s*>/gi)];
    const lastClosingThinkTag = closingThinkTags.at(-1);
    if (!lastClosingThinkTag || lastClosingThinkTag.index === undefined) {
        return "";
    }
    return removeThinkContent(reasoningContent.slice(lastClosingThinkTag.index + lastClosingThinkTag[0].length));
};
const getTextLength = (value) => {
    if (typeof value === "string") {
        return value.length;
    }
    if (Array.isArray(value)) {
        return value.reduce((sum, item) => sum + getTextLength(item), 0);
    }
    if (value && typeof value === "object") {
        return Object.values(value).reduce((sum, item) => sum + getTextLength(item), 0);
    }
    return 0;
};
const estimateContextTokens = (value) => {
    return Math.ceil(getTextLength(value) / 4);
};
const trimText = (text, maxLength) => {
    const normalized = text.replace(/\s+/g, " ").trim();
    if (normalized.length <= maxLength) {
        return normalized;
    }
    return `${normalized.slice(0, maxLength)}...`;
};
const takeTailMessagesWithinTokenBudget = (history, tokenBudget) => {
    const kept = [];
    for (let index = history.length - 1; index >= 0; index -= 1) {
        kept.unshift(history[index]);
        if (estimateContextTokens(kept) > tokenBudget) {
            kept.shift();
            break;
        }
    }
    // 截断可能切在 tool 组中间，必须再清洗一次
    return redisClient.sanitizeChatMessages(kept);
};
const stripRapiMetadata = (messages) => messages.map((message) => {
    if (!message ||
        typeof message !== "object" ||
        !("_rapiOutput" in message)) {
        return message;
    }
    const { _rapiOutput: _ignored, ...cleanMessage } = message;
    return cleanMessage;
});
const buildToolResultMessage = (toolCall, functionName, functionResult) => {
    if (isImageUrlToolContent(functionResult)) {
        return {
            role: "tool",
            tool_call_id: String(toolCall?.id || "").trim(),
            name: functionName,
            content: "图片已转换，图片内容见下一条输入。",
        };
    }
    const toolContent = JSON.stringify(annotatePermissionBoundary(typeof functionResult === "undefined"
        ? { ok: true, result: null }
        : functionResult));
    return {
        role: "tool",
        tool_call_id: String(toolCall?.id || "").trim(),
        name: functionName,
        content: toolContent,
    };
};
const buildAutoSummaryMessage = (record) => {
    const summary = record?.summary || "较早对话已自动归档";
    const detail = trimText(record?.detail || record?.transcript || "无详细摘要", AUTO_SUMMARY_DETAIL_MAX_LENGTH);
    return {
        role: "system",
        content: [
            "【自动压缩上下文】",
            `较早对话已归档为 ${record?.id || "未知ID"}，当前上下文只保留摘要和最近消息。`,
            `摘要: ${summary}`,
            `详细信息: ${detail}`,
            "如需更完整内容，可按归档ID或关键词调用 MemoryOperation 检索历史归档。",
        ].join("\n"),
    };
};
const prepareCapiMessagesForRequest = async (guid, systemMessage, currentMessages, currentInputCount) => {
    const limit = await redisClient.getCAPIContextLimit(guid);
    const threshold = Math.floor(limit * CAPI_CONTEXT_COMPRESSION_RATIO);
    const estimatedTokens = estimateContextTokens(currentMessages);
    if (estimatedTokens < threshold) {
        return currentMessages;
    }
    const history = await redisClient.getAIChatHistory(guid);
    if (history.length === 0) {
        return currentMessages;
    }
    const archived = await redisClient.archiveAIChatHistory(guid, {
        reason: "auto_context_compress",
        snapshot: history,
    });
    if (!archived) {
        return currentMessages;
    }
    const minRetainBudget = Math.min(Math.floor(DEFAULT_CAPI_CONTEXT_LIMIT * 0.05), Math.floor(limit * 0.5));
    const retainBudget = Math.max(Math.floor(limit * CAPI_CONTEXT_RETAIN_RATIO), minRetainBudget);
    const keptHistory = takeTailMessagesWithinTokenBudget(history, retainBudget);
    const summary = buildAutoSummaryMessage(archived);
    const stored = await redisClient.storeCompressedHistory(guid, history, [summary, ...keptHistory]);
    // Redis 可能已多出后台任务的记录，不能用其长度切割本轮消息。当前输入独立保留。
    const inputStart = Math.max(1, currentMessages.length - currentInputCount);
    const localHistory = takeTailMessagesWithinTokenBudget(currentMessages.slice(1, inputStart), retainBudget);
    const rebuiltMessages = redisClient.sanitizeChatMessages([
        systemMessage,
        summary,
        ...localHistory,
        ...currentMessages.slice(inputStart),
    ]);
    log(`CAPI上下文接近上限，${stored ? "已自动压缩" : "历史已变化，仅压缩本轮请求"}：${estimatedTokens}/${limit} tokens，归档ID:${archived.id}`);
    return rebuiltMessages;
};
const getNumber = (value) => {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
};
const extractCachedTokens = (usage) => {
    return getNumber(usage?.prompt_tokens_details?.cached_tokens ??
        usage?.input_tokens_details?.cached_tokens ??
        usage?.prompt_cache_hit_tokens);
};
const extractCacheMissTokens = (usage, promptTokens) => {
    const explicitMissTokens = getNumber(usage?.prompt_cache_miss_tokens);
    if (explicitMissTokens !== null) {
        return explicitMissTokens;
    }
    const cachedTokens = extractCachedTokens(usage);
    if (promptTokens !== null && cachedTokens !== null) {
        return Math.max(promptTokens - cachedTokens, 0);
    }
    return null;
};
const recordCapiContextStats = async (guid, model, messages, completion, mode = "capi") => {
    const usage = completion?.usage;
    const promptTokens = getNumber(usage?.prompt_tokens ?? usage?.input_tokens);
    const completionTokens = getNumber(usage?.completion_tokens ?? usage?.output_tokens);
    const contextCharLength = getTextLength(messages);
    await redisClient.recordAIContextStats(guid, {
        mode,
        model,
        contextMessageCount: messages.length,
        contextCharLength,
        estimatedContextTokens: estimateContextTokens(messages),
        promptTokens,
        completionTokens,
        totalTokens: getNumber(usage?.total_tokens),
        cachedTokens: extractCachedTokens(usage),
        cacheMissTokens: extractCacheMissTokens(usage, promptTokens),
        usageAvailable: Boolean(usage),
    });
};
/** 普通聊天和面板排队等待，其他有专用忙碌处理的入口可以直接尝试 CApiReply。 */
const enqueueCApiReply = (e, outputMessage, options = {}, onWait = async () => { }) => enqueueAITurn({ guid: e.guid, Platform: e.Platform, UserId: e.UserId }, async (signal, starting) => {
    if (await redisClient.getAIToolLoopState(e.guid, e.Platform))
        return false;
    starting();
    const result = await CApiReply(e, outputMessage, { ...options, signal });
    if (result?.busy)
        return false;
    if (result)
        e["Xianyu"] = result.next;
    return true;
}, onWait);
const CApiReply = async (e, outputMessage, options = {}) => {
    if (options.signal?.aborted)
        return { next: false, stopped: true };
    // 只 @ 机器人没有内容：静默跳过，交给后续中间件
    if (isEmptyAtBotMessage(e)) {
        return { next: true };
    }
    const [message] = outputMessage ? [outputMessage] : useMessage(e);
    const turnId = randomUUID();
    const turnUserID = String(e.UserId || "");
    const acquiredTurnLock = await redisClient.acquireAIToolLoop(e.guid, turnUserID, e.Platform, turnId, options.triggerChecked === true);
    if (!acquiredTurnLock) {
        return {
            next: false,
            busy: true,
        };
    }
    const aiTurn = beginAITurn(e.guid, e.Platform, turnUserID);
    const progress = createScbbsProgress(e);
    let progressStatus = "completed";
    try {
        if (options.signal?.aborted)
            return { next: false, stopped: true };
        if (options.claim && !(await options.claim()))
            return { next: false };
        if (e.IsMaster !== true && e.__allowLockedAI !== true) {
            const currentAI = await redisClient.getCurrentAI(e.guid);
            if (currentAI && !(await redisClient.canUseLockedAI(e.guid, e.name !== "private.message.create", currentAI))) {
                await sendOutputText(message, getLockedAIMessage(currentAI));
                return { next: false };
            }
        }
        // 持锁后再加载历史与处理附件。排队期间不会提前读取旧历史或重复上传。
        const cfg = await getChatConfig(e);
        const internalAllowedToolNames = Array.isArray(e.__allowedToolNames)
            ? new Set(e.__allowedToolNames
                .map((name) => String(name ?? "").trim())
                .filter(Boolean))
            : null;
        const turnTools = await createTurnToolState({
            guid: e.guid,
            store: redisClient,
            mode: cfg.toolConfig.toolSearchMode,
            toolSwitch: cfg.toolConfig.toolSwitch,
            availableTools: cfg.toolConfig.cApiToolList,
            allTools: cfg.toolConfig.allToolList,
            disabledToolNames: cfg.toolConfig.disabledToolNames,
            allowedToolNames: internalAllowedToolNames,
        });
        const getTurnTools = turnTools.getTurnTools;
        throwIfAITurnAborted(aiTurn.signal);
        if (await shouldSkipAIReply(e, cfg, options.triggerChecked)) {
            return {
                next: true,
            };
        }
        // 内部系统消息（如后台子agent结果）以 system 角色注入，不伪装成用户发言
        const internalSystemMessage = e.__internalSystemMessage;
        const usermessage = internalSystemMessage?.role === "system"
            ? { role: "system", content: String(internalSystemMessage.content || "") }
            : options.preparedMessage ?? await awaitWithAITurnAbort(buildUserMessage(e, cfg), aiTurn.signal);
        const currentImageUrls = Array.isArray(usermessage.validImageUrls)
            ? usermessage.validImageUrls
            : [];
        const describedCurrentImageUrls = new Set();
        const generatedCurrentImageUrls = new Set();
        if (!isOwnerPrivateEvent(e))
            console.log("发送给AI的当前消息:\n", JSON.stringify(usermessage, null, 2));
        throwIfAITurnAborted(aiTurn.signal);
        let openaiClient = null;
        const getOpenAIClient = () => {
            if (openaiClient)
                return openaiClient;
            openaiClient = new OpenAI({
                baseURL: cfg.config.host,
                apiKey: cfg.config.key,
                timeout: 300000,
                fetch: getOpenAIProxyFetch(getAiChatConfigValue().httpProxy, redisClient.isAIProxyEnabled(cfg.config)),
            });
            return openaiClient;
        };
        const shouldStreamToOutput = typeof outputMessage?.streamTextDelta === "function";
        // 最近一次回复是否含无法解析成工具调用的文本标记（DSML/XML）
        let lastResponseHadUnusableToolMarkup = false;
        const requestChatCompletion = async (params, requestMessages) => {
            const completion = await requestChatCompletionRaw(params, requestMessages);
            const allowToolCalls = Array.isArray(params?.tools) && params.tools.length > 0;
            const { recovered, hadMarkup } = recoverCompletionTextToolCalls(completion, {
                allowToolCalls,
            });
            lastResponseHadUnusableToolMarkup = hadMarkup && recovered === 0 &&
                !completion?.choices?.[0]?.message?.tool_calls?.length;
            if (recovered > 0) {
                log(`模型把工具调用写进了正文，已解析为 ${recovered} 个 tool_calls 继续执行`);
            }
            else if (hadMarkup) {
                log("模型回复含工具调用文本标记，已从可见内容中剥离");
            }
            return completion;
        };
        const requestChatCompletionRaw = async (params, requestMessages) => {
            const { signal } = aiTurn;
            throwIfAITurnAborted(signal);
            const filter = shouldStreamToOutput
                ? createToolMarkupStreamFilter((text) => outputMessage.streamTextDelta(text))
                : null;
            const onTextDelta = filter ? (text) => filter.push(text) : undefined;
            const mode = cfg.config.provider === "gemini"
                ? "gemini"
                : cfg.config.apiMode === "rapi" ? "rapi" : "capi";
            const completion = mode === "gemini"
                ? await requestGeminiCompletion({
                    config: cfg.config, params, signal, stream: shouldStreamToOutput, onTextDelta,
                    httpProxy: getAiChatConfigValue().httpProxy,
                    useProxy: redisClient.isAIProxyEnabled(cfg.config),
                })
                : mode === "rapi"
                    ? await requestRapiCompletion({ client: getOpenAIClient(), params, signal, onTextDelta })
                    : await requestCapiCompletion({
                        client: getOpenAIClient(),
                        params: { ...params, messages: stripRapiMetadata(params.messages || []), stream: shouldStreamToOutput },
                        signal, onTextDelta,
                    });
            throwIfAITurnAborted(signal);
            await filter?.flush();
            if (!completion?.choices?.[0]?.message)
                throw new AIRequestError("invalid");
            // 统计失败不能触发模型重发或吞掉已经生成的回复。
            await recordCapiContextStats(e.guid, cfg.config.model, requestMessages, completion, mode)
                .catch(() => console.warn("记录 AI 上下文用量失败"));
            return completion;
        };
        const systemMessage = {
            role: "system",
            content: `${cfg.systemPrompt}\n性格约束:${cfg.config.systemPrompt}\n\n${cfg.userPermissionPrompt}\n${cfg.botIdentityPrompt}`,
        };
        let messages = redisClient.sanitizeChatMessages([
            systemMessage,
            ...cfg.historyMessages,
            usermessage,
        ]);
        messages = await prepareCapiMessagesForRequest(e.guid, systemMessage, messages, 1);
        messages = redisClient.sanitizeChatMessages(messages);
        const createParams = {
            model: cfg.config.model,
            messages: messages,
        };
        if (cfg.toolConfig.toolSwitch === "1") {
            createParams["tools"] = getTurnTools();
            createParams["tool_choice"] = "auto";
        }
        const deepThoughtReasoning = getDeepThoughtReasoning(cfg);
        Object.assign(createParams, deepThoughtReasoning);
        applyProviderBuiltinTools(createParams, cfg);
        const completion = await requestChatCompletion(createParams, messages);
        throwIfAITurnAborted(aiTurn.signal);
        const aiReplyMessage = completion.choices[0].message;
        const fullContent = getToolCallDisplayContent(aiReplyMessage);
        const toolCalls = normalizeAssistantToolCalls(aiReplyMessage.tool_calls);
        let res = {
            choices: [
                {
                    message: {
                        ...aiReplyMessage,
                        tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
                    },
                },
            ],
        };
        let userMessagePersisted = !isOwnerPrivateEvent(e);
        if (userMessagePersisted)
            await redisClient.addAIChatHistory(e.guid, usermessage);
        // 检查是否有工具调用需要处理
        const toolRounds = turnTools.rounds;
        let textToolMarkupRetried = false;
        const runToolLoop = async () => {
            while (true) {
                throwIfAITurnAborted(aiTurn.signal);
                if (!res.choices[0].message?.tool_calls?.length) {
                    if (lastResponseHadUnusableToolMarkup && !textToolMarkupRetried && !toolRounds.reached) {
                        // 模型把工具调用写成了无法解析的文本标记：不发给用户，提示它用标准调用重试一次
                        textToolMarkupRetried = true;
                        lastResponseHadUnusableToolMarkup = false;
                        log("工具调用文本标记无法解析，提示模型改用标准 tool_calls 重试");
                        const priorText = String(res.choices[0].message?.content || "").trim();
                        if (priorText) {
                            messages.push({ role: "assistant", content: priorText });
                        }
                        messages.push({ role: "system", content: TEXT_TOOL_CALL_RETRY_PROMPT });
                        const retryParams = {
                            model: cfg.config.model,
                            messages,
                        };
                        if (cfg.toolConfig.toolSwitch === "1") {
                            retryParams.tools = getTurnTools();
                            retryParams.tool_choice = "auto";
                        }
                        Object.assign(retryParams, getDeepThoughtReasoning(cfg));
                        applyProviderBuiltinTools(retryParams, cfg);
                        res = await requestChatCompletion(toolRounds.prepareParams(retryParams), messages);
                        toolRounds.finishResponse(res);
                        continue;
                    }
                    const pendingGuidanceMessages = await appendPendingGuidanceMessages(e.guid, e.Platform, messages, turnId, true);
                    if (pendingGuidanceMessages.length === 0) {
                        break;
                    }
                    messages = await prepareCapiMessagesForRequest(e.guid, systemMessage, messages, pendingGuidanceMessages.length);
                    messages = redisClient.sanitizeChatMessages(messages);
                    log("工具调用完成后收到补充引导，继续请求模型：", pendingGuidanceMessages.length);
                    const params = {
                        model: cfg.config.model,
                        messages: messages,
                    };
                    if (cfg.toolConfig.toolSwitch === "1") {
                        params.tools = getTurnTools();
                        params.tool_choice = "auto";
                    }
                    Object.assign(params, getDeepThoughtReasoning(cfg));
                    applyProviderBuiltinTools(params, cfg);
                    res = await requestChatCompletion(toolRounds.prepareParams(params), messages);
                    toolRounds.finishResponse(res);
                    continue;
                }
                const rawResponseMessage = res.choices[0].message;
                const normalizedToolCalls = normalizeAssistantToolCalls(rawResponseMessage?.tool_calls);
                if (normalizedToolCalls.length === 0) {
                    log("工具调用列表无效，跳过本轮工具处理");
                    rawResponseMessage.tool_calls = undefined;
                    continue;
                }
                // 只搜索工具的轮次不计入轮数上限
                const toolRound = toolRounds.record(normalizedToolCalls);
                const responseMessage = {
                    ...rawResponseMessage,
                    role: "assistant",
                    tool_calls: normalizedToolCalls,
                };
                log("AI返回工具调用：", responseMessage.tool_calls.map((call) => toolCallForDisplay(call, false)));
                const toolCallDisplayContent = toolRound === 1
                    ? fullContent
                    : getToolCallDisplayContent(responseMessage);
                if (!isOwnerPrivateEvent(e) && cfg.toolConfig.toolCallContentSwitch === "1" &&
                    toolCallDisplayContent.trim() !== "") {
                    const summary = removePublicIpFromOutput(toolCallDisplayContent, e.IsMaster === true);
                    if (!(await progress.append(summary))) {
                        await sendAIReply(toolCallDisplayContent, cfg, e, message);
                    }
                }
                // 先处理对话
                if (toolRound >= 10 && toolRound % 10 === 0) {
                    const statusText = `AI正在连续调用工具，第 ${toolRound} 轮处理中，请稍等`;
                    if (!(await progress.append(statusText, "status"))) {
                        await sendOutputText(message, statusText, e.IsMaster === true);
                    }
                }
                messages.push(responseMessage);
                log("模型决定调用工具：", responseMessage.tool_calls.map((call) => toolCallForDisplay(call, false)));
                if (cfg.toolConfig.toolPromptSwitch === "1") {
                    const useToolsMessage = responseMessage.tool_calls.map((toolCall) => {
                        return toolCallForDisplay(toolCall, !isOwnerPrivateEvent(e) && cfg.toolConfig.toolPromptArgsSwitch === "1");
                    });
                    const toolPrompt = useToolsMessage.join("\n");
                    if (!(await progress.append(toolPrompt, "tool"))) {
                        const msgId = await sendOutputText(message, toolPrompt, e.IsMaster === true);
                        if (cfg.toolConfig.toolPromptRevokeSwitch === "1") {
                            // 10秒后撤回工具调用提示
                            setTimeout(() => {
                                const messageId = msgId?.[0]?.data?.message_id;
                                if (messageId && typeof message?.delete === "function") {
                                    message.delete({ messageId });
                                }
                            }, 10000);
                        }
                    }
                }
                const toolMessages = [];
                for (const toolCall of responseMessage.tool_calls) {
                    throwIfAITurnAborted(aiTurn.signal);
                    const functionName = toolCall.function.name;
                    const functionArgs = parseToolArguments(toolCall.function.arguments);
                    await redisClient.pushAIToolLoopTool(e.guid, functionName, e.Platform, turnUserID, turnId);
                    try {
                        // DescribeImage 优先使用当前消息中的真实图片地址
                        if (functionName === "DescribeImage" &&
                            functionArgs &&
                            typeof functionArgs === "object") {
                            bindDescribeImageUrl(functionArgs, currentImageUrls, describedCurrentImageUrls);
                            if (!String(functionArgs.guid || "").trim()) {
                                functionArgs.guid = e.guid;
                            }
                        }
                        // GPT 画图只在模型选择传图时进入编辑模式，并校正为本轮真实 URL
                        if (functionName === "GPTGenerateImage" &&
                            functionArgs &&
                            typeof functionArgs === "object" &&
                            String(functionArgs.image_url || "").trim()) {
                            bindDescribeImageUrl(functionArgs, currentImageUrls, generatedCurrentImageUrls);
                        }
                        // 下一条消息订阅只能绑定当前会话和当前发言用户，禁止模型伪造目标
                        if (functionName === "SubscribeNextUserMessage" &&
                            functionArgs &&
                            typeof functionArgs === "object") {
                            functionArgs.guid = e.guid;
                            functionArgs.userID = String(e.UserId || "");
                            functionArgs.platform = e.Platform;
                            functionArgs.isGroup = e.name !== "private.message.create";
                        }
                        if (functionName === "ScheduleAITask" &&
                            functionArgs &&
                            typeof functionArgs === "object") {
                            functionArgs.userID = String(e.UserId || "");
                            functionArgs.platform = e.Platform;
                            functionArgs.spaceId = e.SpaceId;
                            functionArgs.isPrivate = e.name === "private.message.create";
                        }
                        if ((functionName === "RunOpencode" || functionName === "RunCodex") &&
                            functionArgs &&
                            typeof functionArgs === "object") {
                            functionArgs.userID = turnUserID;
                        }
                        // 子agent绑定真实会话与用户：通知目标和结果回传都以真实事件为准
                        if (functionName === "SubAgent" &&
                            functionArgs &&
                            typeof functionArgs === "object") {
                            functionArgs.userID = turnUserID;
                            functionArgs.platform = e.Platform;
                            functionArgs.spaceId = e.SpaceId;
                            functionArgs.messageId = e.MessageId;
                            functionArgs.isPrivate = e.name === "private.message.create";
                        }
                        // 框架指令绑定当前真实事件，并在工具调用期间直接执行。
                        // 捕获到的文字和图片链接会作为本次工具结果返回给 AI。
                        if (functionName === "ExecuteAlemonCommand" &&
                            functionArgs &&
                            typeof functionArgs === "object") {
                            functionArgs.commandExecutor = (command, sendToUser) => executeAlemonCommand(e, command, { sendToUser });
                        }
                        if (functionName === "XianyuGame" &&
                            functionArgs &&
                            typeof functionArgs === "object") {
                            // 覆盖式注入真实会话作用域：模型无法伪造，AI 新建的扫雷对局
                            // 会写入这个作用域，和用户在会话里直接 #扫雷 得到的棋盘一致。
                            functionArgs.session = buildXianyuGameSession(e);
                            functionArgs.progressReporter = async (update) => {
                                const summary = String(update?.summary ?? "").trim();
                                if (!summary)
                                    return false;
                                if (update.final) {
                                    await message.send(update.image
                                        ? format(Text(summary), Image(normalizeProgressImage(update.image)))
                                        : format(Text(summary)));
                                    return true;
                                }
                                if (update.image &&
                                    (await progress.appendImage(summary, update.image))) {
                                    return true;
                                }
                                if (!update.image && (await progress.append(summary, "result"))) {
                                    return true;
                                }
                                await message.send(update.image
                                    ? format(Text(summary), Image(normalizeProgressImage(update.image)))
                                    : format(Text(summary)));
                                return true;
                            };
                        }
                        const functionToCall = availableTools[functionName];
                        let functionResult;
                        if (turnTools.handles(functionName)) {
                            functionResult = await turnTools.runSearchTools(functionArgs);
                        }
                        else if (internalAllowedToolNames &&
                            !internalAllowedToolNames.has(functionName)) {
                            functionResult = {
                                ok: false,
                                error: `当前系统任务不允许调用工具：${functionName}`,
                            };
                        }
                        else if (!functionToCall) {
                            console.error(`未找到函数：${functionName}`);
                            functionResult = {
                                ok: false,
                                error: `未找到函数：${functionName}`,
                            };
                        }
                        else {
                            try {
                                await bindToolCallPermissions(e, functionName, functionArgs);
                                functionResult = await awaitWithAITurnAbort(functionToCall(functionArgs), aiTurn.signal);
                                throwIfAITurnAborted(aiTurn.signal);
                                await redactSavedCredentialContext(functionName, functionArgs, functionResult, [messages, responseMessage, usermessage], redisClient, e.guid);
                                await turnTools.afterToolExecuted(functionName, functionResult);
                            }
                            catch (err) {
                                if (isAITurnAbortError(err, aiTurn.signal)) {
                                    throw err;
                                }
                                console.error(`工具执行失败：${functionName}`, err);
                                functionResult = {
                                    ok: false,
                                    error: err?.message || String(err) || "工具执行失败",
                                };
                            }
                        }
                        throwIfAITurnAborted(aiTurn.signal);
                        if (functionName === "GPTGenerateImage" &&
                            e.Platform !== "scbbs" &&
                            typeof message?.sendToolResult !== "function" &&
                            Array.isArray(functionResult) &&
                            typeof functionResult[0]?.url === "string") {
                            const delivery = await prepareGPTImage(functionResult[0].url, e, cfg.isOpenR18);
                            functionResult = "status" in delivery
                                ? delivery.status
                                : [{ type: "image", url: delivery.url }];
                        }
                        if (typeof message?.sendToolResult === "function") {
                            await message.sendToolResult(functionName, functionResult);
                        }
                        else if (functionName === "GenerateSpeech" ||
                            functionName === "MiniMaxVoice" ||
                            functionName === "DsTtsSpeak") {
                            await sendSpeechToolResult(message, functionResult);
                        }
                        // 只保留 OpenAI 合法字段，避免把 reasoning_content 塞进 tool 消息
                        const toolMessage = buildToolResultMessage(toolCall, functionName, functionResult);
                        messages.push(toolMessage);
                        toolMessages.push(toolMessage);
                        if (isImageUrlToolContent(functionResult)) {
                            const imageMessage = {
                                role: "user",
                                content: functionResult,
                            };
                            messages.push(imageMessage);
                            toolMessages.push(imageMessage);
                        }
                    }
                    finally {
                        await redisClient.popAIToolLoopTool(e.guid, e.Platform, turnUserID, functionName, turnId);
                    }
                }
                await redisClient.addAIChatHistoryBatch(e.guid, [
                    ...(!userMessagePersisted ? [usermessage] : []),
                    responseMessage,
                    ...toolMessages,
                ]);
                userMessagePersisted = true;
                const guidanceMessages = await appendPendingGuidanceMessages(e.guid, e.Platform, messages, turnId);
                if (guidanceMessages.length > 0) {
                    log("工具调用期间收到补充引导：", guidanceMessages.length);
                }
                messages = await prepareCapiMessagesForRequest(e.guid, systemMessage, messages, guidanceMessages.length);
                messages = redisClient.sanitizeChatMessages(messages);
                const params = {
                    model: cfg.config.model,
                    messages: messages,
                };
                if (cfg.toolConfig.toolSwitch === "1") {
                    params.tools = getTurnTools();
                    params.tool_choice = "auto";
                }
                const deepThoughtReasoning = getDeepThoughtReasoning(cfg);
                Object.assign(params, deepThoughtReasoning);
                applyProviderBuiltinTools(params, cfg);
                // log("重新请求AI，参数：", params);
                // 重新请求（达到轮数上限时强制收尾）
                throwIfAITurnAborted(aiTurn.signal);
                res = await requestChatCompletion(toolRounds.prepareParams(params), messages);
                if (toolRounds.finishResponse(res)) {
                    log(`工具调用已达 ${MAX_TOOL_ROUNDS} 轮上限，强制收尾回复`);
                }
            }
        };
        await runToolLoop();
        // 如果没有工具调用，处理最终回复
        let reply = stripTextToolCallMarkup(String(res.choices?.[0]?.message?.content || "")).trim() || `${cfg.botName}:[]`;
        reply = removePublicIpFromOutput(reply, e.IsMaster === true);
        if (e["followupJudgement"] &&
            shouldSuppressFollowupReply(removeThinkContent(reply), cfg.botName)) {
            log("一分钟跟进: AI选择不回复，已丢弃静默标记或括号旁白");
            return;
        }
        if (reply === `${cfg.botName}:[]`) {
            log("AI选择不回复");
            return;
        }
        throwIfAITurnAborted(aiTurn.signal);
        await sendAIReply(reply, cfg, e, message);
        throwIfAITurnAborted(aiTurn.signal);
        if (e.name !== "private.message.create" &&
            e.UserId &&
            String(e.UserId) !== String(e.bot?.user_id || "")) {
            await redisClient.markFollowupWatch(e.guid, String(e.UserId), e.Platform)
                .catch(() => console.warn("AI 回复已发送，记录跟进状态失败"));
        }
        const assistantMessage = res.choices?.[0]?.message;
        if (assistantMessage) {
            try {
                if (!userMessagePersisted)
                    await redisClient.addAIChatHistory(e.guid, usermessage);
                await redisClient.addAIChatHistory(e.guid, {
                    ...assistantMessage,
                    role: "assistant",
                    content: reply,
                });
            }
            catch {
                console.warn("AI 回复已发送，保存聊天记录失败");
            }
        }
        return {
            next: false,
        };
    }
    catch (error) {
        progressStatus = isAITurnAbortError(error, aiTurn.signal)
            ? "interrupted"
            : "failed";
        if (isAITurnAbortError(error, aiTurn.signal)) {
            log(`当前 AI 回复已停止: ${e.guid}`);
            return {
                next: false,
                stopped: true,
            };
        }
        const pending = await redisClient.drainAIGuidanceMessages(e.guid, e.Platform, turnId, "always")
            .catch(() => []);
        const unhandled = pending.filter((item) => item?.capiMessage?.role === "user").length;
        const reason = formatAIError(error) + (unhandled ? `另有 ${unhandled} 条补充消息未处理，请重新发送。` : "");
        console.error("AI 回复失败", reason);
        if (typeof message?.sendAIError === "function")
            await message.sendAIError(reason);
        else
            await sendOutputText(message, reason, e.IsMaster === true);
        return { next: false };
    }
    finally {
        aiTurn.finish();
        await redisClient.releaseAIToolLoop(e.guid, turnUserID, e.Platform, turnId)
            .catch(() => console.error("释放 AI 会话锁失败"));
        await progress.finish(progressStatus);
    }
};

export { CApiReply, enqueueCApiReply, selects };
