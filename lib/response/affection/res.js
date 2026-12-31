import { affectionCommands } from "../../utils/command-patterns.js";
import redisClient from "../../config.js";
import { useMessage as useMessage$1 } from "../../utils/command-message.js";
import { Text } from "alemonjs";

// src/response/affection/res.ts
const selects = onSelects(["message.create", "private.message.create"]);
var res_default = onResponse(selects, async (e, next) => {
	const [message] = useMessage$1(e);
	if (affectionCommands.view.test(e.msg)) {
		const affections = await redisClient.getAffectionLevel(e.guid, e.UserName);
		message.send(format(Text(`当前用户\`${e.UserName}\`的好感度为: ${affections}。`)));
		return;
	}
	if (affectionCommands.reset.test(e.msg)) {
		if (e.msg.includes("全部") && e.IsMaster || e.msg.includes("所有") && e.IsMaster) {
			await redisClient.resetAllAffectionLevels();
			message.send(format(Text(`已重置所有用户的好感度。`)));
		} else {
			await redisClient.resetAffectionLevel(e.guid, e.UserName);
			message.send(format(Text(`已重置用户\`${e.UserName}\`的好感度。`)));
		}
		return;
	}
	next();
});

export { res_default as default, selects };