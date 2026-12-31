import { useMessage as useMessage$1 } from "../../utils/command-message.js";
import { Text } from "alemonjs";

// src/response/revoke/res.ts
const selects = onSelects(["message.create", "private.message.create"]);
const normalizeMessageId = (value) => {
	if (value === void 0 || value === null) return void 0;
	const text = String(value).trim();
	return text === "" || text === "-1" ? void 0 : text;
};
const getReplyMessageId = (e) => {
	const replySegment = Array.isArray(e.value?.message) ? e.value.message.find((item) => item?.type === "reply") : void 0;
	return normalizeMessageId(e.replyMessageId) || normalizeMessageId(replySegment?.data?.id) || normalizeMessageId(e.replyId) || normalizeMessageId(e.value?.replyToId) || normalizeMessageId(e.reply?.message_id) || normalizeMessageId(e.reply?.id);
};
var res_default = onResponse(selects, async (e) => {
	const [message] = useMessage$1(e);
	const targetMessageId = getReplyMessageId(e);
	if (!targetMessageId) {
		await message.send(format(Text("请引用一条消息后再发送 /撤回")));
		return;
	}
	if ((await message.delete({ messageId: targetMessageId })).code !== 2e3) await message.send(format(Text("撤回失败，可能是平台不支持或机器人没有权限")));
});

export { res_default as default, selects };