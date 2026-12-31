import { handleAddAIMessage } from "../response/add-ai/res.js";
import { handleSwitchAIMessage } from "../response/switch-ai/res.js";
import { getSpeechSessionKey, handleSpeechMessage, isSpeechConfigCommand } from "../response/speech/res.js";
import redisClient from "../config.js";
import { commandChildren } from "../routes/commands.js";
import { runInOrder } from "../api/ai-queue.js";
import { claimIncomingMessage, messageReceivedAt } from "../api/incoming-message.js";

// src/middleware/ai-config.ts
const selects = onSelects(["message.create", "private.message.create"]);
/**
* 添加/切换 AI 都是连续会话，必须先于普通 AI 对话消费对应消息。
*/
const handleConfig = async (event) => {
	const text = event.msg;
	if (!await claimIncomingMessage(event)) return true;
	event.__aiMessageClaimed = true;
	const configSessionSuffix = `${event.Platform || "unknown"}:${event.guid}:${event.UserId || "unknown"}`;
	if (isSpeechConfigCommand(event.msg)) await redisClient.redis.del(`ai:add:session:${configSessionSuffix}`, `ai:switch:session:${configSessionSuffix}`);
	else if (/^(#|\/)(?:添加ai|切换(?:ai|配置))(?:\s|$)/i.test(event.msg)) await redisClient.redis.del(getSpeechSessionKey(event));
	if (await handleSpeechMessage(event)) return true;
	const isSwitchCommand = /^[/#]切换(?:ai|配置)(?:\s|$)/i.test(text);
	if (!isSwitchCommand && /^[/#]/.test(text) && commandChildren.some(({ regular }) => regular.test(text))) return false;
	return isSwitchCommand ? await handleSwitchAIMessage(event) : await handleAddAIMessage(event) || await handleSwitchAIMessage(event);
};
var ai_config_default = onMiddleware(selects, async (event, next) => {
	event["__aiReceivedAt"] = messageReceivedAt();
	event["msg"] = String(event.MessageText ?? "").trim();
	event["guid"] = event.ChannelId ?? event.UserId;
	const key = JSON.stringify([
		event.Platform,
		event.guid,
		event.UserId
	]);
	if (await runInOrder(key, () => handleConfig(event))) {
		event["Xianyu"] = false;
		return;
	}
	return next();
});

export { ai_config_default as default };