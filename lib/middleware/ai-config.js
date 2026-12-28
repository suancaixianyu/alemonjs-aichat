import { handleAddAIMessage } from '../response/add-ai/res.js';
import { handleSwitchAIMessage } from '../response/switch-ai/res.js';
import { isSpeechConfigCommand, getSpeechSessionKey, handleSpeechMessage } from '../response/speech/res.js';
import redisClient from '../config.js';
import { commandChildren } from '../routes/commands.js';
import { runInOrder } from '../api/ai-queue.js';
import { messageReceivedAt, claimIncomingMessage } from '../api/incoming-message.js';

const selects = onSelects(["message.create", "private.message.create"]);
/**
 * 添加/切换 AI 都是连续会话，必须先于普通 AI 对话消费对应消息。
 */
const handleConfig = async (event) => {
    const text = event.msg;
    if (!(await claimIncomingMessage(event)))
        return true;
    event.__aiMessageClaimed = true;
    const configSessionSuffix = `${event.Platform || "unknown"}:${event.guid}:${event.UserId || "unknown"}`;
    if (isSpeechConfigCommand(event.msg)) {
        await redisClient.redis.del(`ai:add:session:${configSessionSuffix}`, `ai:switch:session:${configSessionSuffix}`);
    }
    else if (/^(#|\/)(?:添加ai|切换(?:ai|配置))(?:\s|$)/i.test(event.msg)) {
        await redisClient.redis.del(getSpeechSessionKey(event));
    }
    if (await handleSpeechMessage(event))
        return true;
    const isSwitchCommand = /^[/#]切换(?:ai|配置)(?:\s|$)/i.test(text);
    // 只放行已注册的其他指令，防止把指令当作 API Key 或配置序号。
    // 正常输入继续交给原会话，查看帮助等操作不清空其进度。
    if (!isSwitchCommand && /^[/#]/.test(text) &&
        commandChildren.some(({ regular }) => regular.test(text))) {
        return false;
    }
    return isSwitchCommand
        ? await handleSwitchAIMessage(event)
        : (await handleAddAIMessage(event)) || (await handleSwitchAIMessage(event));
};
var aiConfig = onMiddleware(selects, async (event, next) => {
    event["__aiReceivedAt"] = messageReceivedAt();
    event["msg"] = String(event.MessageText ?? "").trim();
    event["guid"] = event.ChannelId ?? event.UserId;
    // 同一人连续输入选项时，必须先完成上一步状态写入。不要等待聊天回复。
    const key = JSON.stringify([event.Platform, event.guid, event.UserId]);
    const handled = await runInOrder(key, () => handleConfig(event));
    if (handled) {
        event["Xianyu"] = false;
        return;
    }
    return next();
});

export { aiConfig as default };
