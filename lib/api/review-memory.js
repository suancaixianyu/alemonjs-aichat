import redisClient from "../config.js";
import { getAiChatConfigValue } from "../config/app.js";
import { memoryInstructions } from "../memory-review.js";
import { requestAIText } from "./ai-text.js";

// src/api/review-memory.ts
const reviewMemory = async (records, guid) => {
	let config = await redisClient.getAIConfig(guid);
	const ready = () => config.model?.trim() && config.key?.trim() && (config.provider === "gemini" || config.host?.trim());
	if (!ready() && guid) config = await redisClient.getAIConfig();
	if (!ready()) throw Error("没有可用的记忆整理模型");
	const timeoutMs = 6e4;
	return requestAIText(config, [{
		role: "system",
		content: memoryInstructions
	}, {
		role: "user",
		content: JSON.stringify(records)
	}], {
		useProxy: await redisClient.isToolProxyEnabled(config),
		httpProxy: getAiChatConfigValue().httpProxy,
		timeoutMs,
		signal: AbortSignal.timeout(timeoutMs)
	});
};

export { reviewMemory };