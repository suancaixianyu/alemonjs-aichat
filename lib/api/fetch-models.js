import { getOpenAIProxyFetch } from "./openaiProxy.js";
import { resolveGeminiModelsUrl } from "./gemini.js";

// src/api/fetch-models.ts
const DEFAULT_TIMEOUT_MS = 15e3;
const DEFAULT_DISPLAY_LIMIT = 10;
/** OpenAI 列表里常见非对话模型，与 add-ai 过滤规则一致 */
const OPENAI_NON_CHAT_KEYWORDS = [
	"embedding",
	"moderation",
	"whisper",
	"transcribe",
	"tts",
	"realtime",
	"audio",
	"image",
	"dall-e",
	"sora",
	"babbage",
	"davinci"
];
const isOpenAIChatModel = (model) => {
	const id = model.toLowerCase();
	return !OPENAI_NON_CHAT_KEYWORDS.some((value) => id.includes(value));
};
/**
* 规范化 API host：去掉尾部 `/`；若已以 `/v1` 结尾则不再追加 `/v1`。
* modelsPath 默认 `/models`；grok 预设可用 `/language-models`。
*/
const resolveModelsUrl = (host, options) => {
	const base = String(host || "").trim().replace(/\/+$/, "");
	if (!base) return "";
	let path = options?.modelsPath != null ? String(options.modelsPath) : options?.provider === "grok" ? "/language-models" : "/models";
	path = path.trim();
	if (!path) return base;
	if (!path.startsWith("/")) path = `/${path}`;
	if (base.endsWith(path)) return base;
	return `${base}${path}`;
};
/**
* 向 OpenAI 兼容 /models、Gemini /models 或厂商 modelsPath 拉取模型 id 列表。
* 失败抛错；空列表返回 []。
*/
const fetchProviderModels = async (options) => {
	const provider = String(options.provider || "").toLowerCase();
	const url = provider === "gemini" ? resolveGeminiModelsUrl(options.host) : resolveModelsUrl(options.host, {
		provider: options.provider,
		modelsPath: options.modelsPath
	});
	const key = String(options.key || "").trim();
	if (!url || !key) throw new Error("missing host or key");
	const controller = new AbortController();
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const timeout = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await (options.fetchImpl || getOpenAIProxyFetch(options.httpProxy, options.useProxy === true) || fetch)(url, {
			headers: provider === "gemini" ? { "x-goog-api-key": key } : { Authorization: `Bearer ${key}` },
			signal: controller.signal
		});
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		const body = await response.json();
		const source = provider === "grok" || provider === "gemini" ? body.models : body.data;
		const models = (Array.isArray(source) ? source : []).map((item) => {
			const raw = provider === "gemini" && typeof item?.name === "string" ? item.name : typeof item?.id === "string" ? item.id : "";
			const id = provider === "gemini" ? raw.trim().replace(/^models\//, "") : raw.trim();
			if (id && item && "created" in item && typeof item.created === "number") options.createdAt?.set(id, item.created);
			return id;
		}).filter(Boolean).filter((model) => provider !== "openai" || isOpenAIChatModel(model));
		return [...new Set(models)].sort((a, b) => a.localeCompare(b));
	} finally {
		clearTimeout(timeout);
	}
};
const formatModelListMessage = (models, options) => {
	const limit = options?.limit ?? DEFAULT_DISPLAY_LIMIT;
	const title = options?.title ?? "可用模型";
	const total = models.length;
	if (total === 0) return "";
	const pages = Math.ceil(total / limit);
	const page = options?.page ?? 1;
	if (!Number.isInteger(page) || page < 1 || page > pages) return `页码超出范围，请输入 1 到 ${pages}，例如 #模型列表 1`;
	const start = (page - 1) * limit;
	const shown = models.map((model, index) => ({
		model,
		number: index + 1,
		created: options?.createdAt?.get(model) ?? 0
	})).sort((a, b) => b.created - a.created || b.number - a.number).slice(start, start + limit);
	const lines = [
		`${title}：`,
		...shown.map(({ model, number }) => `${number}. ${model}`),
		"",
		`第 ${page}/${pages} 页，共 ${total} 个`
	];
	if (page < pages) lines.push(`下一页：#模型列表 ${page + 1}`);
	return lines.join("\n");
};
const MODEL_LIST_FAIL_TEXT = "获取模型列表失败";
const MODEL_LIST_DISPLAY_LIMIT = DEFAULT_DISPLAY_LIMIT;

export { MODEL_LIST_DISPLAY_LIMIT, MODEL_LIST_FAIL_TEXT, fetchProviderModels, formatModelListMessage, isOpenAIChatModel, resolveModelsUrl };