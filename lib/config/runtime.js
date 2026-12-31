import { getConfigValue } from "alemonjs";

// src/config/runtime.ts
const NAMESPACES = ["alemonjs-aichat", "aiChat"];
const DECLARED_DEFAULTS = {
	runtime_mode: "local",
	transport: "websocket",
	gscore_url: ""
};
/** 从 alemon.config.yaml 读取候选命名空间下的配置值 */
function readConfigValue(key) {
	try {
		const value = getConfigValue();
		if (!value || typeof value !== "object") return void 0;
		for (const namespace of NAMESPACES) {
			const section = value[namespace];
			const raw = section && typeof section === "object" ? section[key] : void 0;
			if (raw !== void 0 && raw !== null) return typeof raw === "string" ? raw : String(raw);
			const top = value[key];
			if (top !== void 0 && top !== null) return typeof top === "string" ? top : String(top);
		}
		return;
	} catch {
		return;
	}
}
function normalizeRuntimeMode(raw) {
	return raw === "external" ? "external" : "local";
}
function normalizeTransport(raw) {
	return raw === "http" ? "http" : "websocket";
}
function resolveValue(key) {
	return readConfigValue(key) ?? DECLARED_DEFAULTS[key];
}
/**
* 读取运行时模式。默认 "local"（插件托管）。
*/
function getRuntimeMode() {
	return normalizeRuntimeMode(resolveValue("runtime_mode"));
}
/**
* 读取消息桥接传输方式。默认 "websocket"。
*/
function getTransport() {
	return normalizeTransport(resolveValue("transport"));
}
/**
* 读取 GsCore HTTP 地址。默认空字符串（未启用外部托管）。
*/
function getGscoreUrl() {
	return (resolveValue("gscore_url") ?? "").trim();
}
/**
* 一次性读取全部引擎级运行时配置。
*/
function getRuntimeConfig() {
	return {
		runtime_mode: getRuntimeMode(),
		transport: getTransport(),
		gscore_url: getGscoreUrl()
	};
}

export { getGscoreUrl, getRuntimeConfig, getRuntimeMode, getTransport };