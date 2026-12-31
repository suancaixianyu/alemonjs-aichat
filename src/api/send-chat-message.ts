import { useClient, ResultCode } from 'alemonjs';

export function chatTarget(event: any) {
  if (event?.Platform !== 'scbbs') throw new Error('当前仅支持 scbbs 平台');
  const isPrivate = event.name === 'private.message.create' || event.Name === 'private.message.create' || event.IsPrivate === true;
  const targetId = isPrivate ? event.UserId : event.ChannelId || event.GuildId || event.SpaceId;
  if (!targetId) throw new Error('当前会话没有有效发送目标');
  return { scope: isPrivate ? 'private' : 'group', targetId };
}

export function confirmedMessage(result: unknown) {
  let body: any = result;
  // CBP Result -> 后端 envelope，逐层检查，Warn/Fail 都不得当作发送成功。
  for (let depth = 0; depth < 6; depth++) {
    if (Array.isArray(body)) {
      if (body.length !== 1) throw new Error('平台未确认发送成功');
      body = body[0];
      continue;
    }
    if (body && typeof body === 'object' && 'code' in body) {
      if (![ResultCode.Ok, 200].includes(body.code)) throw new Error('平台拒绝或不支持发送');
      body = body.data;
      continue;
    }
    break;
  }
  if (!body?.id) throw new Error('平台没有返回消息 ID，无法确认发送成功');
  return body;
}

export async function sendChatCard({ attachmentEvent, ...card }: Record<string, unknown>) {
  const target = chatTarget(attachmentEvent);
  const [client] = useClient<{ sendCardMessage: (options: Record<string, unknown>) => Promise<unknown> }>(attachmentEvent as any);
  const body = confirmedMessage(await client.sendCardMessage({ ...card, ...target }));
  return { ok: true, messageId: String(body.id), hint: '卡片已发送到当前会话，请勿重复发送。' };
}
