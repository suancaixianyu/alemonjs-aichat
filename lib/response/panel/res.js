import { useMessage as useMessage$1 } from "../../utils/command-message.js";
import { createPanelServer, getPanelServerStatus, stopPanelServer } from "../../panel/server.js";
import { buildPanelAccessUrls, disablePanelAccess, enablePanelAccess, listPrivateIpv4, probePublicIpv4 } from "../../panel/access.js";
import { Text } from "alemonjs";

// src/response/panel/res.ts
const selects = onSelects(["message.create", "private.message.create"]);
var res_default = onResponse(selects, async (event) => {
	const [message] = useMessage$1(event);
	const reply = (text) => message.send(format(Text(text)));
	if (!event.IsMaster) {
		await reply("仅主人可管理独立网页");
		return;
	}
	const command = String(event.MessageText || event.msg || "").trim();
	const eventName = String(event.name || event.Name || "");
	try {
		if (/^[#/]登录面板$/.test(command)) {
			if (eventName !== "private.message.create") {
				await reply("仅限私聊使用 #登录面板");
				return;
			}
			const state = await createPanelServer();
			const access = await enablePanelAccess();
			const [publicIp, privateIps] = await Promise.all([probePublicIpv4(), Promise.resolve(listPrivateIpv4())]);
			await reply(`面板已开启访问\n${buildPanelAccessUrls(state.port, access.token, publicIp, privateIps).join("\n")}`);
			return;
		}
		const match = command.match(/^[#/]开启网页(?:\s+([\s\S]*))?$/);
		if (match) await reply(`独立网页已开启，端口 ${(await createPanelServer(match[1])).port}\n访问地址请私聊发 #登录面板`);
		else if (/^[#/]关闭网页$/.test(command)) {
			await stopPanelServer();
			await disablePanelAccess();
			await reply("独立网页已关闭，AlemonX 页面可继续使用");
		} else {
			const state = getPanelServerStatus();
			await reply(state.running ? `独立网页运行中，端口 ${state.port}` : `独立网页未开启，预选端口 ${state.port}\n使用 #开启网页 [端口] 开启`);
		}
	} catch (error) {
		await reply(`网页操作失败：${error instanceof Error ? error.message : String(error)}`);
	}
});

export { res_default as default, selects };