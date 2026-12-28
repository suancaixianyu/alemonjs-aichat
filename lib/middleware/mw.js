import { useMessage, format, Text, useClient } from 'alemonjs';
import { API } from '@alemonjs/onebot';
import redisClient from '../config.js';
import { settingCommands } from '../utils/command-patterns.js';
import { messageReceivedAt, getStableMessageId } from '../api/incoming-message.js';
import { normalizeLoginInfo, unwrapOneBotData } from '../api/onebot-result.js';

const selects = onSelects(["message.create", "private.message.create"]);
// 兼容框架包装的结果数组、接口响应和直接返回的对象。
const clientPayload = (value) => {
    let data = Array.isArray(value) ? value[0] : value;
    for (let depth = 0; depth < 2 && data && typeof data === "object"; depth++) {
        if (Number(data.code) === 4000)
            return null;
        if (!data.data || typeof data.data !== "object" || data.content != null || data.botUser)
            break;
        data = data.data;
    }
    return data && typeof data === "object" ? data : null;
};
const normalizeReply = (reply) => {
    const content = Array.isArray(reply.message) ? reply.message : reply.content ?? reply.message;
    const message = Array.isArray(content)
        ? content.filter((part) => part?.type && part?.data)
        : typeof content === "string" ? [{ type: "text", data: { text: content } }] : [];
    return { ...reply, message };
};
// 中间件
var mw = onMiddleware(selects, async (event, next) => {
    const receivedAt = event["__aiReceivedAt"] ??= messageReceivedAt();
    // const config = getConfigValue().aiChat || {};
    // console.log("原始事件:", event.value);
    // 平台级 bot 信息开关指令，置于最前面：即使 bot 信息接口出现故障也能正常触发
    const botInfoCommand = String(event?.MessageText || event?.msg || "").trim().match(settingCommands.botInfo);
    if (botInfoCommand) {
        const enable = botInfoCommand[2] === "开启";
        await redisClient.setBotInfoSwitch(event.Platform, enable);
        const [message] = useMessage(event);
        await message.send(format(Text(enable
            ? `已开启当前平台(${event.Platform}) bot 信息接口获取。`
            : `已关闭当前平台(${event.Platform}) bot 信息接口获取，将使用默认账号信息，并在提示词平台信息后标注（故障）。`)));
        return; // 不调用 next()，避免指令被后续路由（setting/res.ts）重复处理
    }
    // 新增字段
    event["Xianyu"] = true; // 默认继续执行后续的处理函数
    event["user_id"] = event.UserId; // 用户QQ号
    event["msg"] = String(event.MessageText || ""); // 纯附件事件也保证文本字段可用
    event["guid"] = event.ChannelId ?? event.UserId; // 群号或用户QQ号
    event["uidkey"] = `${event["guid"]}:${event.UserName}(${event.UserId})`; // 唯一标识
    event["nickname"] =
        `${event.name === "private.message.create" ? "[私信]" : ""}${event.UserName}(${event.UserId})`; // 昵称(用户名+QQ号)
    // bot 信息获取方式：关闭时跳过接口，使用默认账号信息并标记故障
    const botInfoSwitch = await redisClient.getBotInfoSwitch(event.Platform);
    // 终端
    if (event.Platform == "testone") {
        // 处理图片消息
        const segments = Array.isArray(event.value) ? event.value : [];
        event["img"] = segments
            .filter((item) => item.type === "image" || item.type === "Image")
            .map((item) => item.value);
        // 处理at消息
        event["at"] = segments
            .filter((item) => item.type === "at" || item.type === "Mention")
            .map((item) => ({
            type: "at",
            data: { qq: item.value, nickname: item.options?.name },
        }));
        // 是否at机器人
        event["atBot"] = event["at"].find((item) => item.data.qq.toString() === "794161769");
        // 模拟机器人信息
        event["bot"] = {
            nickname: "小咸鱼",
            user_id: "794161769",
        };
        // 判断event.value是否为数组
        if (Array.isArray(event.value)) {
            event["originalMsg"] = event.value; // 原始消息内容
        }
    }
    // onebot平台特有处理 //
    if (event.Platform == "onebot") {
        // 获取客户端
        const [onebotClient] = useClient(event, API);
        try {
            if (botInfoSwitch === "0") {
                event["bot"] = {
                    nickname: "小喵酱",
                    user_id: event.BotId,
                }; // 机器人信息
                event["botInfoFault"] = true;
            }
            else {
                // @alemonjs/onebot send() resolves parsedMessage.data directly
                // ({ user_id, nickname }), not the old [{ code, data }] wrapper.
                const botInfo = await onebotClient.getLoginInfo();
                const normalized = normalizeLoginInfo(botInfo);
                if (!normalized.ok) {
                    // timeout / missing ws / invalid — fallback only; voice is unrelated
                    throw new Error("获取机器人信息失败，数据为空或超时");
                }
                if (normalized.emptyNickname) {
                    event["bot"] = {
                        nickname: "小喵酱",
                        user_id: event.BotId,
                    };
                    event["botInfoFault"] = true;
                }
                else {
                    event["bot"] = normalized.loginInfo;
                }
            }
        }
        catch (error) {
            console.error("获取机器人信息失败，使用默认信息", error);
            event["bot"] = {
                nickname: "小喵酱",
                user_id: event.BotId,
            }; // 机器人信息
            event["botInfoFault"] = true;
        }
        event["self_id"] = event.BotId; // 机器人QQ号
        // 部分事件(文件/视频等)不带 sender，sendMessage 也可能简化消息体，这里全部做兜底
        event["originalMsg"] = event.value?.message ?? event.value?.raw_message ?? [];
        const senderRole = event.value?.sender?.role;
        // 判断是否为群管理员
        event["isAdmin"] = senderRole === "admin" || senderRole === "owner";
        event["nickname"] =
            senderRole === "admin"
                ? "[管理员]" + event["nickname"]
                : senderRole === "owner"
                    ? "[群主]" + event["nickname"]
                    : event["nickname"]; // 群管理员或群主添加前缀
        // 简化事件的 message 可能是纯文本，不直接按消息段数组访问。
        const segments = Array.isArray(event.value?.message) ? event.value.message : [];
        event["at"] = await Promise.all(segments
            .filter((item) => item?.type === "at" && item.data?.qq != null)
            .map(async (item) => {
            try {
                const atInfo = await onebotClient.send({
                    action: "get_stranger_info",
                    params: { user_id: item.data.qq, no_cache: true },
                });
                const stranger = unwrapOneBotData(atInfo);
                if (!stranger || !String(stranger.nickname || "").trim()) {
                    throw new Error("获取QQ昵称失败，数据格式不正确");
                }
                return {
                    type: "at",
                    data: { qq: item.data.qq, nickname: stranger.nickname },
                };
            }
            catch (error) {
                console.error(`获取QQ ${item.data.qq} 的昵称失败`, error);
                return {
                    type: "at",
                    data: {
                        qq: item.data.qq,
                        nickname: `[${String(item.data.qq) == event.BotId ? event["bot"].nickname : "无法获取昵称"}](${item.data.qq})`,
                    },
                };
            }
        }));
        // 是否at机器人
        event["atBot"] = Boolean(event.IsAtMe) || event["at"].some((item) => item.data.qq == event.BotId);
        // 处理图片消息
        event["img"] = segments
            .filter((item) => (item?.type === "image" || item?.type === "Image") && item.data?.url)
            .map((item) => item.data.url);
        // 处理回复消息
        const replyData = segments.find((item) => item?.type === "reply" && item.data?.id != null);
        if (replyData) {
            event["replyMessageId"] = String(replyData.data.id);
            try {
                const msg = await onebotClient.getMsg({
                    message_id: Number(replyData.data.id),
                });
                const replyPayload = unwrapOneBotData(msg);
                if (!replyPayload) {
                    throw new Error("获取回复消息失败，数据格式不正确");
                }
                event["reply"] = normalizeReply(replyPayload);
                if (replyPayload.sender?.user_id == event.BotId) {
                    event["atBot"] = true;
                }
            }
            catch (error) {
                console.error("获取回复消息失败，数据格式不正确", error);
            }
        }
    }
    // sc社区
    if (event.Platform == "scbbs") {
        const { API: ScbbsAPI } = await import('@alemonjs/scbbs');
        const [client] = useClient(event, ScbbsAPI);
        const isPrivate = event.name === "private.message.create";
        const contentList = Array.isArray(event.value?.content)
            ? event.value.content
            : [];
        event["msg"] = `${event["msg"] ?? ""}`;
        // 私聊用 toUser，群聊用事件 BotId
        event["self_id"] = isPrivate
            ? (event.value?.toUser?.id ?? event.BotId)
            : event.BotId;
        event["originalMsg"] = contentList;
        event["group_id"] = isPrivate
            ? undefined
            : (event.ChannelId ?? event.GuildId ?? event.value?.group?.id);
        event["group_name"] = isPrivate ? undefined : event.value?.group?.name;
        // 处理图片消息
        event["img"] = contentList
            .filter((item) => item.type === "image")
            .map((item) => (item.data?.url || "").replace("!/fwfh/368x238", ""));
        // 处理 at：后端格式 { type: "at", data: { qq, name } }
        event["at"] = contentList
            .filter((item) => item.type === "at")
            .map((item) => ({
            type: "at",
            data: {
                qq: String(item.data?.qq ?? item.data?.id ?? item.data?.userId ?? ""),
                nickname: item.data?.name || item.data?.nickname || "",
            },
        }));
        // 判断是否为群管理员（社区角色 1/2）
        event["isAdmin"] =
            event.value?.author?.roles?.filter((role) => role.id == 1 || role.id == 2).length > 0;
        event["bot"] = {
            nickname: isPrivate ? event.value?.toUser?.nickname || "" : "",
            user_id: event["self_id"],
        };
        // 私聊默认视为对机器人会话；群聊依赖适配器 IsAtMe / at.qq 是否等于自己
        const selfId = String(event["self_id"] ?? event.BotId ?? "");
        const atSelf = event["at"].some((item) => {
            const qq = String(item?.data?.qq ?? "").trim();
            return qq !== "" && qq === selfId;
        });
        event["atBot"] =
            (isPrivate && event.Platform == "scbbs") ||
                Boolean(event.IsAtMe) ||
                atSelf ||
                false;
        event["raw_message"] = contentList
            .map((item) => {
            if (item.type === "text") {
                return item.data?.text ?? "";
            }
            else if (item.type === "image") {
                return `[CQ:image,${item.data?.url}]`;
            }
            else if (item.type === "at") {
                return `[CQ:at,qq=${item.data?.qq ?? item.data?.id}]`;
            }
            else {
                return `[${String(item.type || "unknown").toUpperCase()}]`;
            }
        })
            .join("");
        if (event.replyId && event.replyId !== "-1") {
            event["replyMessageId"] = String(event.replyId);
            try {
                const replyMsg = isPrivate
                    ? await client.getMessage(event.replyId)
                    : await client.getGroupMessage(event.replyId);
                const replyData = clientPayload(replyMsg);
                if (replyData) {
                    event["reply"] = normalizeReply(replyData);
                    const fromUserId = replyData.fromUserId ??
                        replyData.author?.id ??
                        replyData.data?.fromUserId;
                    if (String(fromUserId) === String(event.self_id)) {
                        event["atBot"] = true;
                    }
                }
            }
            catch (error) {
                console.error("获取 scbbs 回复消息失败", error);
            }
        }
    }
    // 泡泡平台
    if (event.Platform == "bubble") {
        const { API: BubbleAPI } = await import('@alemonjs/bubble');
        const [client] = useClient(event, BubbleAPI);
        const cdn = "https://bubble-oss-files.alemonjs.com/";
        const fileUrl = (url) => /^https?:\/\//i.test(url) ? url : cdn + url.replace(/^\/+/, "");
        const author = event.value?.author?.name || event.value?.author || event.UserName;
        event["uidkey"] = `${event.guid}:${author}(${event.UserId})`;
        event["nickname"] =
            `${event.name == "private.message.create" ? "[私信]" : ""}${author}(${event.UserId})`;
        let botInfo;
        if (botInfoSwitch !== "0") {
            try {
                const data = clientPayload(await client.getMe());
                botInfo = data?.botUser ?? data;
            }
            catch {
                console.warn("Bubble 机器人信息不可用，使用事件中的账号信息");
            }
        }
        const botUserId = String(botInfo?.id ?? event.BotId ?? "");
        event["bot"] = { nickname: botInfo?.name || "小喵酱", user_id: botUserId };
        if (!botInfo?.name || !botInfo?.id)
            event["botInfoFault"] = true;
        const content = String(event.value?.content ?? event.msg ?? "");
        event["at"] = Array.from(content.matchAll(/<@!?(\d+)>/g), (match) => ({
            type: "at", data: { qq: match[1] },
        }));
        event["atBot"] = Boolean(event.IsAtMe) ||
            event["at"].some((item) => item.data.qq === botUserId);
        event["originalMsg"] = content;
        const file = event.value?.fileMeta;
        event["img"] = file?.contentType?.startsWith("image/") && typeof file.url === "string" && file.url
            ? [fileUrl(file.url)] : [];
        if (event.value?.replyToId) {
            event["replyMessageId"] = String(event.value.replyToId);
            try {
                const reply = clientPayload(await client.request({
                    method: "GET",
                    url: `/channels/${event.ChannelId}/messages/${event.value.replyToId}`,
                }));
                if (reply) {
                    if (botUserId && String(reply.authorId) === botUserId)
                        event["atBot"] = true;
                    const normalized = normalizeReply(reply);
                    if (reply.type === "image") {
                        const meta = reply.fileMeta;
                        const attachments = Array.isArray(meta?.attachments) ? meta.attachments : [meta];
                        for (const item of attachments) {
                            if (typeof item?.url === "string" && item.url) {
                                normalized.message.push({ type: "image", data: { url: fileUrl(item.url) } });
                            }
                        }
                    }
                    event["reply"] = normalized;
                }
            }
            catch {
                console.warn("Bubble 引用消息不可用，继续处理当前消息");
            }
        }
    }
    // 群聊上下文和一分钟跟进共用接收时间。私聊、机器人回声和指令都不入库。
    if (event.name !== "private.message.create" &&
        String(event.UserId || "") !== String(event.bot?.user_id || "") &&
        !/^\s*[/#]/.test(event.msg)) {
        const imageMark = Array.isArray(event.img) && event.img.length > 0 ? " [图片]" : "";
        const entry = {
            userID: String(event.UserId || ""),
            name: String(event.UserName || event.UserId || ""),
            text: `${String(event.msg || "")}${imageMark}`.trim(),
            at: receivedAt,
        };
        const results = await Promise.allSettled([
            redisClient.appendChatContext(event.guid, event.Platform, { ...entry, mid: getStableMessageId(event) }),
            redisClient.appendFollowupMessage(event.guid, event.Platform, entry),
        ]);
        if (results.some((item) => item.status === "rejected")) {
            console.warn("记录群聊上下文失败，继续处理当前消息");
        }
    }
    return next();
});

export { mw as default };
