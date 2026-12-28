import redisClient from "../config";

/** 框架缺少有效 ID 时回退到平台原始字段，不能用文字代替消息 ID。 */
export const getStableMessageId = (event: any): string => {
  for (const value of [event.MessageId, event.value?.message_id]) {
    if (!["string", "number", "bigint"].includes(typeof value)) continue;
    const id = String(value).trim();
    if (id && !/^(?:0|-1|undefined|null|NaN)$/i.test(id)) return id;
  }
  return "";
};

export const claimIncomingMessage = async (event: any): Promise<boolean> => {
  const id = getStableMessageId(event);
  if (!id) return true;
  const scope = [event.Platform, event.BotId, event.name, event.guid, event.UserId]
    .map((value) => String(value ?? ""));
  return redisClient.claimAIMessage(scope, id);
};

// 以接收时刻为界，等待平台接口、模型和队列时产生的新群消息不属于当前问题。
export const messageReceivedAt = () => performance.timeOrigin + performance.now();
