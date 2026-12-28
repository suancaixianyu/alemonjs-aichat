import { Text } from 'alemonjs';
import { useMessage } from '../../utils/command-message.js';
import { abortAITurns } from '../../api/ai-turn.js';
import { abortOpencodeRuns } from '../../api/opencode.js';
import { abortCodexRuns } from '../../api/codex.js';
import { cancelQueuedAITurns } from '../../api/ai-queue.js';

const selects = onSelects(["message.create", "private.message.create"]);
var res = onResponse(selects, async (e) => {
    const [message] = useMessage(e);
    const userID = String(e.UserId || "");
    const { aborted: aiTurnsAborted } = abortAITurns({
        guid: e.guid,
        platform: e.Platform,
        userID,
    });
    const queued = cancelQueuedAITurns({ guid: e.guid, Platform: e.Platform, UserId: userID }, aiTurnsAborted > 0);
    const [{ aborted: opencodeRunsAborted }, { aborted: codexRunsAborted }] = await Promise.all([
        abortOpencodeRuns({ guid: e.guid, userID }),
        abortCodexRuns({ guid: e.guid, userID }),
    ]);
    // 会话锁和补充消息由持锁的那轮一起清理，不能误删其他发言人的消息。
    if (aiTurnsAborted > 0 || queued > 0) {
        const result = [
            aiTurnsAborted > 0 ? "已停止当前这轮 AI 回复" : "",
            queued > 0 ? `已取消你的 ${queued} 条排队消息` : "",
        ].filter(Boolean).join("，");
        await message.send(format(Text(result)));
    }
    else if (opencodeRunsAborted > 0 || codexRunsAborted > 0) {
        await message.send(format(Text(`已终止 ${opencodeRunsAborted + codexRunsAborted} 个正在运行的任务`)));
    }
    else {
        await message.send(format(Text("当前没有正在运行的任务")));
    }
});

export { res as default, selects };
