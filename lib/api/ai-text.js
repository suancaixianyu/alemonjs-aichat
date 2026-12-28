import OpenAI from 'openai';
import { extractTextValue, requestCapiCompletion } from '../response/zreply/capi-request.js';
import { requestRapiCompletion } from '../response/zreply/rapi.js';
import { requestGeminiCompletion } from './gemini.js';
import { getOpenAIProxyFetch } from './openaiProxy.js';

/** 归档、审核、识图和提示词优化只请求文本，不启用聊天工具。 */
const requestAIText = async (config, messages, options) => {
    const { httpProxy, useProxy, signal, timeoutMs = 300_000 } = options;
    const params = { model: config.model, messages };
    if (config.provider === "gemini") {
        const completion = await requestGeminiCompletion({ config, params, signal, timeoutMs, httpProxy, useProxy });
        return extractTextValue(completion.choices[0].message.content);
    }
    const client = new OpenAI({
        baseURL: config.host,
        apiKey: config.key,
        timeout: timeoutMs,
        fetch: getOpenAIProxyFetch(httpProxy, useProxy),
    });
    const completion = config.apiMode === "rapi"
        ? await requestRapiCompletion({ client, params, signal, timeoutMs })
        : await requestCapiCompletion({ client, params, signal, timeoutMs });
    return extractTextValue(completion.choices[0].message.content);
};

export { requestAIText };
