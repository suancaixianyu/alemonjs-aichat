import { type PublicEventMessageCreate } from "alemonjs";
export interface EventMessageCreate extends PublicEventMessageCreate {
  msg: string;
  user_id: string;
}

export interface AIChatConfig {
  searchApiKey: string;
  localBrowser?: {
    channel?: "chrome" | "msedge";
    executablePath?: string;
    headless?: boolean;
  };
  xaiImgProxy?: string;
  /** OpenAI 等 HTTPS 请求使用的本地 HTTP(S) 代理地址。 */
  httpProxy?: string;
  opencodeServer?: {
    port?: number;
    hostname?: string;
    binary?: string;
  };
  codexTool?: {
    binary?: string;
  };
}

export const AI_PROVIDERS = ["deepseek", "openai", "grok", "gemini", "other"] as const;

export type AIProvider = (typeof AI_PROVIDERS)[number];

export interface AIConfig {
  provider?: AIProvider;
  apiMode?: "capi" | "rapi";
  /** 面向用户展示的配置别名；内部仍通过 provider/name 标识配置。 */
  alias?: string;
  /** 该 AI 配置是否走 aichat.httpProxy。未配置时默认直连。 */
  useProxy?: boolean;
  /** 接收图片时先上传至 R2，默认开启。 */
  imageRelay?: boolean;
  builtinTools?: {
    /** 未配置时按 true 处理，以兼容旧配置。 */
    enabled?: boolean;
    /** 单项开关覆盖；键使用内置工具的规范名称。 */
    overrides?: Record<string, boolean>;
  };
  host: string;
  key: string;
  model: string;
  temperature: number;
  max_tokens: number;
  systemPrompt: string;
}
