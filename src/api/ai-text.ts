import OpenAI from "openai";
import type { AIConfig } from "../types";
import { extractTextValue, requestCapiCompletion } from "../response/zreply/capi-request";
import { requestRapiCompletion } from "../response/zreply/rapi";
import { requestGeminiCompletion } from "./gemini";
import { getOpenAIProxyFetch } from "./openaiProxy";

/** 归档、审核、识图和提示词优化只请求文本，不启用聊天工具。 */
export const requestAIText = async (
  config: AIConfig,
  messages: unknown[],
  options: { httpProxy?: string; useProxy: boolean; signal?: AbortSignal; timeoutMs?: number },
) => {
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
