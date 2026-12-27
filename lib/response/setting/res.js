import redisClient from '../../config.js';
import { Text } from 'alemonjs';
import { useMessage } from '../../utils/command-message.js';
import { log } from 'console';
import { getAiChatConfigValue } from '../../config/app.js';
import { resolveAISelection, getLockedAIMessage } from '../../api/ai-lock.js';
import { AGENT_SWITCH_COMMAND, sessionPermissionKey, hasGroupFullAccess } from '../../api/group-full-access.js';
import { MODEL_LIST_FAIL_TEXT, fetchProviderModels, formatModelListMessage } from '../../api/fetch-models.js';
import { listDeepThoughtEffortsText, isDeepThoughtEffort, normalizeDeepThoughtEffort } from '../../api/deep-thought.js';
import { stripRandomHeartbeatFields, formatHeartbeatStatus, computeRandomNextRunAt, formatDurationMs, parseRandomRange, parseDurationMs, parsePermissionMode, formatHeartbeatAILine, isUsableAIConfig } from '../../api/random-heartbeat.js';

const value = getAiChatConfigValue();
const selects = onSelects(["message.create", "private.message.create"]);
// inline regex checks are used in-place; keep `test` as shorthand
const test = /(\/|#)测试$/i;
const capiContextLimitCommand = /^(#|\/)设置(AI)?上下文(长度)? ?([0-9]+)(k|m)$/i;
// 例: /设置识图ai gpt4v  /配置ocr xxx  /设置识图 关闭
const ocrAICommand = /^(#|\/)(配|配置|设置)(ocr|识图)(ai)?\s*(.*)$/i;
// 例: /设置文件 开启  /设置文件 关闭  /设置文件
const fileMessageCommand = /^(#|\/)设置文件\s*(.*)$/i;
const parseHeartbeatTime = (value) => {
    const dailyMatch = value.trim().match(/^(?:每天\s*)?(\d{1,2}):(\d{2})$/);
    if (dailyMatch) {
        const hour = Number(dailyMatch[1]);
        const minute = Number(dailyMatch[2]);
        if (hour > 23 || minute > 59)
            return null;
        const next = new Date();
        next.setHours(hour, minute, 0, 0);
        if (next.getTime() <= Date.now()) {
            next.setDate(next.getDate() + 1);
        }
        return { mode: "daily", value: `${hour}:${minute}`, nextRunAt: next.getTime() };
    }
    const intervalMatch = value
        .trim()
        .match(/^(\d+)\s*(秒|秒钟|s|分钟|分|m|小时|时|h)$/i);
    if (!intervalMatch)
        return null;
    const amount = Number(intervalMatch[1]);
    const unit = intervalMatch[2].toLowerCase();
    const multiplier = ["小时", "时", "h"].includes(unit)
        ? 60 * 60 * 1000
        : ["分钟", "分", "m"].includes(unit)
            ? 60 * 1000
            : 1000;
    const intervalMs = amount * multiplier;
    if (!Number.isSafeInteger(intervalMs) || intervalMs < 60 * 1000)
        return null;
    return {
        mode: "interval",
        value: `${intervalMs}`,
        nextRunAt: Date.now() + intervalMs,
    };
};
const formatContextLimit = (tokens) => {
    if (tokens >= 1000000 && tokens % 1000000 === 0) {
        return `${tokens / 1000000}m`;
    }
    if (tokens >= 1000 && tokens % 1000 === 0) {
        return `${tokens / 1000}k`;
    }
    return `${tokens}`;
};
const parseContextLimit = (value, unit) => {
    const count = Number(value);
    const multiplier = unit.toLowerCase() === "m" ? 1000000 : 1000;
    return Math.floor(count * multiplier);
};
var res = onResponse(selects, async (e, next) => {
    // 创建
    const [message] = useMessage(e);
    // 测试
    if (test.test(e.msg)) {
        // console.log(
        //   "测试调用",
        //   await availableTools.MemoryOperation({
        //     userID: e.UserId,
        //     operation: "get",
        //     dataType: "user",
        //     data: "",
        //   }),
        // );
        message.send(format(Text("测试消息")));
        // 1. 获取技能列表（简要信息）
        // const skills = loadSkills();
        // console.log(skills);
        // log(JSON.stringify(e, null, 2));
        // let img =
        //   "https://imgen.x.ai/xai-imgen/xai-tmp-imgen-597ead9b-8db9-4f43-a501-ee4f32d9b4d0.jpeg";
        // if (img.startsWith("https://imgen.x.ai")) {
        //   img = img.replace("https://imgen.x.ai", value.xaiImgProxy);
        // }
        // message.send(format(Text("测试消息"), ImageURL(img)));
        // const a = await availableTools.StableDiffusionGenerateImage({
        //   prompt: "a cat playing with a ball",
        // });
        // if (a.length > 0) {
        //   message.send(format(ImageFile(a[0].url)));
        // }
        return;
    }
    // 添加提示词
    if (/(\/|#)添加提示词$/i.test(e.msg)) {
        message.send(format(Text("请按照 格式：/添加提示词 <名称> <内容> 进行添加")));
        return;
    }
    // 处理添加提示词
    if (/(\/|#)添加提示词 (\S+) ([\s\S]+)/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)添加提示词 (\S+) ([\s\S]+)/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/添加提示词 <名称> <内容> 进行添加")));
            return;
        }
        const [, , name, content] = match;
        await redisClient.addPrompt(name, content);
        message.send(format(Text(`提示词 ${name} 添加成功！`)));
        return;
    }
    // 删除提示词
    if (/(\/|#)(删除)(提示词|提示词列表) ?(.*)/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(删除)(提示词|提示词列表) ?(.*)/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/删除提示词 <名称> 进行删除")));
            return;
        }
        const [, , , , name] = match;
        await redisClient.deletePrompt(name);
        message.send(format(Text(`提示词 ${name} 删除成功！`)));
        return;
    }
    // 切换提示词
    if (/(\/|#)(切换|设置)提示词 ?(.*)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(切换|设置)提示词 ?(.*)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/切换提示词 <名称> 进行切换")));
            return;
        }
        const [, , , name] = match;
        const prompt = await redisClient.switchPrompt(e.guid, name);
        message.send(format(Text(`已切换到提示词 ${name} !\n`), Text(prompt || "")));
        return;
    }
    // 清空提示词
    if (/(\/|#)清空提示词$/i.test(e.msg)) {
        await redisClient.switchPrompt(e.guid, "");
        message.send(format(Text("已清空提示词 !")));
        return;
    }
    // 删除AI配置（名称 / #ai列表 序号 / 范围 / 批量，对齐锁定 AI）
    if (/(\/|#)删除ai\s+(.+)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)删除ai\s+(.+)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/删除ai [名称|序号|1-3] 进行删除（序号以 #ai列表 为准）")));
            return;
        }
        const rawSelection = String(match[2] || "").trim();
        const aiList = await redisClient.getAIList();
        const selection = resolveAISelection(rawSelection, aiList);
        if (!selection.ok) {
            message.send(format(Text(`删除失败，无效序号或名称：${selection.invalid.join("、")}（序号以 #ai列表 为准）`)));
            return;
        }
        const deleted = [];
        const skippedLocked = [];
        const missing = [];
        for (const name of selection.names) {
            if (e.IsMaster !== true && (await redisClient.isAILocked(name))) {
                skippedLocked.push(name);
                continue;
            }
            const success = await redisClient.deleteAI(name);
            if (success)
                deleted.push(name);
            else
                missing.push(name);
        }
        const lines = [];
        if (deleted.length > 0) {
            lines.push(`已删除 ${deleted.length} 个 AI：\n${deleted.join("\n")}`);
        }
        if (skippedLocked.length > 0) {
            lines.push(skippedLocked
                .map((name) => getLockedAIMessage(name))
                .join("\n"));
        }
        if (missing.length > 0) {
            lines.push(`未找到：${missing.join("、")}`);
        }
        if (lines.length === 0) {
            message.send(format(Text("没有可删除的 AI。")));
            return;
        }
        message.send(format(Text(lines.join("\n\n"))));
        return;
    }
    // 设置好感度开关
    if (/(\/|#)(开启|启用|关闭|禁用)好感度$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(开启|启用|关闭|禁用)好感度$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启好感度 或 /关闭好感度 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启" || action === "启用";
        await redisClient.setAffectionSwitch(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}好感度功能 !`)));
        return;
    }
    // 设置聊天开关 ,发送开启聊天时, 获取ai列表的第一个ai配置, 并切换到该配置
    if (/(\/|#)(开启|关闭)(全部)?聊天$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(开启|关闭)(全部)?聊天$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启聊天 或 /关闭聊天 进行设置")));
            return;
        }
        const [, , action, isAll] = match;
        const enable = action === "开启";
        if (!e.IsMaster && e.name !== "private.message.create") {
            return;
        }
        if (enable) {
            const aiList = await redisClient.getAIList();
            if (aiList.length === 0) {
                message.send(format(Text("当前没有可用的AI配置，请先添加AI配置！")));
                return;
            }
            const aiInfo = await redisClient.getAIConfig(e.guid);
            const currentAI = await redisClient.getCurrentAI(e.guid);
            if (e.IsMaster !== true &&
                currentAI &&
                (!await redisClient.canUseLockedAI(e.guid, e.name !== "private.message.create", currentAI))) {
                message.send(format(Text(getLockedAIMessage(currentAI))));
                return;
            }
            if (aiInfo.model) {
                message.send(format(Text(`聊天功能已开启，当前AI为 ${aiInfo.model} !`)));
                return;
            }
            const lockedAI = new Set(await redisClient.getLockedAIList());
            const availableAI = e.IsMaster === true
                ? aiList
                : aiList.filter((name) => !lockedAI.has(name));
            if (availableAI.length === 0) {
                message.send(format(Text("没有普通用户可用的 AI 配置。")));
                return;
            }
            await redisClient.switchAI(e.guid, availableAI[0]);
            message.send(format(Text(`已开启聊天功能，当前AI为 ${availableAI[0]} !`)));
        }
        else {
            if (isAll) {
                if (!e.IsMaster) {
                    return;
                }
                // 如果是关闭全部聊天，则清空所有AI配置
                await redisClient.closeAllChat();
                message.send(format(Text("已关闭聊天功能 !")));
            }
            else {
                await redisClient.closeChat(e.guid);
                message.send(format(Text("已关闭聊天功能 !")));
            }
        }
        return;
    }
    // 设置图床开关
    if (/(\/|#)(开启|关闭)图床$/i.test(e.msg)) {
        if (!e.IsMaster) {
            message.send(format(Text("仅管理员可设置全局图床开关。")));
            return;
        }
        const match = e.msg.match(/(\/|#)(开启|关闭)图床$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启图床 或 /关闭图床 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setImageBedSwitch(enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}全局图床功能 !${enable ? "" : "\n当前全部 WebUI 将不再通过链接访问图片。"}`)));
        return;
    }
    const relay = e.msg.match(/^[#\/](开启|关闭)图片中转$/);
    if (relay) {
        if (!e.IsMaster) {
            message.send(format(Text("仅管理员可设置图片中转。")));
            return;
        }
        const enable = relay[1] === "开启";
        const updated = await redisClient.setCurrentAIFlag(e.guid, "imageRelay", enable);
        message.send(format(Text(updated
            ? `已为 ${updated.model} ${relay[1]}图片中转。${enable ? "图片将先上传至图床。" : "图片原链接将直接传给模型。"}`
            : "当前没有可用的 AI 配置。")));
        return;
    }
    // 设置当前 AI 配置的 HTTP 代理开关
    if (/^(\/|#)(开启|关闭)代理$/i.test(e.msg)) {
        if (!e.IsMaster) {
            message.send(format(Text("仅管理员可设置当前 AI 的代理开关。")));
            return;
        }
        const match = e.msg.match(/^(\/|#)(开启|关闭)代理$/i);
        if (!match)
            return;
        const enable = match[2] === "开启";
        if (enable && !String(getAiChatConfigValue().httpProxy || "").trim()) {
            message.send(format(Text("未配置代理地址，请先在 alemon.config.yaml 中填写 aichat.httpProxy。")));
            return;
        }
        const updated = await redisClient.setCurrentAIProxy(e.guid, enable);
        if (!updated) {
            message.send(format(Text("当前没有可用的 AI 配置，无法设置代理。")));
            return;
        }
        const currentAI = (await redisClient.getCurrentAI(e.guid)) || "当前AI";
        message.send(format(Text(`已为 ${currentAI} ${enable ? "开启" : "关闭"}代理。请求该配置时${enable ? "走代理" : "直连"}。`)));
        return;
    }
    // 工具调用专用代理。必须写在「开启工具 <名称>」之前，避免把「代理」当成工具名。
    if (/^(\/|#)(开启|关闭)工具代理$/i.test(e.msg)) {
        if (!e.IsMaster) {
            message.send(format(Text("仅管理员可设置工具代理。")));
            return;
        }
        const match = e.msg.match(/^(\/|#)(开启|关闭)工具代理$/i);
        if (!match)
            return;
        const enable = match[2] === "开启";
        if (enable && !String(getAiChatConfigValue().httpProxy || "").trim()) {
            message.send(format(Text("未配置代理地址，请先在 alemon.config.yaml 中填写 aichat.httpProxy。")));
            return;
        }
        await redisClient.setToolProxySwitch(enable);
        message.send(format(Text(enable
            ? "已开启工具代理。语音、画图、识图等工具请求将走代理，对话本身仍按当前 AI 的代理开关。"
            : "已关闭工具代理。工具请求改回按各自 AI 配置决定是否走代理。")));
        return;
    }
    // 工具下发模式：动态（search_tools 按需加载）/ 全量直传
    if (/^(\/|#)工具搜索模式(动态|全量)$/i.test(e.msg) && e.IsMaster) {
        const full = e.msg.endsWith("全量");
        await redisClient.setToolSearchMode(e.guid, full ? "full" : "dynamic");
        await redisClient.clearLoadedToolNames(e.guid);
        message.send(format(Text(`已切换为${full ? "全量直传" : "动态加载"}工具模式`)));
        return;
    }
    // 设置工具开关
    if (/(\/|#)(开启|关闭)(MCP)?工具$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(开启|关闭)(MCP)?工具$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启工具 或 /关闭工具 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setToolSwitch(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}工具功能 !\n请注意当前模型是否支持工具调用。`)));
        return;
    }
    // 设置聊天频率限制
    if (/(\/|#)(开启|关闭)限制([0-9]+)?$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(开启|关闭)限制([0-9]+)?$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：#开启限制2 或 #关闭限制 进行设置")));
            return;
        }
        const [, , action, numStr] = match;
        if (action === "开启") {
            const limit = Math.max(1, Math.floor(Number(numStr) || 2));
            await redisClient.setChatRateLimit(e.guid, limit);
            message.send(format(Text(`已开启聊天频率限制，每分钟最多接收 ${limit} 条消息，主人除外。\n格式：#开启限制<数量> 修改，#关闭限制 关闭`)));
        }
        else {
            await redisClient.setChatRateLimit(e.guid, 0);
            message.send(format(Text("已关闭聊天频率限制")));
        }
        return;
    }
    // 设置携带的聊天记录条数
    if (/^(\/|#)设置聊天记录\s*(\d+)?$/i.test(e.msg)) {
        if (!e.IsMaster) {
            message.send(format(Text("仅管理员可设置聊天记录条数。")));
            return;
        }
        if (e.name === "private.message.create" ||
            e.Name === "private.message.create") {
            message.send(format(Text("聊天记录条数只对群聊生效，请在群里发送：#设置聊天记录 <0-20>")));
            return;
        }
        const match = e.msg.match(/^(\/|#)设置聊天记录\s*(\d+)?$/i);
        // 不带数字时只提示格式，不能把「空」当成 0 直接关掉
        if (!match || match[2] === undefined) {
            message.send(format(Text("格式：#设置聊天记录 <0-20>\n0 表示不携带，默认 3 条。")));
            return;
        }
        const num = Math.floor(Number(match[2]));
        if (!Number.isFinite(num) || num < 0 || num > 20) {
            message.send(format(Text("格式：#设置聊天记录 <0-20>\n0 表示不携带，默认 3 条。")));
            return;
        }
        const saved = await redisClient.setChatContextCount(e.guid, num);
        message.send(format(Text(saved === 0
            ? "已关闭聊天记录携带，AI 只看到当前这条消息"
            : `已设置为携带最近 ${saved} 条聊天记录（不含当前这条和私聊内容）`)));
        return;
    }
    // 设置图床
    if (/(\/|#)切换图床(.*)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)切换图床(.*)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/切换图床 <图床名称> 进行设置")));
            return;
        }
        const [, , bedName] = match;
        const validBeds = ["R2", "又拍云"];
        if (!validBeds.includes(bedName.trim())) {
            message.send(format(Text(`无效的图床名称！可用图床有：${validBeds.join("、")}。`)));
            return;
        }
        await redisClient.switchImageBed(e.guid, bedName.trim());
        message.send(format(Text(`已切换图床至 ${bedName.trim()} !`)));
        return;
    }
    // 修改指定ai的模型
    if (/(\/|#)修改 ?(.+) ?模型 ?(.+)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)修改 ?(.+) ?模型 ?(.+)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/修改 <AI名称> 模型 <模型名称> 进行设置")));
            return;
        }
        const [, , aiName, modelName] = match;
        const aiList = await redisClient.getAIList();
        if (!aiList.includes(aiName.trim())) {
            message.send(format(Text(`未找到 AI ${aiName.trim()} !`)));
            return;
        }
        if (e.IsMaster !== true &&
            (await redisClient.isAILocked(aiName.trim()))) {
            message.send(format(Text(getLockedAIMessage(aiName.trim()))));
            return;
        }
        await redisClient.switchAI(e.guid, aiName.trim());
        const aiInfo = await redisClient.getAIConfig(e.guid);
        if (!aiInfo.model) {
            message.send(format(Text(`切换失败，未找到 AI ${aiName.trim()} !`)));
            return;
        }
        aiInfo.model = modelName.trim();
        if (aiInfo.provider) {
            const identifier = aiName.trim();
            const separatorIndex = identifier.indexOf("/");
            const storedName = separatorIndex >= 0 ? identifier.slice(separatorIndex + 1) : identifier;
            await redisClient.setProviderAIModel(aiInfo.provider, storedName, aiInfo);
            await redisClient.switchAI(e.guid, identifier);
        }
        else {
            await redisClient.addAI(e.guid, aiName.trim(), aiInfo.host, aiInfo.key, modelName.trim(), "other", aiInfo.apiMode ?? "capi", aiInfo.alias || aiName.trim());
        }
        message.send(format(Text(`已将 AI ${aiName.trim()} 的模型修改为 ${modelName.trim()} !`)));
        return;
    }
    // 切换当前ai的模型
    if (/(\/|#)切换模型 ?(.+)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)切换模型 ?(.+)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/切换模型 <模型名称> 进行设置")));
            return;
        }
        const [, , modelName] = match;
        const aiInfo = await redisClient.switchCurrentAIModel(e.guid, modelName.trim());
        if (!aiInfo) {
            message.send(format(Text(`当前没有可用的 AI 配置！`)));
            return;
        }
        message.send(format(Text(`已将当前 AI 配置的模型 ID 切换为 ${modelName.trim()} !`)));
        return;
    }
    // 拉取当前会话所选 AI 配置的厂商模型列表（仅主人）
    if (/^(\/|#)模型列表$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const config = await redisClient.getAIConfig(e.guid);
        const host = String(config?.host || "").trim();
        const key = String(config?.key || "").trim();
        if (!host || !key) {
            await message.send(format(Text(MODEL_LIST_FAIL_TEXT)));
            return;
        }
        try {
            const models = await fetchProviderModels({
                host,
                key,
                provider: config.provider,
                httpProxy: getAiChatConfigValue().httpProxy,
                useProxy: redisClient.isAIProxyEnabled(config),
            });
            if (!models.length) {
                await message.send(format(Text(MODEL_LIST_FAIL_TEXT)));
                return;
            }
            const body = formatModelListMessage(models, {
                title: "当前配置可用模型",
            });
            await message.send(format(Text(body)));
        }
        catch {
            await message.send(format(Text(MODEL_LIST_FAIL_TEXT)));
        }
        return;
    }
    // 设置识图/OCR 专用 AI（纯文本模型看图时调用）
    if (ocrAICommand.test(e.msg)) {
        const match = e.msg.match(ocrAICommand);
        if (!match) {
            message.send(format(Text("格式错误，请按照：/设置识图ai <AI列表名称>\n查看：/设置识图\n关闭：/设置识图 关闭")));
            return;
        }
        const rawName = (match[5] || "").trim();
        const currentName = await redisClient.getOCRAIName(e.guid);
        const currentConfig = await redisClient.getOCRAIConfig(e.guid);
        // 无参数：查看当前配置
        if (!rawName) {
            if (!currentName) {
                message.send(format(Text("当前未配置识图 AI。\n用法：/设置识图ai <AI列表名称>\n关闭：/设置识图 关闭\n提示：主模型无法看图时（deepseek-v4-pro、gpt-3.5、qwen 文本版等），收到图片会通过 DescribeImage 工具用该配置描述图片。")));
                return;
            }
            message.send(format(Text([
                `当前识图 AI：${currentName}`,
                currentConfig
                    ? `模型：${currentConfig.model}\n主机：${currentConfig.host}`
                    : "警告：该名称在 AI 列表中不存在或配置不完整，请重新设置。",
                "关闭：/设置识图 关闭",
            ].join("\n"))));
            return;
        }
        // 关闭/清空
        if (/^(关闭|清空|清除|无|off|none|null)$/i.test(rawName)) {
            await redisClient.clearOCRAIName(e.guid);
            message.send(format(Text("已关闭识图 AI 配置。")));
            return;
        }
        // 设置到 AI 列表中的某个名称
        const aiList = await redisClient.getAIList();
        if (!aiList.includes(rawName)) {
            message.send(format(Text(`未找到 AI「${rawName}」。请先用 #添加ai 添加，或用 /ai列表 查看可用名称。`)));
            return;
        }
        await redisClient.setOCRAIName(e.guid, rawName);
        const ocrConfig = await redisClient.getOCRAIConfig(e.guid);
        message.send(format(Text([
            `已设置识图 AI 为「${rawName}」`,
            ocrConfig
                ? `模型：${ocrConfig.model}\n主机：${ocrConfig.host}`
                : "",
            "当主模型无法看图时（deepseek-v4-pro、gpt-3.5、qwen 文本版等），收到图片会调用 DescribeImage 工具用此配置描述图片内容。",
        ]
            .filter(Boolean)
            .join("\n"))));
        return;
    }
    // 设置文件消息处理开关
    if (fileMessageCommand.test(e.msg)) {
        const match = e.msg.match(fileMessageCommand);
        const rawArg = ((match && match[2]) || "").trim();
        const current = await redisClient.getFileMessageSwitch(e.guid);
        // 无参数：查看当前状态
        if (!rawArg) {
            message.send(format(Text([
                `文件消息处理：${current === "1" ? "已开启" : "已关闭"}`,
                "开启后，用户发送的文件（含群文件上传、私聊文件、引用中的文件）会交给 AI 处理：文本类文件直接注入内容，其他文件提供下载链接供 AI 按需读取。",
                "开启：/设置文件 开启",
                "关闭：/设置文件 关闭",
            ].join("\n"))));
            return;
        }
        // 开启
        if (/^(开启|打开|启用|on|enable|1)$/i.test(rawArg)) {
            await redisClient.setFileMessageSwitch(e.guid, true);
            message.send(format(Text("已开启文件消息处理，用户发送的文件将交给 AI 处理。")));
            return;
        }
        // 关闭
        if (/^(关闭|关掉|停用|off|disable|0)$/i.test(rawArg)) {
            await redisClient.setFileMessageSwitch(e.guid, false);
            message.send(format(Text("已关闭文件消息处理，文件消息将不再交给 AI。")));
            return;
        }
        message.send(format(Text("格式错误，请使用：/设置文件 开启 或 /设置文件 关闭")));
        return;
    }
    // 设置 CAPI 自动压缩上下文长度
    if (capiContextLimitCommand.test(e.msg)) {
        const match = e.msg.match(capiContextLimitCommand);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/设置AI上下文长度 512k 进行设置")));
            return;
        }
        const [, , , , value, unit] = match;
        const limit = parseContextLimit(value, unit);
        if (!Number.isFinite(limit) || limit <= 0) {
            message.send(format(Text("上下文长度必须大于 0，例如：/设置AI上下文长度 512k")));
            return;
        }
        await redisClient.setCAPIContextLimit(e.guid, limit);
        message.send(format(Text(`已设置 CAPI 上下文长度为 ${formatContextLimit(limit)}，接近 90% 时会自动压缩上下文。`)));
        return;
    }
    // 设置复杂输出开关
    if (/(\/|#)(关闭|开启)复杂(输出|回复)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(关闭|开启)复杂(输出|回复)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启复杂输出 或 /关闭复杂输出 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setComplexOutput(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}复杂输出功能 !`)));
        return;
    }
    // 设置R18开关
    if (/(\/|#)(关闭|禁止|不可以|不允许|开启|可以|允许)(涩涩|色色)$/i.test(e.msg)) {
        if (!e.IsMaster) {
            return;
        }
        const match = e.msg.match(/(\/|#)(关闭|禁止|不可以|不允许|开启|可以|允许)(涩涩|色色)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/禁止涩涩 或 /可以涩涩 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = /(关闭|禁止|不可以|不允许)/.test(action) ? false : true;
        if (!value.baidu?.ak && !value.baidu?.sk && !enable) {
            message.send(format(Text("未配置百度AI审核接口，无法停止涩涩！请在配置文件中添加百度AI的AK和SK。")));
            return;
        }
        await redisClient.setR18Switch(e.guid, enable);
        message.send(format(Text(`已${enable ? "允许" : "禁止"}涩涩功能 !`)));
        return;
    }
    // 设置主动搭话
    if (/(\/|#)关闭心跳$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        await redisClient.clearHeartbeatTask(e.guid);
        await message.send(format(Text("已关闭当前会话的 AI 心跳")));
        return;
    }
    if (/(\/|#)设置心跳\s+(.+)$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const match = e.msg.match(/(\/|#)设置心跳\s+(.+)$/i);
        const parsed = match ? parseHeartbeatTime(match[2]) : null;
        if (!parsed) {
            await message.send(format(Text("格式错误，可使用：#设置心跳 08:00、#设置心跳 30m 或 #设置心跳 2小时")));
            return;
        }
        if (!e.UserId || !e.Platform || (!e.IsPrivate && !e.SpaceId)) {
            await message.send(format(Text("当前消息缺少用户、平台或群聊信息，无法设置心跳")));
            return;
        }
        const existingFixed = await redisClient.getHeartbeatTask(e.guid);
        await redisClient.setHeartbeatTask(stripRandomHeartbeatFields({
            guid: e.guid,
            userID: String(e.UserId),
            platform: String(e.Platform),
            spaceId: String(e.SpaceId || ""),
            isPrivate: e.name === "private.message.create",
            mode: parsed.mode,
            value: parsed.value,
            nextRunAt: parsed.nextRunAt,
            createdAt: Date.now(),
            ...(existingFixed?.aiName ? { aiName: existingFixed.aiName } : {}),
        }));
        await message.send(format(Text(`已设置 AI 心跳：${parsed.mode === "daily" ? `每天 ${parsed.value}` : `每 ${Number(parsed.value) / 60000} 分钟`}，下次触发时间：${new Date(parsed.nextRunAt).toLocaleString("zh-CN")}`)));
        return;
    }
    // ---------- 随机心跳（指令表 v2） ----------
    if (/(\/|#)心跳状态$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const task = await redisClient.getHeartbeatTask(e.guid);
        await message.send(format(Text(formatHeartbeatStatus(task))));
        return;
    }
    if (/(\/|#)开启随机心跳$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const task = await redisClient.getHeartbeatTask(e.guid);
        if (!task || task.mode !== "random") {
            await message.send(format(Text("尚未设置随机心跳，请先使用：#设置随机心跳 15m-2h")));
            return;
        }
        const minMs = Number(task.minMs) || 60 * 1000;
        const maxMs = Number(task.maxMs) || minMs;
        const nextRunAt = computeRandomNextRunAt(Date.now(), minMs, maxMs, task.ceilingMs);
        await redisClient.setHeartbeatTask({
            ...task,
            enabled: true,
            nextRunAt,
        });
        await message.send(format(Text(`已开启随机心跳（${formatDurationMs(minMs)}-${formatDurationMs(maxMs)}），下次：${new Date(nextRunAt).toLocaleString("zh-CN")}`)));
        return;
    }
    if (/(\/|#)关闭随机心跳$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const task = await redisClient.getHeartbeatTask(e.guid);
        if (!task || task.mode !== "random") {
            await message.send(format(Text("当前不是随机心跳，无需关闭；固定心跳请用 #关闭心跳")));
            return;
        }
        await redisClient.setHeartbeatTask({ ...task, enabled: false });
        await message.send(format(Text("已关闭随机心跳（区间配置仍保留）")));
        return;
    }
    if (/(\/|#)设置随机心跳\s+(.+)$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const match = e.msg.match(/(\/|#)设置随机心跳\s+(.+)$/i);
        const range = match ? parseRandomRange(match[2]) : null;
        if (!range) {
            await message.send(format(Text("格式错误，可使用：#设置随机心跳 15m-2h（min≥1m，max≥min）")));
            return;
        }
        if (!e.UserId || !e.Platform || (!e.IsPrivate && !e.SpaceId)) {
            await message.send(format(Text("当前消息缺少用户、平台或群聊信息，无法设置心跳")));
            return;
        }
        const existing = await redisClient.getHeartbeatTask(e.guid);
        const ceilingMs = existing?.mode === "random" && existing.ceilingMs != null
            ? Math.max(existing.ceilingMs, range.maxMs)
            : range.maxMs;
        const nextRunAt = computeRandomNextRunAt(Date.now(), range.minMs, range.maxMs, ceilingMs);
        await redisClient.setHeartbeatTask({
            guid: e.guid,
            userID: String(e.UserId),
            platform: String(e.Platform),
            spaceId: String(e.SpaceId || ""),
            isPrivate: e.name === "private.message.create",
            mode: "random",
            value: `${range.minMs}-${range.maxMs}`,
            minMs: range.minMs,
            maxMs: range.maxMs,
            ownerMinMs: range.minMs,
            ownerMaxMs: range.maxMs,
            ceilingMs,
            enabled: true,
            permissionMode: existing?.mode === "random" && existing.permissionMode
                ? existing.permissionMode
                : "auto",
            nextRunAt,
            createdAt: existing?.createdAt ?? Date.now(),
            ...(existing?.aiName ? { aiName: existing.aiName } : {}),
        });
        await message.send(format(Text(`已设置随机心跳：${formatDurationMs(range.minMs)}-${formatDurationMs(range.maxMs)}（上限 ${formatDurationMs(ceilingMs)}），下次：${new Date(nextRunAt).toLocaleString("zh-CN")}`)));
        return;
    }
    if (/(\/|#)随机心跳上限\s+(.+)$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const match = e.msg.match(/(\/|#)随机心跳上限\s+(.+)$/i);
        const parsed = match ? parseDurationMs(match[2].trim()) : null;
        if (!parsed) {
            await message.send(format(Text("格式错误，可使用：#随机心跳上限 6h")));
            return;
        }
        const task = await redisClient.getHeartbeatTask(e.guid);
        if (!task || task.mode !== "random") {
            await message.send(format(Text("请先 #设置随机心跳 再设置上限")));
            return;
        }
        const maxMs = Number(task.maxMs) || 0;
        if (parsed.ms < maxMs) {
            await message.send(format(Text(`上限须 ≥ 当前区间 max（${formatDurationMs(maxMs)}），可先缩小区间或提高上限`)));
            return;
        }
        await redisClient.setHeartbeatTask({ ...task, ceilingMs: parsed.ms });
        await message.send(format(Text(`已设置随机心跳上限：${formatDurationMs(parsed.ms)}`)));
        return;
    }
    if (/(\/|#)随机心跳下次\s+(.+)$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const match = e.msg.match(/(\/|#)随机心跳下次\s+(.+)$/i);
        const parsed = match ? parseDurationMs(match[2].trim()) : null;
        if (!parsed) {
            await message.send(format(Text("格式错误，可使用：#随机心跳下次 30m")));
            return;
        }
        const task = await redisClient.getHeartbeatTask(e.guid);
        if (!task || task.mode !== "random") {
            await message.send(format(Text("请先 #设置随机心跳")));
            return;
        }
        const nextRunAt = Date.now() + parsed.ms;
        await redisClient.setHeartbeatTask({
            ...task,
            enabled: true,
            nextRunAt,
        });
        await message.send(format(Text(`已指定下次随机心跳：${new Date(nextRunAt).toLocaleString("zh-CN")}（仍为随机模式）`)));
        return;
    }
    if (/(\/|#)随机心跳权限\s+(.+)$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const match = e.msg.match(/(\/|#)随机心跳权限\s+(.+)$/i);
        const mode = match ? parsePermissionMode(match[2]) : null;
        if (!mode) {
            await message.send(format(Text("格式错误，可使用：#随机心跳权限 自动审核 或 #随机心跳权限 完全访问")));
            return;
        }
        const task = await redisClient.getHeartbeatTask(e.guid);
        if (!task || task.mode !== "random") {
            await message.send(format(Text("请先 #设置随机心跳 再设置权限")));
            return;
        }
        await redisClient.setHeartbeatTask({ ...task, permissionMode: mode });
        await message.send(format(Text(`已设置随机心跳权限：${mode === "full" ? "完全访问" : "自动审核"}`)));
        return;
    }
    // 心跳模型：绑定 #ai列表 中的配置，仅心跳触发时使用，不改群当前 AI
    if (/(\/|#)随机心跳模型(?:\s+(.*))?$/i.test(e.msg)) {
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const match = e.msg.match(/(\/|#)随机心跳模型(?:\s+(.*))?$/i);
        const rawArg = String((match && match[2]) || "").trim();
        const task = await redisClient.getHeartbeatTask(e.guid);
        if (!task) {
            await message.send(format(Text("请先设置心跳：#设置随机心跳 15m-2h 或 #设置心跳 30m")));
            return;
        }
        // 无参 / 查看
        if (!rawArg || /^(查看|状态|status)$/i.test(rawArg)) {
            const bound = task.aiName?.trim() || "";
            if (!bound) {
                await message.send(format(Text([
                    formatHeartbeatAILine(undefined),
                    "用法：#随机心跳模型 <名称|序号>",
                    "清除：#随机心跳模型 关闭",
                    "序号以 #ai列表 为准；仅心跳触发时使用，不切换群当前 AI。",
                ].join("\n"))));
                return;
            }
            const boundConfig = await redisClient.getAIListConfig(bound);
            await message.send(format(Text([
                formatHeartbeatAILine(bound),
                isUsableAIConfig(boundConfig)
                    ? `模型：${boundConfig.model}\n主机：${boundConfig.host}`
                    : "警告：该名称在 AI 列表中不存在或配置不完整，心跳将回退群当前 AI。",
                "清除：#随机心跳模型 关闭",
            ].join("\n"))));
            return;
        }
        // 关闭/清除
        if (/^(关闭|清空|清除|无|off|none|null)$/i.test(rawArg)) {
            const { aiName: _cleared, ...rest } = task;
            await redisClient.setHeartbeatTask(rest);
            await message.send(format(Text("已清除心跳模型绑定，心跳将使用群当前 AI。")));
            return;
        }
        const aiList = await redisClient.getAIList();
        const selection = resolveAISelection(rawArg, aiList);
        if (!selection.ok) {
            await message.send(format(Text(`无效序号或名称：${selection.invalid.join("、")}（序号以 #ai列表 为准）`)));
            return;
        }
        if (selection.names.length !== 1) {
            await message.send(format(Text("心跳模型一次只能绑定一套 AI 配置，请指定单个名称或序号。")));
            return;
        }
        const aiName = selection.names[0];
        const aiConfig = await redisClient.getAIListConfig(aiName);
        if (!isUsableAIConfig(aiConfig)) {
            await message.send(format(Text(`AI「${aiName}」不存在或 host/key/model 不完整，无法设为心跳模型。`)));
            return;
        }
        await redisClient.setHeartbeatTask({ ...task, aiName });
        await message.send(format(Text([
            `已设置心跳模型：${aiName}`,
            `模型：${aiConfig.model}`,
            `主机：${aiConfig.host}`,
            "仅心跳触发时使用该配置，不会切换群当前 AI。",
        ].join("\n"))));
        return;
    }
    if (/(\/|#)(关闭|开启)主动(搭话|回复)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(关闭|开启)主动(搭话|回复)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启主动搭话 或 /关闭主动搭话 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setProactiveSwitch(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}主动搭话功能 !`)));
        return;
    }
    // 设置深度思考开关（开启→medium，关闭→none）
    if (/(\/|#)(开启|关闭)深度思考$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(开启|关闭)深度思考$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启深度思考 或 /关闭深度思考 进行设置")));
            return;
        }
        const [, , action] = match;
        const effort = action === "开启" ? "medium" : "none";
        await redisClient.setDeepThoughtEffort(e.guid, effort);
        message.send(format(Text(effort === "none"
            ? "已关闭深度思考功能 !"
            : `已开启深度思考功能（${effort}） !`)));
        return;
    }
    // 查询 / 设置思考深度档位（群聊与私聊均可用；改档位仅主人）
    if (/^(\/|#)思考深度(?:\s+(\S+))?$/i.test(e.msg)) {
        const match = e.msg.match(/^(\/|#)思考深度(?:\s+(\S+))?$/i);
        const levelArg = match?.[2]?.trim();
        if (!levelArg) {
            const current = await redisClient.getDeepThoughtEffort(e.guid);
            message.send(format(Text(`当前思考深度：${current}\n合法值：${listDeepThoughtEffortsText()}`)));
            return;
        }
        if (!e.IsMaster) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        if (!isDeepThoughtEffort(levelArg)) {
            message.send(format(Text(`无效档位。合法值：${listDeepThoughtEffortsText()}`)));
            return;
        }
        const effort = normalizeDeepThoughtEffort(levelArg);
        await redisClient.setDeepThoughtEffort(e.guid, effort);
        message.send(format(Text(effort === "none"
            ? "已关闭深度思考（none）"
            : `已设置思考深度：${effort}`)));
        return;
    }
    // 添加正则规则
    if (/(\/|#)添加正则规则 (.+)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)添加正则规则 (.+)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/添加正则规则 <正则表达式> 进行添加")));
            return;
        }
        const [, , rule] = match;
        const success = await redisClient.addRegexRule(e.guid, rule.trim());
        if (!success) {
            message.send(format(Text("添加失败，规则已存在或正则表达式不合法！")));
            return;
        }
        message.send(format(Text(`正则规则添加成功：${rule.trim()}`)));
        return;
    }
    // 删除正则规则
    if (/(\/|#)(删除|移除)正则规则 (.+)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(删除|移除)正则规则 (.+)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/删除正则规则 <规则序号或内容> 进行删除")));
            return;
        }
        const [, , , ruleOrIndex] = match;
        const success = await redisClient.removeRegexRule(e.guid, ruleOrIndex.trim());
        if (!success) {
            message.send(format(Text("删除失败，未找到该规则！")));
            return;
        }
        message.send(format(Text("正则规则删除成功！")));
        return;
    }
    // 查看正则规则列表
    if (/(\/|#)正则规则列表$/i.test(e.msg)) {
        const rules = await redisClient.getRegexRules(e.guid);
        if (rules.length === 0) {
            message.send(format(Text("当前没有配置任何正则触发规则。")));
            return;
        }
        const ruleList = rules
            .map((rule, index) => `${index + 1}. ${rule}`)
            .join("\n");
        message.send(format(Text(`当前正则触发规则列表：\n${ruleList}`)));
        return;
    }
    // 清空正则规则
    if (/(\/|#)清空正则规则$/i.test(e.msg)) {
        await redisClient.clearRegexRules(e.guid);
        message.send(format(Text("已清空所有正则触发规则！")));
        return;
    }
    // 设置仅艾特触发
    if (/(\/|#)(开启|关闭)仅艾特触发$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(开启|关闭)仅艾特触发$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启仅艾特触发 或 /关闭仅艾特触发 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setAtTriggerSwitch(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}仅艾特触发功能 !`)));
        return;
    }
    // 设置 bot 信息获取方式
    if (/(\/|#)(开启|关闭)bot信息$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(开启|关闭)bot信息$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启bot信息 或 /关闭bot信息 进行设置")));
            return;
        }
        const enable = match[2] === "开启";
        await redisClient.setBotInfoSwitch(e.Platform, enable);
        message.send(format(Text(enable
            ? `已开启当前平台(${e.Platform}) bot 信息接口获取。`
            : `已关闭当前平台(${e.Platform}) bot 信息接口获取，将使用默认账号信息，并在提示词平台信息后标注（故障）。`)));
        return;
    }
    // 获取所有ai工具列表
    if (/(\/|#)工具列表$/i.test(e.msg)) {
        const tools = await redisClient.getAllToolStatus(e.guid);
        log("工具列表：", Object.entries(tools));
        const toolList = Object.entries(tools)
            .map(([tool, status]) => `${tool}: ${status === "0" ? "开启" : "关闭"}`)
            .join("\n");
        message.send(format(Text(`当前工具列表及状态：\n${toolList}`)));
        return;
    }
    // 控制工具提示开关
    if (/(\/|#)(开启|关闭)工具(调用)?提示$/i.test(e.msg)) {
        if (!e.IsMaster) {
            return;
        }
        const match = e.msg.match(/(\/|#)(开启|关闭)工具(调用)?提示$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启工具提示 或 /关闭工具提示 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setToolPromptSwitch(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}工具提示功能 !`)));
        return;
    }
    // 控制工具提示撤回开关
    if (/(\/|#)(开启|关闭)工具(调用)?提示撤回$/i.test(e.msg)) {
        if (!e.IsMaster) {
            return;
        }
        const match = e.msg.match(/(\/|#)(开启|关闭)工具(调用)?提示撤回$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启工具提示撤回 或 /关闭工具提示撤回 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setToolPromptRevokeSwitch(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}工具提示撤回功能 !`)));
        return;
    }
    // 控制工具调用提示详情开关
    if (/(\/|#)(开启|关闭)工具(调用)?提示详情$/i.test(e.msg)) {
        if (!e.IsMaster) {
            return;
        }
        const match = e.msg.match(/(\/|#)(开启|关闭)工具(调用)?提示详情$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启工具提示详情 或 /关闭工具提示详情 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setToolPromptArgsSwitch(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}工具提示详情功能 !`)));
        return;
    }
    // 控制工具调用前 content 发送开关
    if (/(\/|#)(开启|关闭)工具调用内容$/i.test(e.msg)) {
        if (!e.IsMaster) {
            return;
        }
        const match = e.msg.match(/(\/|#)(开启|关闭)工具调用内容$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启工具调用内容 或 /关闭工具调用内容 进行设置")));
            return;
        }
        const [, , action] = match;
        const enable = action === "开启";
        await redisClient.setToolCallContentSwitch(e.guid, enable);
        message.send(format(Text(`已${enable ? "开启" : "关闭"}工具调用内容发送功能 !`)));
        return;
    }
    // 控制 agent 和服务器管理工具权限
    const agentSwitch = e.msg.match(AGENT_SWITCH_COMMAND);
    if (agentSwitch) {
        if (e.IsMaster !== true) {
            await message.send(format(Text("该指令仅主人可用")));
            return;
        }
        const enable = agentSwitch[1] === "开启";
        const mode = await redisClient.redis.get(sessionPermissionKey(e.guid));
        await redisClient.setAgentSwitch(e.guid, enable);
        const shared = hasGroupFullAccess(e, mode || "");
        const notice = shared
            ? "本群完全访问仍生效，普通成员可使用已授权的工具。" +
                (enable ? "" : "如需撤销，请发送 #设置权限 自动审核。")
            : "";
        await message.send(format(Text(`已${agentSwitch[1]}当前会话的 Agent。${notice}`)));
        return;
    }
    // 控制工具开关
    if (/(\/|#)(开启|关闭)工具(.*)$/i.test(e.msg)) {
        if (!e.IsMaster) {
            return;
        }
        const match = e.msg.match(/(\/|#)(开启|关闭)工具(.*)$/i);
        if (!match) {
            message.send(format(Text("格式错误，请按照 格式：/开启工具 <工具名称> 或 /关闭工具 <工具名称> 进行设置")));
            return;
        }
        const [, , action, toolName] = match;
        const enable = action === "开启";
        if (enable) {
            redisClient.enableTool(e.guid, toolName.trim());
        }
        else {
            {
                redisClient.disableTool(e.guid, toolName.trim());
            }
        }
        message.send(format(Text(`已${enable ? "开启" : "关闭"}工具 ${toolName.trim()} !`)));
        return;
    }
    // 设置渲染精度（中:80%, 高:100%, 超高:120%）
    if (/(\/|#)设置渲染精度\s*(中|高|超高)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)设置渲染精度\s*(中|高|超高)$/i);
        if (!match)
            return;
        const level = match[2];
        await redisClient.setRenderPrecision(e.guid, level);
        const scaleMap = { "中": "80%", "高": "100%", "超高": "120%" };
        message.send(format(Text(`已设置渲染精度为 ${level} (${scaleMap[level]})`)));
        return;
    }
    next();
});

export { res as default };
