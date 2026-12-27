import OpenAi from 'openai';
import redisClient from '../config.js';
import { getAiChatConfigValue } from '../config/app.js';
import { requestRapiCompletion } from '../response/zreply/rapi.js';
import { requestGeminiCompletion } from './gemini.js';
import { getOpenAIProxyFetch } from './openaiProxy.js';

/** 审核复用会话的接口和工具代理，不带入聊天人设、历史记录或可执行工具。 */
const requestPermissionReview = async (config, instructions, operation, timeoutMs) => {
    const useProxy = await redisClient.isToolProxyEnabled(config);
    const httpProxy = getAiChatConfigValue().httpProxy;
    const signal = AbortSignal.timeout(timeoutMs);
    const params = {
        model: config.model,
        messages: [
            { role: "system", content: instructions },
            { role: "user", content: JSON.stringify(operation) },
        ],
    };
    let content;
    if (config.provider === "gemini") {
        const result = await requestGeminiCompletion({ config, params, signal, httpProxy, useProxy });
        content = result.choices[0]?.message?.content;
    }
    else {
        const client = new OpenAi({
            baseURL: config.host,
            apiKey: config.key,
            timeout: timeoutMs,
            fetch: getOpenAIProxyFetch(httpProxy, useProxy),
        });
        const result = config.apiMode === "rapi"
            ? await requestRapiCompletion({ client, params, signal })
            : await client.chat.completions.create(params, { signal });
        content = result.choices[0]?.message?.content;
    }
    const json = content?.match(/\{[\s\S]*\}/)?.[0];
    if (!json)
        return null;
    try {
        const parsed = JSON.parse(json);
        if (typeof parsed.allowed !== "boolean")
            return null;
        return {
            allowed: parsed.allowed && parsed.risk !== "blocked",
            risk: ["low", "medium", "high", "blocked"].includes(parsed.risk) ? parsed.risk : undefined,
            reason: typeof parsed.reason === "string" ? parsed.reason.trim() : "",
        };
    }
    catch {
        return null;
    }
};

export { requestPermissionReview };
