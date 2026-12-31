import { requestAIText } from "./ai-text.js";
import redisClient from "../config.js";
import { getAiChatConfigValue } from "../config/app.js";

// src/api/permission-review.ts
/** 审核复用会话的接口和工具代理，不带入聊天人设、历史记录或可执行工具。 */
const requestPermissionReview = async (config, instructions, operation, timeoutMs) => {
	const useProxy = await redisClient.isToolProxyEnabled(config);
	const httpProxy = getAiChatConfigValue().httpProxy;
	const json = (await requestAIText(config, [{
		role: "system",
		content: instructions
	}, {
		role: "user",
		content: JSON.stringify(operation)
	}], {
		useProxy,
		httpProxy,
		signal: AbortSignal.timeout(timeoutMs),
		timeoutMs
	})).match(/\{[\s\S]*\}/)?.[0];
	if (!json) return null;
	try {
		const parsed = JSON.parse(json);
		if (typeof parsed.allowed !== "boolean") return null;
		return {
			allowed: parsed.allowed && parsed.risk !== "blocked",
			risk: [
				"low",
				"medium",
				"high",
				"blocked"
			].includes(parsed.risk) ? parsed.risk : void 0,
			reason: typeof parsed.reason === "string" ? parsed.reason.trim() : ""
		};
	} catch {
		return null;
	}
};

export { requestPermissionReview };