import { getConfigValue } from "alemonjs";

// src/config/app.ts
const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const mergeConfig = (legacy, current) => {
	const merged = { ...legacy };
	for (const [key, value] of Object.entries(current)) merged[key] = isRecord(merged[key]) && isRecord(value) ? mergeConfig(merged[key], value) : value;
	return merged;
};
/**
* 读取 AI Chat 配置。
*
* AlemonX 按当前 npm 包名写入 `alemonjs-aichat:`；旧版项目使用
* `aichat:` / `aiChat:`。合并这些命名空间可让工作台配置生效，同时保留
* 现有配置文件兼容性。
*/
const getAiChatConfigValue = () => {
	const root = getConfigValue();
	if (!isRecord(root)) return {};
	const topLevel = Object.fromEntries([
		"searchApiKey",
		"ai",
		"xaiImgProxy",
		"httpProxy",
		"baidu",
		"skills_dir",
		"opencodeServer",
		"codexTool",
		"localBrowser"
	].filter((key) => root[key] !== void 0).map((key) => [key, root[key]]));
	const legacyLowercase = isRecord(root.aichat) ? root.aichat : {};
	const legacy = isRecord(root.aiChat) ? root.aiChat : {};
	const current = isRecord(root["alemonjs-aichat"]) ? root["alemonjs-aichat"] : {};
	return mergeConfig(mergeConfig(mergeConfig(topLevel, legacyLowercase), legacy), current);
};
/** 返回 AlemonX 中声明的单个 AI；配置不完整时不加入可用列表。 */
const getDeclaredAIConfig = () => {
	const ai = getAiChatConfigValue().ai;
	if (!isRecord(ai)) return null;
	const config = {
		name: String(ai.name || "").trim(),
		host: String(ai.host || "").trim(),
		key: String(ai.key || "").trim(),
		model: String(ai.model || "").trim()
	};
	return Object.values(config).every(Boolean) ? config : null;
};

export { getAiChatConfigValue, getDeclaredAIConfig };