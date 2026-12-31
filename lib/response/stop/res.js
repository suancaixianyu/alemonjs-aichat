import { useMessage as useMessage$1 } from "../../utils/command-message.js";
import { abortAITurns } from "../../api/ai-turn.js";
import { abortOpencodeRuns } from "../../api/opencode.js";
import { abortCodexRuns } from "../../api/codex.js";
import { cancelQueuedAITurns } from "../../api/ai-queue.js";
import { Text } from "alemonjs";

// src/response/stop/res.ts
const selects = onSelects(["message.create", "private.message.create"]);
var res_default = onResponse(selects, async (e) => {
	const [message] = useMessage$1(e);
	const userID = String(e.UserId || "");
	const { aborted: aiTurnsAborted } = abortAITurns({
		guid: e.guid,
		platform: e.Platform,
		userID
	});
	const queued = cancelQueuedAITurns({
		guid: e.guid,
		Platform: e.Platform,
		UserId: userID
	}, aiTurnsAborted > 0);
	const [{ aborted: opencodeRunsAborted }, { aborted: codexRunsAborted }] = await Promise.all([abortOpencodeRuns({
		guid: e.guid,
		userID
	}), abortCodexRuns({
		guid: e.guid,
		userID
	})]);
	if (aiTurnsAborted > 0 || queued > 0) {
		const result = [aiTurnsAborted > 0 ? "已停止当前这轮 AI 回复" : "", queued > 0 ? `已取消你的 ${queued} 条排队消息` : ""].filter(Boolean).join("，");
		await message.send(format(Text(result)));
	} else if (opencodeRunsAborted > 0 || codexRunsAborted > 0) await message.send(format(Text(`已终止 ${opencodeRunsAborted + codexRunsAborted} 个正在运行的任务`)));
	else await message.send(format(Text("当前没有正在运行的任务")));
});

export { res_default as default, selects };