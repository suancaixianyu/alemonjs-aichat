import { formatAIError, parseToolArguments } from "../../api/ai-request.js";
import { normalizeAssistantToolCalls, requestCapiCompletion } from "./capi-request.js";
import { appendForwards } from "./forward.js";
import { extractTextToolCalls, recoverCompletionTextToolCalls, stripTextToolCallMarkup } from "./text-tool-calls.js";
import { emojiMap } from "../../emoji.js";
import { uploadImageToR2 } from "../../s3.js";
import { isImageUrlToolContent } from "../../api/image-url-tool.js";
import { sendSpeechToolResult } from "../../api/speech.js";
import { getOpenAIProxyFetch } from "../../api/openaiProxy.js";
import { getAiChatConfigValue } from "../../config/app.js";
import { getGroupTimeString, getMessageTimeString } from "../../api/format.js";
import { availableTools, bindToolCallPermissions, removePublicIpFromOutput, tools } from "../../api/aitools.js";
import { loadSkills } from "../../api/loadSkill.js";
import redisClient from "../../config.js";
import { extractFilesFromReplySegments, formatFileBlock, resolveFileContent } from "../../api/fileMessage.js";
import _lvy_asset_3_default from "../../_virtual/_lvy-asset_3.js";
import { buildXianyuGameSession } from "../../api/xianyu-game.js";
import { isNonVisionModel, passesReplyChance } from "./getChatConfig.js";
import { annotatePermissionBoundary, buildUserPermissionPrompt } from "../../api/user-permission.js";
import { toolSessionController } from "../../api/tool-session-controller.js";
import { isEmptyAtBotMessage } from "../../api/empty-at.js";
import { MAX_TOOL_ROUNDS, TOOL_SEARCH_USAGE_PROMPT, createTurnToolState } from "../../api/tool-search.js";
import { isOwnerPrivateEvent, redactSavedCredentialContext, toolCallForDisplay } from "../../api/owner-private.js";
import { Audio, ImageFile, ImageURL, Mention, Text, useMessage } from "alemonjs";
import OpenAI from "openai";
import { log } from "console";

// src/response/zreply/res.ts
const value = getAiChatConfigValue();
const selects = onSelects(["message.create", "private.message.create"]);
var res_default = onResponse(selects, async (e, next) => {
	console.log("e.UserId", e.UserId, e.bot);
	if (e.msg.startsWith("/") || e.msg.startsWith("#") || e.UserId == e.bot.user_id) {
		next();
		return;
	}
	const config = await redisClient.getAIConfig(e.guid);
	const complexOutputIsOpen = await redisClient.getComplexOutput(e.guid);
	const affectionIsOpen = await redisClient.getAffectionSwitch(e.guid);
	const isOpenR18 = await redisClient.getR18Switch(e.guid);
	const proactiveSwitch = await redisClient.getProactiveSwitch(e.guid);
	const deepThoughtSwitch = await redisClient.getDeepThoughtSwitch(e.guid);
	const fileMessageSwitch = await redisClient.getFileMessageSwitch(e.guid);
	console.log("isOpenR18", isOpenR18, "proactiveSwitch", proactiveSwitch, "deepThoughtSwitch", deepThoughtSwitch);
	const skills = loadSkills();
	const relevantMemoryContext = await redisClient.getRelevantMemoryContext(e.guid, String(e.UserId || ""), e.msg || "", 3);
	const [message] = useMessage(e);
	const historyMessages = await redisClient.getAIChatHistory(e.guid);
	const affections = await redisClient.getAffectionLevelAll(e.guid);
	const imgs = [];
	let rawMessage = e.value.raw_message || e.raw_message || e.msg;
	const isFileNoticeEvent = e.tag === "NOTICE_GROUP_UPLOAD" || e.tag === "NOTICE_OFFLINE_FILE";
	const fileItems = fileMessageSwitch === "1" ? [...e.MessageMedia || [], ...extractFilesFromReplySegments(e.reply?.message)].filter((item) => [
		"file",
		"audio",
		"video"
	].includes(String(item.Type))) : [];
	const botName = e.bot.nickname || "小咸鱼";
	const userPermissionPrompt = buildUserPermissionPrompt({
		isMaster: e.IsMaster === true,
		isAdmin: e.isAdmin === true,
		isPrivate: e.name === "private.message.create" || e.Name === "private.message.create",
		agentEnabled: await redisClient.getAgentSwitch(e.guid) === "1",
		opencodeActive: await toolSessionController.getCurrentTool(e.guid) === "opencode",
		opencodePermission: await toolSessionController.getPermission(e.guid)
	});
	const systemPrompt = `
# AI助手回复规范
请严格按照以下规范进行回复, 不要添加任何不必要的内容, 也不要删除或修改规范中的任何内容, 以确保回复能够被正确解析和处理

## 技能
在遇到用户需要执行特定操作时,先获取对应的技能,如果有可用技能,获取该技能,并严格按照技能文档要求的格式调用, 不要添加任何多余的内容, 也不要删除或修改规范中的任何内容, 以确保技能能够被正确解析和处理
当没有技能可以应对需求时, 就自行挑选合适的工具函数来完成用户的需求
${TOOL_SEARCH_USAGE_PROMPT}
如果用户在继续之前的话题、问你记不记得、提到上次/刚才/之前聊过的内容，先参考系统自动检索到的相关记忆；如果还不够，再调用 MemoryOperation，优先使用 chatHistory 的 search:关键词 或 guid:id 补充历史上下文

调用执行脚本类型的工具时, 务必确保脚本安全, 不得执行对服务器有伤害的脚本
${userPermissionPrompt}
---
技能列表:
${skills.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n")}
---

## 关于回复格式:
### 用户发言
- 格式: [私聊]用户昵称(用户id)(发送时间):消息内容
当场景为私聊时, 用户昵称前方会出现[私聊]标识
### 你的回复格式
格式:
${botName}:消息内容

消息叠加:
你可以使用多个叠加, 来模拟发送多条消息, 让聊天显得更真实, 例如:
${botName}:早上好
${botName}:吃过早饭了吗

${complexOutputIsOpen === "1" ? `
发送图片:
你可以使用<img=图片链接>的方式来发送图片, 允许发送多张图, 例如:
${botName}:画好了<img=https://example.com/landmarks.jpg>
支持发送网络图片和相对路径图片, 例如:
${botName}:这是本地图片<img=./localimage.jpg>
${botName}:这是网络图片<img=https://example.com/image.jpg>
注意: 如果有用户问你能不能看动图时, 你要回答只能看到第一帧

发送网络音频:
你可以使用<audio=网络音频链接>的方式来发送语音/音频, 例如:
${botName}:听这段<audio=https://example.com/voice.mp3>
` : ""}

${fileMessageSwitch === "1" ? `
文件消息:
用户发送文件时, 消息中会包含 [文件] 文件名 (大小) 与下载链接, 文本类文件会附带文件内容
对于附带内容的文件, 直接阅读内容并回答; 对于只有下载链接的文件, 如需读取内容可调用 ReadRemoteFile 工具按链接获取
用户上传文件后, 可以自然地评价或讨论这个文件, 不需要复述下载链接
` : ""}

${isOpenR18 === "1" ? "" : `
R18内容:
当用户发送的消息中包含敏感词时, 提醒用户注意言辞, 并且不回答用户的问题, 务必遵守国家法律法规
`}

${affectionIsOpen === "1" && complexOutputIsOpen === "1" ? `好感度系统:
好感度主要影响回复该用户的语气, 对低好感度的用户破口大骂, 对高好感度的用户温柔以待
例如增加:
${botName}:主人你对我真好<好感+1>
例如减少:
${botName}:滚一边去吧,傻b<好感-2>

其他情况, 例如指定修改对某个用户的好感:
${botName}:原来ta是这样的人, 人家以后再也不理ta了<用户昵称好感-1>
假设对方昵称为'哈基米':
${botName}:原来ta是这样的人, 人家以后再也不理ta了<哈基米好感-1>` : ""}

拒绝回复:
在讨论中如果你觉得不适合回复或觉得与你无关又或者不感兴趣, 可以直接回复"[]"来拒绝本次回复, 例如:
${botName}:[]

基础状态信息:
这里的信息会实时变化,根据需要进行获取使用
当前群时间:${getGroupTimeString()}
当前群号:${e.guid}
当前群名称:${e.GroupName || "无"}
当前聊天平台:${e.Platform}
当前框架:alemonjs
${e.ClientError ? `当前错误信息:${e.ClientError}` : ""}
`;
	if (config.host.trim() === "" || config.key.trim() === "" || config.model.trim() === "") return;
	if (!isOwnerPrivateEvent(e)) console.log("e.reply", e.reply);
	if (e.UserId == e.bot.user_id) {
		next();
		return;
	}
	if (isEmptyAtBotMessage(e)) {
		next();
		return;
	}
	if (e["regexTriggered"]) console.log("正则规则匹配, 直接触发AI回复");
	else if (fileItems.length > 0 || isFileNoticeEvent) console.log("文件消息, 直接触发AI回复");
	else if (!passesReplyChance(e, proactiveSwitch)) {
		next();
		return;
	}
	if (complexOutputIsOpen === "1") {
		if (e.reply) {
			const replyImages = e.reply.message.filter((item) => item.type === "image").map((item) => item.data.url);
			imgs.push(...replyImages);
			const replyAt = e.reply.message.filter((item) => item.type === "at").map((item) => item.data);
			const replyContent = e.reply.message.filter((item) => item.type === "text").map((item) => item.data.text).join("");
			if (replyAt.length > 0) for (const atItem of replyAt) {
				const qq = atItem.qq;
				const nickname = atItem.nickname || "未知昵称";
				const cqAt = `[CQ:at,qq=${qq}]`;
				rawMessage = rawMessage.replace(cqAt, `@${nickname}`);
			}
			rawMessage = rawMessage.replace(/\[CQ:image,[^\]]+\]/g, "[图片]");
			rawMessage = `[回复:${replyContent}]
` + rawMessage;
		}
		if (e.img && e.img.length > 0) {
			console.log("有图片");
			for (const imgUrl of e.img) imgs.push(imgUrl);
		}
	}
	rawMessage = await appendForwards(e, rawMessage, imgs, complexOutputIsOpen === "1");
	let fileBlocks = "";
	if (fileItems.length > 0) {
		console.log("有文件消息", fileItems.length, "个");
		const resolvedFiles = (await Promise.all(fileItems.map((item) => resolveFileContent(item, e, config.imageRelay)))).filter((file) => file !== null);
		for (const file of resolvedFiles) if (file.kind === "image" && file.url) imgs.push(file.url);
		fileBlocks = resolvedFiles.map(formatFileBlock).join("\n\n");
	}
	console.log("开始回复");
	const validImageUrls = (await Promise.all(imgs.map(async (imageUrl) => {
		if (config.imageRelay === false) return imageUrl;
		return await uploadImageToR2(imageUrl);
	}))).filter((img) => img !== null);
	if (e.at && e.at.length > 0) {
		console.log("有艾特");
		for (const atItem of e.at) {
			const qq = atItem.data.qq;
			const nickname = atItem.data.nickname || "未知昵称";
			const cqAt = `[CQ:at,qq=${qq}]`;
			rawMessage = rawMessage.replace(cqAt, `@${nickname}`);
		}
	}
	let index = 0;
	rawMessage = rawMessage.replace(/\[CQ:file,[^\]]+\]/g, "[文件]");
	rawMessage = rawMessage.replace(/\[CQ:image,[^\]]+\]/g, () => {
		const imageUrl = validImageUrls[index];
		index++;
		return imageUrl ? `![图片${index}](${imageUrl})` : "[图片]";
	});
	if (/\[CQ:reply,[^\]]+\]/.test(rawMessage)) {
		rawMessage = rawMessage.replace(/\[CQ:reply,[^\]]+\]/g, "");
		validImageUrls.map((url) => {
			rawMessage += `\n![图片](${url})`;
		});
	}
	if (fileBlocks) rawMessage = `${rawMessage ? rawMessage + "\n" : ""}${fileBlocks}`;
	else if (isFileNoticeEvent && !rawMessage.trim()) rawMessage = "发送了一个文件";
	rawMessage = rawMessage.replace(/\[CQ:face,id=(\d+),[^\]]+\]/g, (_match, p1) => {
		return `[${emojiMap[p1]}]`;
	});
	if (!isOwnerPrivateEvent(e)) console.log("处理后的消息内容:\n", rawMessage);
	const senderName = e.nickname || e.UserName || "用户";
	const usermessage = {
		role: "user",
		content: [...validImageUrls.map((url) => ({
			type: "image_url",
			image_url: { url }
		})), {
			type: "text",
			text: complexOutputIsOpen === "1" ? JSON.stringify({ [`${senderName}(${getMessageTimeString()})`]: rawMessage }) : `${senderName}(${getMessageTimeString()}): ${rawMessage}`
		}]
	};
	if (!isOwnerPrivateEvent(e)) console.log("处理后的消息", JSON.stringify(usermessage, null, 2));
	console.log("好感度列表", affections);
	try {
		const openai = new OpenAI({
			baseURL: config.host,
			apiKey: config.key,
			timeout: 3e5,
			fetch: getOpenAIProxyFetch(value.httpProxy, redisClient.isAIProxyEnabled(config))
		});
		let messages = redisClient.sanitizeChatMessages([
			{
				role: "system",
				content: `${systemPrompt}\n性格约束:${config.systemPrompt}\n\n${userPermissionPrompt}`
			},
			...historyMessages,
			{
				...usermessage,
				content: relevantMemoryContext ? [...Array.isArray(usermessage.content) ? usermessage.content : [{
					type: "text",
					text: String(usermessage.content ?? "")
				}], {
					type: "text",
					text: `\n系统预检索记忆:\n${relevantMemoryContext}\n---\n`
				}] : usermessage.content
			}
		]);
		const [isTool, toolStatus] = await Promise.all([redisClient.getToolSwitch(e.guid), redisClient.getAllToolStatus(e.guid)]);
		const createParams = {
			model: config.model,
			messages
		};
		const turnTools = await createTurnToolState({
			guid: e.guid,
			store: redisClient,
			mode: await redisClient.getToolSearchMode(e.guid),
			toolSwitch: isTool,
			availableTools: (await redisClient.getAvailableTools(e.guid, toolStatus)).filter((tool) => isNonVisionModel(config.model) || tool.function?.name !== "DescribeImage"),
			allTools: tools,
			disabledToolNames: Object.entries(toolStatus).filter(([, status]) => status === "1").map(([name]) => name)
		});
		if (isTool === "1") {
			createParams["tools"] = turnTools.getTurnTools();
			createParams["tool_choice"] = "auto";
		}
		if (deepThoughtSwitch === "0") createParams["verbosity"] = "low";
		createParams["stream"] = true;
		const initialMessage = (await requestCapiCompletion({
			client: openai,
			params: createParams
		})).choices[0].message;
		let fullContent = initialMessage.content || "";
		let toolCalls = initialMessage.tool_calls || [];
		const initialRecovered = extractTextToolCalls(fullContent);
		fullContent = initialRecovered.content;
		if (initialRecovered.toolCalls.length && !normalizeAssistantToolCalls(toolCalls).length && Array.isArray(createParams["tools"]) && createParams["tools"].length) toolCalls = initialRecovered.toolCalls;
		const normalizedInitialToolCalls = normalizeAssistantToolCalls(toolCalls);
		let res = { choices: [{ message: {
			role: "assistant",
			content: fullContent || null,
			tool_calls: normalizedInitialToolCalls.length > 0 ? normalizedInitialToolCalls : void 0
		} }] };
		if (!res.choices || res.choices.length === 0) {
			log("AI未返回内容");
			return;
		}
		let userMessagePersisted = !isOwnerPrivateEvent(e);
		if (userMessagePersisted) await redisClient.addAIChatHistory(e.guid, usermessage);
		while (res.choices[0].message?.tool_calls?.length) {
			const rawResponseMessage = res.choices[0].message;
			const normalizedToolCalls = normalizeAssistantToolCalls(rawResponseMessage?.tool_calls);
			if (normalizedToolCalls.length === 0) break;
			turnTools.rounds.record(normalizedToolCalls);
			const responseMessage = {
				...rawResponseMessage,
				role: "assistant",
				tool_calls: normalizedToolCalls
			};
			messages.push(responseMessage);
			console.log("模型决定调用工具：", responseMessage.tool_calls.map((call) => toolCallForDisplay(call, false)));
			const useToolsMessage = responseMessage.tool_calls.map((toolCall) => {
				return toolCallForDisplay(toolCall, !isOwnerPrivateEvent(e));
			});
			const receipt = (await message.send(format(Text(removePublicIpFromOutput(useToolsMessage.join("\n"), e.IsMaster === true)))))?.[0]?.data;
			const messageId = receipt?.id ?? (receipt && "message_id" in receipt ? receipt.message_id : void 0);
			if (messageId) setTimeout(() => {
				message.delete({ messageId: String(messageId) }).catch(() => console.warn("工具提示撤回失败"));
			}, 3e4);
			const toolMessages = [];
			for (const toolCall of responseMessage.tool_calls) {
				const functionName = toolCall.function.name;
				const functionArgs = parseToolArguments(toolCall.function.arguments);
				if (functionName === "ScheduleAITask" && functionArgs && typeof functionArgs === "object") {
					functionArgs.userID = String(e.UserId || "");
					functionArgs.platform = e.Platform;
					functionArgs.spaceId = e.SpaceId;
					functionArgs.messageId = e.MessageId;
					functionArgs.isPrivate = e.name === "private.message.create";
				}
				if ((functionName === "RunOpencode" || functionName === "RunCodex") && functionArgs && typeof functionArgs === "object") functionArgs.userID = String(e.UserId || "");
				if (functionName === "SubAgent" && functionArgs && typeof functionArgs === "object") {
					functionArgs.userID = String(e.UserId || "");
					functionArgs.platform = e.Platform;
					functionArgs.spaceId = e.SpaceId;
					functionArgs.isPrivate = e.name === "private.message.create";
				}
				if (functionName === "XianyuGame" && functionArgs && typeof functionArgs === "object") functionArgs.session = buildXianyuGameSession(e);
				const functionToCall = availableTools[functionName];
				let functionResult;
				if (turnTools.handles(functionName)) functionResult = await turnTools.runSearchTools(functionArgs);
				else if (!functionToCall) {
					console.error(`未找到函数：${functionName}`);
					functionResult = {
						ok: false,
						error: `未找到函数：${functionName}`
					};
				} else try {
					await bindToolCallPermissions(e, functionName, functionArgs);
					functionResult = await functionToCall(functionArgs);
					await redactSavedCredentialContext(functionName, functionArgs, functionResult, [
						messages,
						responseMessage,
						usermessage
					], redisClient, e.guid);
					await turnTools.afterToolExecuted(functionName, functionResult);
				} catch (err) {
					console.error(`工具执行失败：${functionName}`, err);
					functionResult = {
						ok: false,
						error: err?.message || String(err) || "工具执行失败"
					};
				}
				if (functionName === "GenerateSpeech" || functionName === "MiniMaxVoice" || functionName === "DsTtsSpeak") await sendSpeechToolResult(message, functionResult);
				const toolContent = isImageUrlToolContent(functionResult) ? "图片已转换，图片内容见下一条输入。" : JSON.stringify(annotatePermissionBoundary(typeof functionResult === "undefined" ? {
					ok: true,
					result: null
				} : functionResult));
				const toolMessage = {
					role: "tool",
					tool_call_id: toolCall.id,
					name: functionName,
					content: toolContent
				};
				messages.push(toolMessage);
				toolMessages.push(toolMessage);
				if (isImageUrlToolContent(functionResult)) {
					const imageMessage = {
						role: "user",
						content: functionResult
					};
					messages.push(imageMessage);
					toolMessages.push(imageMessage);
				}
			}
			await redisClient.addAIChatHistoryBatch(e.guid, [
				...!userMessagePersisted ? [usermessage] : [],
				responseMessage,
				...toolMessages
			]);
			userMessagePersisted = true;
			messages = redisClient.sanitizeChatMessages(messages);
			res = await requestCapiCompletion({
				client: openai,
				params: turnTools.rounds.prepareParams({
					model: config.model,
					messages,
					tools: turnTools.getTurnTools(),
					tool_choice: "auto"
				})
			});
			if (!res.choices || res.choices.length === 0) {
				log("AI未返回内容");
				return;
			}
			recoverCompletionTextToolCalls(res, { allowToolCalls: true });
			if (turnTools.rounds.finishResponse(res)) {
				log(`工具调用已达 ${100} 轮上限，强制收尾回复`);
				break;
			}
		}
		let reply = stripTextToolCallMarkup(String(res.choices?.[0]?.message?.content || "")).trim() || `${botName}:[]`;
		reply = removePublicIpFromOutput(reply, e.IsMaster === true);
		if (reply === `${botName}:[]`) {
			log("AI选择不回复");
			return;
		}
		console.log("AI回复:\n", reply);
		const replyMessages = reply.split(new RegExp(`${botName}:`, "g")).slice(1);
		const replymessages = [];
		for (const replyMessage of replyMessages) {
			const imageRegex = /<img=(.*?)>/g;
			let match;
			const imgUrls = [];
			while ((match = imageRegex.exec(replyMessage)) !== null) imgUrls.push(match[1]);
			const audioRegex = /<audio=(.*?)>/g;
			const audioUrls = [];
			while ((match = audioRegex.exec(replyMessage)) !== null) {
				const url = match[1].trim();
				if (url) audioUrls.push(url);
			}
			const affectionRegex = /<([^<>]*?)好感([+-]\d+)>/g;
			let affectionMatch;
			while ((affectionMatch = affectionRegex.exec(replyMessage)) !== null) {
				const nickname = affectionMatch[1] || e.UserName;
				const change = parseInt(affectionMatch[2], 10);
				if (!isNaN(change) && change !== 0) {
					console.log(`检测到对${nickname}的好感变化: ${change}`);
					await redisClient.incrementAffectionLevel(e.guid, nickname, change);
				}
			}
			replymessages.push({
				text: replyMessage.replace(imageRegex, "").replace(audioRegex, "").trim(),
				images: imgUrls,
				audios: audioUrls
			});
		}
		if (!userMessagePersisted) await redisClient.addAIChatHistory(e.guid, usermessage);
		await redisClient.addAIChatHistory(e.guid, {
			...res.choices?.[0].message,
			content: reply
		});
		for (let i = 0; i < replymessages.length; i++) {
			const { text, images, audios } = replymessages[i];
			const components = i === 0 ? [Mention(e.UserId)] : [];
			components.push(Text(text));
			for (const img of images) {
				const isNetworkImage = /^https?:\/\//.test(img);
				let finalImg = img;
				if (e.Platform == "scbbs" && isNetworkImage) finalImg = await uploadImageToR2(img.replace("https://imgen.x.ai", value.xaiImgProxy || "https://imgen.x.ai")) || null;
				if (isOpenR18 !== "1" && finalImg) try {
					if (res?.conclusion === "不合规") {
						components.push(ImageFile(_lvy_asset_3_default));
						continue;
					}
				} catch {}
				if (finalImg) {
					const imageComponent = isNetworkImage ? ImageURL(finalImg) : ImageFile(finalImg);
					components.push(imageComponent);
				} else components.push(ImageFile(_lvy_asset_3_default));
			}
			for (const audioUrl of audios) {
				const url = String(audioUrl || "").trim();
				if (/^https?:\/\//.test(url)) components.push(Audio(url));
			}
			const delay = Math.random() * 2e3 + 1e3;
			await new Promise((resolve) => setTimeout(resolve, delay));
			await message.send(format(...components));
		}
		return;
	} catch (error) {
		const reason = formatAIError(error);
		console.error("AI 回复失败", reason);
		await message.send(format(Text(reason)));
	}
});

export { res_default as default, selects };