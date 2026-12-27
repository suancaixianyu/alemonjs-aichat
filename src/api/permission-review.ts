import OpenAI from "openai";
import redisClient from "../config";
import { getAiChatConfigValue } from "../config/app";
import type { AIConfig } from "../types";
import { requestRapiCompletion } from "../response/zreply/rapi";
import { requestGeminiCompletion } from "./gemini";
import { getOpenAIProxyFetch } from "./openaiProxy";

/** 审核复用会话的接口和工具代理，不带入聊天人设、历史记录或可执行工具。 */
export const requestPermissionReview = async (
  config: AIConfig,
  instructions: string,
  operation: Record<string, unknown>,
  timeoutMs: number,
) => {
  const useProxy = await redisClient.isToolProxyEnabled(config);
  const httpProxy = getAiChatConfigValue().httpProxy;
  const signal = AbortSignal.timeout(timeoutMs);
  const params = {
    model: config.model,
    messages: [
      { role: "system" as const, content: instructions },
      { role: "user" as const, content: JSON.stringify(operation) },
    ],
  };
  let content: string | null | undefined;
  if (config.provider === "gemini") {
    const result = await requestGeminiCompletion({ config, params, signal, httpProxy, useProxy });
    content = result.choices[0]?.message?.content;
  } else {
    const client = new OpenAI({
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
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (typeof parsed.allowed !== "boolean") return null;
    return {
      allowed: parsed.allowed && parsed.risk !== "blocked",
      risk: ["low", "medium", "high", "blocked"].includes(parsed.risk) ? parsed.risk : undefined,
      reason: typeof parsed.reason === "string" ? parsed.reason.trim() : "",
    };
  } catch {
    return null;
  }
};
