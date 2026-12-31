import { useMessage as useMessage$1 } from "../../utils/command-message.js";
import Help from "../../image/conponent/help.js";
import redisClient from "../../config.js";
import { HELP_COMMAND_PATTERN, getHelpText, getHelpView } from "../../utils/help-menu.js";
import { Image, Text } from "alemonjs";
import { renderComponentIsHtmlToBuffer } from "jsxp";

// src/response/help/res.ts
const selects = onSelects(["message.create", "private.message.create"]);
var res_default = onResponse(selects, async (e) => {
	const [message] = useMessage$1(e);
	const send = async (item) => {
		const results = await message.send(format(item));
		for (const result of results ?? []) if (result.code !== 2e3) logger.warn({
			message: "帮助菜单发送失败",
			result
		});
	};
	const command = String(e.MessageText || e.msg || "").trim();
	const view = getHelpView(command.match(HELP_COMMAND_PATTERN)?.[1]);
	if (view.kind === "error") {
		await send(Text(view.message));
		return;
	}
	const scale = await redisClient.getRenderPrecision(e.guid);
	let img = null;
	try {
		img = await renderComponentIsHtmlToBuffer(Help, { view }, { shotium: {
			scale,
			viewport: { width: 900 }
		} });
	} catch (error) {
		logger.error({
			message: "帮助菜单渲染失败",
			error
		});
	}
	await send(img ? Image(img) : Text(getHelpText(view)));
	if (view.kind !== "home") return;
	const config = await redisClient.getAIConfig(e.guid);
	if (config.host.trim() === "" || config.key.trim() === "" || config.model.trim() === "") await send(Text("当前配置不完整，请使用 #切换AI 指令切换到可用的配置"));
});

export { res_default as default, selects };