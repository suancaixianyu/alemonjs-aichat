import redisClient from "../../config.js";
import { enqueueCApiReply } from "../zreply/capi.js";
import { buildUserMessage, getChatConfig, passesReplyChance } from "../zreply/getChatConfig.js";
import { toolSessionController } from "../../api/tool-session-controller.js";
import { getLockedAIMessage } from "../../api/ai-lock.js";
import { collectFileMedia } from "../../api/fileMessage.js";
import { getMessageImages, hasForward, isEmptyAtBotMessage } from "../../api/empty-at.js";
import { routeInOrder } from "../../api/ai-queue.js";
import { claimIncomingMessage } from "../../api/incoming-message.js";
import { awaitWithAITurnAbort } from "../../api/ai-turn.js";
import { Mention, Text, useMessage } from "alemonjs";

// src/response/ai-chat/res.ts
const selects = onSelects(["message.create", "private.message.create"]);
const guidancePrefix = "[补充引导] 用户追加了新消息，请结合这条消息调整后续工具调用和最终回复。\n";
const prependGuidancePrefix = (message) => ({
	...message,
	guidance: true,
	content: Array.isArray(message?.content) ? message.content.map((item) => {
		if (item?.type === "text") return {
			...item,
			text: guidancePrefix + item.text
		};
		return item;
	}) : typeof message?.content === "string" ? guidancePrefix + message.content : message?.content
});
const wouldReplyByChance = async (event) => passesReplyChance(event, await redisClient.getProactiveSwitch(event.guid));
/** 先判断是否触发。普通群聊、被忽略的消息和已关闭的对话都不占用聊天额度。 */
const readReplyTrigger = async (event) => {
	const text = String(event.msg || "");
	if (event.UserId == event.bot?.user_id || text.startsWith("/") || text.startsWith("#")) return null;
	if (!text.trim() && !hasForward(event)) {
		if (!((getMessageImages(event).length || event.reply?.message?.length) && await redisClient.getComplexOutput(event.guid) === "1") && (!collectFileMedia(event).length || await redisClient.getFileMessageSwitch(event.guid) === "0")) return null;
	}
	const aiConfig = await redisClient.getAIConfig(event.guid);
	if (!aiConfig?.host?.trim() || !aiConfig.key?.trim() || !aiConfig.model?.trim()) return null;
	const trigger = {
		watched: false,
		subscribed: false
	};
	if (event.name === "private.message.create") return trigger;
	const userID = String(event.UserId || "");
	trigger.watched = await redisClient.isFollowupUserWatched(event.guid, userID, event.Platform);
	if (event.nextUserMessageSubscriptionTriggered) return trigger;
	trigger.subscribed = await redisClient.hasNextUserMessageSubscription(event.guid, userID, event.Platform);
	if (trigger.subscribed) return trigger;
	const atOnly = !event.atBot && event.Platform !== "testone" && await redisClient.getAtTriggerSwitch(event.guid) === "1";
	if (atOnly && await redisClient.matchRegexRule(event.guid, text)) {
		event.regexTriggered = true;
		return trigger;
	}
	if (trigger.watched) {
		event.followupJudgement = true;
		return trigger;
	}
	if (atOnly) return null;
	if (event.atBot) return trigger;
	if (await redisClient.isFollowupWindowActive(event.guid, event.Platform)) {
		if (await wouldReplyByChance(event)) await redisClient.markFollowupWatch(event.guid, userID, event.Platform);
		return null;
	}
	return trigger;
};
const dispatchAIMessage = async (event, message, signal) => {
	const userID = String(event.UserId || "");
	if (!event.__aiMessageClaimed && !await claimIncomingMessage(event)) return;
	if (signal.aborted) return;
	try {
		if (await toolSessionController.handleMessage(event, (text) => message.send(format(Text(text))))) return;
	} catch {
		if (signal.aborted) return;
		await message.send(format(Text("第三方工具处理失败，请检查当前会话和工具服务。")));
		return;
	}
	if (signal.aborted || isEmptyAtBotMessage(event)) return;
	const trigger = await readReplyTrigger(event);
	if (signal.aborted || !trigger) return;
	const active = await redisClient.getAIToolLoopState(event.guid, event.Platform);
	const canAppend = active?.acceptingGuidance && active.turnId && userID && active.userID === userID;
	const direct = event.name === "private.message.create" || event.atBot || event.regexTriggered || trigger.subscribed || event.nextUserMessageSubscriptionTriggered || event.followupJudgement;
	if (!canAppend && !direct && !await wouldReplyByChance(event)) return;
	if (event.IsMaster !== true) {
		const currentAI = await redisClient.getCurrentAI(event.guid);
		if (currentAI && !await redisClient.canUseLockedAI(event.guid, event.name !== "private.message.create", currentAI)) {
			await message.send(format(Text(getLockedAIMessage(currentAI))));
			return;
		}
		if (!trigger.watched) {
			const limit = await redisClient.getChatRateLimit(event.guid);
			if (!await redisClient.checkChatRateLimit(event.guid, userID, limit, 60, event.Platform)) {
				event.rateLimited = true;
				return;
			}
		}
	}
	if (signal.aborted) return;
	if (trigger.subscribed) {
		if (!await redisClient.consumeNextUserMessageSubscription(event.guid, userID, event.Platform)) return;
		event.nextUserMessageSubscriptionTriggered = true;
	}
	if (signal.aborted) return;
	let preparedMessage;
	if (canAppend && active?.turnId) {
		const cfg = await getChatConfig(event);
		if (signal.aborted) return;
		preparedMessage = await awaitWithAITurnAbort(buildUserMessage(event, cfg), signal);
		if (signal.aborted) return;
		const count = await redisClient.addAIGuidanceMessage(event.guid, {
			guidance: true,
			capiMessage: prependGuidancePrefix(preparedMessage),
			createdAt: Date.now(),
			previewText: event.msg || ""
		}, event.Platform, active.turnId, userID);
		if (signal.aborted) return;
		if (count > 0) {
			if (count === 1) await message.send(format(Text("已收到补充消息，会在当前任务中一并处理。")));
			return;
		}
	}
	return { completed: enqueueCApiReply(event, message, {
		triggerChecked: true,
		preparedMessage
	}, async (position) => {
		await message.send(format(Mention(event.UserId), Text(`当前任务正在执行，你的消息已加入队列（第 ${position} 位）。`)));
	}) };
};
var res_default = onResponse(selects, async (event, next) => {
	const [message] = useMessage(event);
	event["Xianyu"] = false;
	try {
		const session = {
			guid: event.guid,
			Platform: event.Platform,
			UserId: event.UserId
		};
		await (await routeInOrder(session, (signal) => dispatchAIMessage(event, message, signal)))?.completed;
	} catch {
		console.error("AI 消息处理失败");
		await message.send(format(Text("当前 AI 消息处理失败，请稍后再试。")));
	}
	return next();
});

export { res_default as default };