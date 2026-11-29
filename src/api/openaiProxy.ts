import nodeFetch from "node-fetch";
import { Readable } from "node:stream";
import { HttpsProxyAgent } from "https-proxy-agent";

/**
 * 为 OpenAI SDK 创建直连 HTTP(S) 代理的 fetch。
 * 请求仍使用真实 API 地址，仅网络传输经过本地代理，不需要额外转发服务。
 */
export const createOpenAIProxyFetch = (proxyUrl?: string) => {
  const normalized = String(proxyUrl || "").trim();
  if (!normalized) return undefined;

  const agent = new HttpsProxyAgent(normalized);
  return (async (input: any, init: any = {}) => {
    // GoogleGenAI supplies a WHATWG Request object; node-fetch accepts its own
    // Request type, so pass the URL and request options explicitly instead.
    const isRequest =
      input &&
      typeof input === "object" &&
      typeof input.url === "string" &&
      typeof input.method === "string" &&
      input.headers;
    if (!isRequest) {
      return nodeFetch(input, { ...init, agent } as any);
    }

    const requestOptions: any = {
      method: input.method,
      headers: input.headers,
      signal: input.signal,
      redirect: input.redirect,
      ...init,
    };
    if (requestOptions.body === undefined && input.body != null) {
      requestOptions.body =
        typeof input.body.getReader === "function"
          ? Readable.fromWeb(input.body)
          : input.body;
    }

    return nodeFetch(input.url, { ...requestOptions, agent } as any);
  }) as any;
};

/**
 * 为 OpenAI 兼容客户端复用同一代理构造入口。
 * enabled 来自单个 AI 配置的 useProxy，未开启时直连。
 */
export const getOpenAIProxyFetch = (proxyUrl?: string, enabled = false) => {
  if (!enabled) return undefined;
  return createOpenAIProxyFetch(proxyUrl);
};
