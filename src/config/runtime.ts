import { getConfigValue } from 'alemonjs';

const NAMESPACES = ['alemonjs-aichat', 'aiChat'];

type RuntimeMode = 'local' | 'external';
type TransportMode = 'websocket' | 'http';

export type RuntimeConfig = {
  /** 运行时模式：local（插件托管，默认）、external（外部进程托管） */
  runtime_mode: RuntimeMode;
  /** 消息桥接传输方式：websocket（默认）或 http（兼容网关服务） */
  transport: TransportMode;
  /** GsCore HTTP 地址，用于 external 运行时连接外部托管网关 */
  gscore_url: string;
};

const DECLARED_DEFAULTS: RuntimeConfig = {
  runtime_mode: 'local',
  transport: 'websocket',
  gscore_url: ''
};

/** 从 alemon.config.yaml 读取候选命名空间下的配置值 */
function readConfigValue(key: keyof RuntimeConfig): string | undefined {
  try {
    const value = getConfigValue() as Record<string, any>;
    if (!value || typeof value !== 'object') return undefined;
    for (const namespace of NAMESPACES) {
      const section = value[namespace];
      const raw = section && typeof section === 'object' ? section[key] : undefined;
      if (raw !== undefined && raw !== null) {
        return typeof raw === 'string' ? raw : String(raw);
      }
      // 少数场景用户直接放在顶层
      const top = value[key];
      if (top !== undefined && top !== null) {
        return typeof top === 'string' ? top : String(top);
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function normalizeRuntimeMode(raw?: string): RuntimeMode {
  return raw === 'external' ? 'external' : 'local';
}

function normalizeTransport(raw?: string): TransportMode {
  return raw === 'http' ? 'http' : 'websocket';
}

function resolveValue(key: keyof RuntimeConfig): string {
  return readConfigValue(key) ?? DECLARED_DEFAULTS[key];
}

/**
 * 读取运行时模式。默认 "local"（插件托管）。
 */
export function getRuntimeMode(): RuntimeMode {
  return normalizeRuntimeMode(resolveValue('runtime_mode'));
}

/**
 * 读取消息桥接传输方式。默认 "websocket"。
 */
export function getTransport(): TransportMode {
  return normalizeTransport(resolveValue('transport'));
}

/**
 * 读取 GsCore HTTP 地址。默认空字符串（未启用外部托管）。
 */
export function getGscoreUrl(): string {
  return (resolveValue('gscore_url') ?? '').trim();
}

/**
 * 一次性读取全部引擎级运行时配置。
 */
export function getRuntimeConfig(): RuntimeConfig {
  return {
    runtime_mode: getRuntimeMode(),
    transport: getTransport(),
    gscore_url: getGscoreUrl()
  };
}
