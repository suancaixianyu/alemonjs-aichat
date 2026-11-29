import { GoogleGenAI } from "@google/genai";
import type { AIConfig } from "../types";
import { getOpenAIProxyFetch } from "./openaiProxy";

export const DEFAULT_GEMINI_HOST =
  "https://generativelanguage.googleapis.com";
export const DEFAULT_GEMINI_API_VERSION = "v1beta";

export type GeminiEndpointProfile = {
  baseUrl: string;
  apiVersion: string;
};

type GeminiRequestConfig = Pick<AIConfig, "host" | "key" | "model">;

type GeminiRequestOptions = {
  config: GeminiRequestConfig;
  params: any;
  signal: AbortSignal;
  stream?: boolean;
  onTextDelta?: (delta: string) => Promise<void> | void;
  httpProxy?: string;
  useProxy?: boolean;
  /** 测试注入用；不传时按 config 创建官方 SDK 客户端。 */
  client?: any;
};

const trimTrailingSlash = (value: string) => value.replace(/\/+$/, "");

/**
 * 将用户填写的 Gemini host 归一化为 SDK 需要的 baseUrl + apiVersion。
 * 支持官方地址、带版本地址、完整 interactions 端点和自定义反代。
 */
export const resolveGeminiEndpointProfile = (
  host: string,
): GeminiEndpointProfile => {
  const raw = String(host || "").trim() || DEFAULT_GEMINI_HOST;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Gemini host 不是有效的 HTTP(S) 地址");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Gemini host 仅支持 HTTP(S) 地址");
  }

  const pathname = trimTrailingSlash(url.pathname);
  let basePath = pathname;
  let apiVersion = DEFAULT_GEMINI_API_VERSION;

  const interactionMatch = pathname.match(
    /^(.*)\/(v1(?:alpha|beta)?)\/interactions$/i,
  );
  if (interactionMatch) {
    basePath = interactionMatch[1] || "";
    apiVersion = interactionMatch[2].toLowerCase();
  } else if (/\/interactions$/i.test(pathname)) {
    // 自定义完整端点，例如 https://proxy.example/gemini/interactions
    basePath = pathname.replace(/\/interactions$/i, "");
    apiVersion = "";
  } else {
    const versionMatch = pathname.match(/^(.*)\/(v1(?:alpha|beta)?)$/i);
    if (versionMatch) {
      basePath = versionMatch[1] || "";
      apiVersion = versionMatch[2].toLowerCase();
    }
  }

  const baseUrl = trimTrailingSlash(`${url.origin}${basePath}`);
  return {
    baseUrl: baseUrl || url.origin,
    apiVersion,
  };
};

export const resolveGeminiModelsUrl = (host: string): string => {
  const profile = resolveGeminiEndpointProfile(host);
  const versionPath = profile.apiVersion ? `/${profile.apiVersion}` : "";
  return `${profile.baseUrl}${versionPath}/models`;
};

const isRecord = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const textFromContent = (content: any): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) {
    if (!isRecord(content)) return "";
    return String(content.text ?? content.content ?? "");
  }
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!isRecord(part)) return "";
      if (
        part.type === "text" ||
        part.type === "input_text" ||
        part.type === "output_text" ||
        !part.type
      ) {
        return String(part.text ?? part.content ?? "");
      }
      return "";
    })
    .filter(Boolean)
    .join("\n");
};

const imageUrlFromPart = (part: any): string => {
  if (!isRecord(part)) return "";
  if (part.type !== "image_url" && part.type !== "input_image" && part.type !== "image") {
    return "";
  }
  const candidate =
    typeof part.image_url === "string"
      ? part.image_url
      : part.image_url?.url ?? part.url ?? part.uri;
  return typeof candidate === "string" ? candidate.trim() : "";
};

const parseDataImage = (url: string) => {
  const match = /^data:([^;,]+);base64,([\s\S]+)$/i.exec(url);
  if (!match) return null;
  return {
    mimeType: match[1],
    data: match[2],
  };
};

const toGeminiImageContent = (url: string) => {
  const parsedData = parseDataImage(url);
  if (parsedData) {
    return {
      type: "image",
      mime_type: parsedData.mimeType,
      data: parsedData.data,
    };
  }
  return {
    type: "image",
    uri: url,
  };
};

/** 将项目内部的 OpenAI 多模态 content 转成 Interactions 内容块。 */
export const convertCapiContentToGemini = (content: any): any[] => {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) {
    const text = textFromContent(content);
    return text ? [{ type: "text", text }] : [];
  }

  return content.flatMap((part) => {
    if (typeof part === "string") {
      return part ? [{ type: "text", text: part }] : [];
    }
    if (!isRecord(part)) return [];

    const imageUrl = imageUrlFromPart(part);
    if (imageUrl) return [toGeminiImageContent(imageUrl)];

    if (
      part.type === "text" ||
      part.type === "input_text" ||
      part.type === "output_text" ||
      !part.type
    ) {
      const text = String(part.text ?? part.content ?? "");
      return text ? [{ type: "text", text }] : [];
    }
    return [];
  });
};

const parseToolResult = (content: any) => {
  if (typeof content !== "string") return content ?? "";
  const trimmed = content.trim();
  if (!trimmed) return "";
  try {
    return JSON.parse(trimmed);
  } catch {
    return content;
  }
};

/** 将现有 CAPI 消息历史转换为 Interactions 的无状态 input steps。 */
export const convertCapiMessagesToGeminiInput = (messages: any[]) => {
  const systemInstructions: string[] = [];
  const input: any[] = [];

  for (const message of Array.isArray(messages) ? messages : []) {
    if (!isRecord(message)) continue;
    const role = String(message.role || "");

    if (role === "system" || role === "developer") {
      const text = textFromContent(message.content);
      if (text) systemInstructions.push(text);
      continue;
    }

    if (role === "tool") {
      const callId = String(message.tool_call_id || "").trim();
      if (!callId) continue;
      const result = parseToolResult(message.content);
      input.push({
        type: "function_result",
        call_id: callId,
        name: String(message.name || "").trim() || undefined,
        result,
        is_error: isRecord(result) && result.is_error === true ? true : undefined,
      });
      continue;
    }

    if (role !== "user" && role !== "assistant") continue;

    if (role === "assistant" && Array.isArray(message._geminiOutput)) {
      input.push(
        ...message._geminiOutput.filter(
          (step: any) => step && step.type !== "user_input",
        ),
      );
      continue;
    }

    const content = convertCapiContentToGemini(message.content);
    if (role === "user") {
      if (content.length > 0) {
        input.push({ type: "user_input", content });
      }
      continue;
    }

    const assistantText = content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
    if (assistantText) {
      input.push({
        type: "model_output",
        content: [{ type: "text", text: assistantText }],
      });
    }

    if (Array.isArray(message.tool_calls)) {
      for (const toolCall of message.tool_calls) {
        const id = String(toolCall?.id || "").trim();
        const name = String(toolCall?.function?.name || "").trim();
        if (!id || !name) continue;
        let args = toolCall.function?.arguments ?? {};
        if (typeof args === "string") {
          try {
            args = JSON.parse(args);
          } catch {
            args = {};
          }
        }
        input.push({
          type: "function_call",
          id,
          name,
          arguments: args && typeof args === "object" ? args : {},
        });
      }
    }
  }

  return {
    systemInstruction: systemInstructions.join("\n\n"),
    input,
  };
};

/** 将 OpenAI 风格函数工具声明转换为 Interactions tools。 */
export const convertCapiToolsToGemini = (tools: any[] | undefined) => {
  if (!Array.isArray(tools)) return [];
  return tools.flatMap((tool) => {
    const definition = tool?.function;
    if (tool?.type !== "function" || !definition?.name) return [];
    return [
      {
        type: "function",
        name: String(definition.name),
        description: definition.description
          ? String(definition.description)
          : undefined,
        parameters: definition.parameters ?? {},
      },
    ];
  });
};

const convertBuiltinToolsToGemini = (tools: any[] | undefined) => {
  if (!Array.isArray(tools)) return [];
  return tools.flatMap((tool) => {
    const type = String(tool?.type || "").trim().toLowerCase();
    if (type === "web_search" || type === "google_search") {
      return [{ type: "google_search" }];
    }
    return [];
  });
};

export const buildGeminiRequest = (params: any) => {
  const converted = convertCapiMessagesToGeminiInput(params?.messages || []);
  const tools = [
    ...convertCapiToolsToGemini(params?.tools),
    ...convertBuiltinToolsToGemini(params?.builtinTools),
  ];
  const uniqueTools = tools.filter(
    (tool, index, list) =>
      list.findIndex((candidate) => candidate.type === tool.type && candidate.name === tool.name) ===
      index,
  );

  const generationConfig: Record<string, any> = {};
  if (typeof params?.temperature === "number") {
    generationConfig.temperature = params.temperature;
  }
  if (typeof params?.max_tokens === "number") {
    generationConfig.max_output_tokens = params.max_tokens;
  }
  if (typeof params?.thinking_level === "string" && params.thinking_level) {
    generationConfig.thinking_level = params.thinking_level;
  }

  return {
    model: String(params?.model || ""),
    input: converted.input,
    system_instruction: converted.systemInstruction || undefined,
    tools: uniqueTools.length > 0 ? uniqueTools : undefined,
    generation_config:
      Object.keys(generationConfig).length > 0 ? generationConfig : undefined,
    store: false,
  };
};

const stepText = (step: any): string => {
  if (!isRecord(step)) return "";
  const content = Array.isArray(step.content)
    ? step.content
    : Array.isArray(step.summary)
      ? step.summary
      : [];
  return content
    .filter((part: any) => part?.type === "text" && typeof part.text === "string")
    .map((part: any) => part.text)
    .join("");
};

const toCapiUsage = (usage: any) => {
  if (!isRecord(usage)) return undefined;
  const promptTokens =
    typeof usage.total_input_tokens === "number"
      ? usage.total_input_tokens
      : undefined;
  const completionTokens =
    typeof usage.total_output_tokens === "number"
      ? usage.total_output_tokens
      : undefined;
  const totalTokens =
    typeof usage.total_tokens === "number" ? usage.total_tokens : undefined;
  const cachedTokens =
    typeof usage.total_cached_tokens === "number"
      ? usage.total_cached_tokens
      : undefined;
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: totalTokens,
    prompt_tokens_details: cachedTokens === undefined
      ? undefined
      : { cached_tokens: cachedTokens },
    input_tokens: promptTokens,
    output_tokens: completionTokens,
  };
};

/** 把 Interactions 结果归一化为现有工具循环使用的 CAPI 响应结构。 */
export const convertGeminiInteractionToCapi = (interaction: any) => {
  const steps = Array.isArray(interaction?.steps) ? interaction.steps : [];
  const modelText = steps
    .filter((step: any) => step?.type === "model_output")
    .map((step: any) => stepText(step))
    .join("");
  const thoughtText = steps
    .filter((step: any) => step?.type === "thought")
    .map((step: any) => stepText(step))
    .join("\n");
  const toolCalls = steps
    .filter((step: any) => step?.type === "function_call" && step?.name)
    .map((step: any, index: number) => ({
      id: String(step.id || `call_gemini_${Date.now()}_${index}`),
      type: "function",
      function: {
        name: String(step.name),
        arguments:
          typeof step.arguments === "string"
            ? step.arguments
            : JSON.stringify(step.arguments ?? {}),
      },
    }));

  return {
    id: interaction?.id,
    object: "chat.completion",
    model: interaction?.model,
    created: interaction?.created,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: modelText || null,
          reasoning_content: thoughtText || undefined,
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
          _geminiOutput: steps,
        },
        finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop",
      },
    ],
    usage: toCapiUsage(interaction?.usage),
  };
};

const cloneStep = (step: any) => {
  if (!isRecord(step)) return null;
  return JSON.parse(JSON.stringify(step));
};

const finalizeStreamSteps = (steps: Map<number, any>) =>
  [...steps.entries()]
    .sort(([left], [right]) => left - right)
    .flatMap(([, value]) => {
      if (!value) return [];
      const { __argumentsText, __sawArgumentsDelta, ...step } = value;
      if (step.type === "function_call" && __argumentsText) {
        try {
          step.arguments = JSON.parse(__argumentsText);
        } catch {
          // 流式参数不完整时保留 step.start 中已有的对象。
        }
      }
      return [step];
    });

const ensureStreamStep = (steps: Map<number, any>, index: number, delta: any) => {
  if (steps.has(index)) return steps.get(index);
  const type = delta?.type === "arguments_delta" ? "function_call" : "model_output";
  const step =
    type === "model_output"
      ? { type: "model_output", content: [] }
      : { type: "function_call", id: "", name: "", arguments: {} };
  steps.set(index, step);
  return step;
};

const GEMINI_CONNECTION_RETRIES = 2;

const isGeminiConnectionError = (error: any, seen = new Set<any>()): boolean => {
  if (!error || seen.has(error)) return false;
  seen.add(error);

  const name = String(error.name || "");
  const message = String(error.message || error);
  if (
    /(?:^connectionerror$|connecttimeouterror)/i.test(name) ||
    /(?:fetch failed|connecttimeout|econnreset|econnrefused|enotfound|etimedout|networkerror)/i.test(
      message,
    )
  ) {
    return true;
  }

  return isGeminiConnectionError(error.cause, seen);
};

const waitBeforeGeminiRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason || new Error("Gemini 请求已取消"));
      return;
    }
    const timeout = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, 1_000 * attempt);
    const onAbort = () => {
      clearTimeout(timeout);
      reject(signal.reason || new Error("Gemini 请求已取消"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });

const withGeminiConnectionRetry = async <T>(
  request: () => Promise<T>,
  signal: AbortSignal,
): Promise<T> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await request();
    } catch (error) {
      if (
        signal.aborted ||
        attempt >= GEMINI_CONNECTION_RETRIES ||
        !isGeminiConnectionError(error)
      ) {
        if (isGeminiConnectionError(error) && !signal.aborted) {
          throw new Error(
            "Gemini 连接失败。请检查服务器到 Gemini API 的网络，或在 AI 配置中启用代理并设置可用的 HTTP 代理。",
            { cause: error },
          );
        }
        throw error;
      }
      await waitBeforeGeminiRetry(attempt + 1, signal);
    }
  }
};

const streamGeminiInteraction = async (
  client: any,
  body: any,
  signal: AbortSignal,
  onTextDelta?: (delta: string) => Promise<void> | void,
) => {
  const stream = await withGeminiConnectionRetry(
    () => client.interactions.create({ ...body, stream: true }, { signal }),
    signal,
  );
  const steps = new Map<number, any>();
  let completedInteraction: any = null;

  for await (const event of stream) {
    if (event?.event_type === "error") {
      throw new Error(event.error?.message || "Gemini Interactions 流式请求失败");
    }

    if (event?.event_type === "step.start" && Number.isInteger(event.index)) {
      const step = cloneStep(event.step);
      if (step) steps.set(event.index, step);
      continue;
    }

    if (event?.event_type === "step.delta" && Number.isInteger(event.index)) {
      const delta = event.delta;
      const step = ensureStreamStep(steps, event.index, delta);

      if (delta?.type === "text" && typeof delta.text === "string") {
        if (!Array.isArray(step.content)) step.content = [];
        if (step.content.length === 0) {
          step.content.push({ type: "text", text: "" });
        }
        step.content[0].text = String(step.content[0].text || "") + delta.text;
        await onTextDelta?.(delta.text);
      } else if (
        delta?.type === "arguments_delta" &&
        typeof delta.arguments === "string"
      ) {
        step.__sawArgumentsDelta = true;
        step.__argumentsText = String(step.__argumentsText || "") + delta.arguments;
      } else if (
        delta?.type === "thought_summary" &&
        delta.content?.type === "text"
      ) {
        if (!Array.isArray(step.summary)) step.summary = [];
        step.summary.push({
          type: "text",
          text: String(delta.content.text || ""),
        });
      } else if (
        delta?.type === "thought_signature" &&
        typeof delta.signature === "string"
      ) {
        step.signature = delta.signature;
      }
      continue;
    }

    if (event?.event_type === "interaction.completed") {
      completedInteraction = event.interaction || null;
    }
  }

  const streamedSteps = finalizeStreamSteps(steps);
  const interaction =
    completedInteraction && Array.isArray(completedInteraction.steps)
      ? completedInteraction
      : {
          ...(completedInteraction || {}),
          steps: streamedSteps,
        };
  if (!Array.isArray(interaction.steps)) interaction.steps = streamedSteps;
  return convertGeminiInteractionToCapi(interaction);
};

const createGeminiClient = (
  config: GeminiRequestConfig,
  httpProxy?: string,
  useProxy?: boolean,
) => {
  const profile = resolveGeminiEndpointProfile(config.host);
  const httpOptions: Record<string, any> = {
    baseUrl: profile.baseUrl,
    timeout: 300_000,
  };
  const proxyFetch = getOpenAIProxyFetch(httpProxy, useProxy === true);
  if (proxyFetch) httpOptions.fetch = proxyFetch;

  return new GoogleGenAI({
    apiKey: config.key,
    apiVersion: profile.apiVersion,
    httpOptions,
  } as any);
};

/** 独立 Gemini Interactions 适配入口，对上层维持 CAPI 兼容返回值。 */
export const requestGeminiCompletion = async ({
  config,
  params,
  signal,
  stream = false,
  onTextDelta,
  httpProxy,
  useProxy,
  client,
}: GeminiRequestOptions) => {
  const geminiClient =
    client || createGeminiClient(config, httpProxy, useProxy === true);
  const body = buildGeminiRequest(params);

  if (stream) {
    return streamGeminiInteraction(geminiClient, body, signal, onTextDelta);
  }

  const interaction = await withGeminiConnectionRetry(
    () => geminiClient.interactions.create(body, { signal }),
    signal,
  );
  return convertGeminiInteractionToCapi(interaction);
};
