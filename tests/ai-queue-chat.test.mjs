import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { redisTestOptions, startIsolatedRedis } from "./helpers/isolated-redis.mjs";

const url = (file) => new URL("../lib/" + file + ".js", import.meta.url).href;
const model = { host: "http://example.invalid", key: "test", model: "chat", systemPrompt: "" };
const turn = (guid, UserId, msg, extra = {}) => ({
  guid, UserId, msg, nickname: UserId, name: "message.create", ChannelId: guid, Platform: "onebot",
  bot: { user_id: "bot" }, atBot: true, at: true, value: {}, sent: [], next: 0, ...extra,
});
const pause = () => {
  const entered = Promise.withResolvers(), released = Promise.withResolvers();
  return {
    entered: entered.promise, resume: released.resolve,
    wait: () => { entered.resolve(); return released.promise; },
  };
};
const requests = [];
let reply, prepare, thirdParty;
const send = (event) => async (payload) => {
  const text = Array.isArray(payload) ? payload.map((part) => part.value).join("") : payload;
  event.sent.push(text);
  await event.onSend?.(text);
  return [];
};

test("聊天入口与持锁、补充消息、排队和停止指令联调", { ...redisTestOptions, timeout: 30000 }, async (t) => {
  const redis = await startIsolatedRedis(t);
  const named = (file, namedExports) => mock.module(url(file), { namedExports });
  named("redis", { redis });
  mock.module("alemonjs", { namedExports: {
    getConfigValue: () => ({}),
    format: (...items) => items,
    MessageDirect: { create: () => ({ sendToChannel: async () => [], sendToUser: async () => [] }) },
    Text: (value) => ({ value }), Mention: (value) => ({ value }), Image: String, Audio: String,
    ImageFile: String, ImageURL: String, useClient: () => [], useMessage: (e) => [{ send: send(e), sendText: send(e) }],
  } });
  mock.module("@alemonjs/onebot", { namedExports: { API: class {} } });
  named("s3", { uploadImageToR2: async (item) => item });
  named("api/tool-session-controller", { toolSessionController: {
    handleMessage: (event) => thirdParty?.(event) ?? false,
    getPermission: async () => "auto", getCurrentTool: async () => null,
  } });
  named("api/loadSkill", { loadSkills: () => [] });
  const tools = Array.from({ length: 50 }, (_, index) => ({
    type: "function", function: { name: "Tool" + index, description: "test" },
  }));
  named("api/aitools", { tools, availableTools: {}, bindToolCallPermissions: () => {}, removePublicIpFromOutput: (value) => value });
  named("api/gpt-image-delivery", { prepareGPTImage: async () => ({}) });
  named("api/xianyu-game", { buildXianyuGameSession: () => ({}) });
  named("api/opencode", { abortOpencodeRuns: async () => ({ aborted: 0 }) });
  named("api/codex", { abortCodexRuns: async () => ({ aborted: 0 }) });
  named("config/app", { getAiChatConfigValue: () => ({}) });
  named("routes/commands", { commandChildren: [], executeAlemonCommand: async () => ({}) });
  named("response/speech/res", {
    isSpeechConfigCommand: () => false, handleSpeechMessage: async () => false, getSpeechSessionKey: () => "",
  });
  named("response/add-ai/res", { handleAddAIMessage: async () => false });
  named("response/switch-ai/res", { handleSwitchAIMessage: async () => false });
  named("response/zreply/tools", {
    removeThinkContent: (v) => v, parseAIReply: (v) => v,
    sendAIReplyToOutput: async (output, value) => {
      if (output.sendAIReply) await output.sendAIReply({ replyMessages: [{ text: value }] });
      else await output.sendText(value);
      return true;
    },
  });
  mock.module("openai", { defaultExport: class {
    chat = { completions: { create: async (params) => {
      requests.push(structuredClone(params.messages));
      const last = params.messages.at(-1).content;
      const content = await reply?.(last) ?? "答 " + last;
      if (params.stream) return (async function* () {
        yield { choices: [{ delta: { content }, finish_reason: "stop" }] };
      })();
      return { choices: [{ message: { role: "assistant", content } }] };
    } } };
  } });
  globalThis.onResponse = (_, handler) => handler;
  globalThis.onMiddleware = (_, handler) => handler;
  globalThis.onSelects = (events) => events;
  globalThis.format = (...items) => items;
  globalThis.logger = console;

  const { default: db } = await import(url("config"));
  let rateChecks = 0;
  Object.assign(db, {
    getAIConfig: async () => model, getCurrentAI: async () => null,
    getChatRateLimit: async () => 0, checkChatRateLimit: async () => { rateChecks++; return true; },
    getAtTriggerSwitch: async () => "0", getProactiveSwitch: async () => "1",
    isAIProxyEnabled: () => false, markFollowupWatch: async () => {},
    getRelevantMemoryContext: async () => "", getToolSwitch: async () => "0", getBotInfoSwitch: async () => "0",
  });
  const { shouldSkipAIReply, passesReplyChance, getChatConfig } = await import(url("response/zreply/getChatConfig"));
  named("response/zreply/getChatConfig", {
    shouldSkipAIReply, passesReplyChance, bindDescribeImageUrl: () => {}, getDeepThoughtReasoning: () => ({}),
    getChatConfig: async (e) => e.realPrompt ? getChatConfig(e) : ({
      config: model, historyMessages: await db.getAIChatHistory(e.guid),
      systemPrompt: "", userPermissionPrompt: "", botIdentityPrompt: "", botName: "助手",
      toolConfig: { toolSwitch: "0", toolSearchMode: "full", cApiToolList: [], allToolList: [] },
    }),
    buildUserMessage: async (e) => {
      e.builds = (e.builds || 0) + 1;
      await prepare?.(e);
      return { role: "user", content: e.msg };
    },
  });
  const { default: handle } = await import(url("response/ai-chat/res"));
  const { default: stop } = await import(url("response/stop/res"));
  const chat = (e) => handle(e, () => { e.next++; });
  const reset = () => {
    requests.length = 0;
    rateChecks = 0;
    reply = prepare = thirdParty = undefined;
  };

  await t.test("聊天准备阶段为 50 个工具批量读取一次，直接调用和工具搜索共用当前群的禁用项", async (st) => {
    reset();
    const bulk = st.mock.method(redis, "mget"), single = st.mock.method(redis, "get");
    await db.disableTool("permission", "Tool3");
    const first = await getChatConfig(turn("permission", "A", "第一轮"));
    assert.equal(bulk.mock.callCount(), 1);
    assert.equal(bulk.mock.calls[0].arguments.length, 50);
    assert.equal(single.mock.calls.filter((call) => call.arguments[0].startsWith("ai:tool:disable:")).length, 0);
    assert.deepEqual(first.toolConfig.disabledToolNames, ["Tool3"]);
    assert.equal(first.toolConfig.cApiToolList.length, 49);
    assert.equal(first.toolConfig.cApiToolList.some((tool) => tool.function.name === "Tool3"), false);
    const other = await getChatConfig(turn("permission-other", "A", "另一群"));
    assert.equal(other.toolConfig.cApiToolList.length, 50);
    assert.deepEqual(other.toolConfig.disabledToolNames, []);
    await db.enableTool("permission", "Tool3");
    await db.disableTool("permission", "Tool10");
    const second = await getChatConfig(turn("permission", "B", "第二轮"));
    assert.deepEqual(second.toolConfig.disabledToolNames, ["Tool10"]);
    assert.equal(bulk.mock.callCount(), 3);
  });

  await t.test("经过配置和平台中间件后只派发一次，排队模型能看到前文但看不到后来消息", async () => {
    reset();
    const { default: configure } = await import(url("middleware/ai-config"));
    const { default: receive } = await import(url("middleware/mw"));
    const guid = "ingress", waiting = Promise.withResolvers();
    const message = (msg, MessageId) => turn(guid, "A", msg, {
      BotId: "bot", IsAtMe: true, MessageId, MessageText: msg, realPrompt: true, onSend: waiting.resolve,
    });
    const incoming = (e, handler = () => {}) => configure(e, () => receive(e, () => handler(e)));
    await incoming(message("先前的发言", "1"));
    await db.acquireAIToolLoop(guid, "system", "onebot", "background", false);
    const current = incoming(message("排队问题", "2"), chat);
    await waiting.promise;
    await incoming(message("排队问题", "2"), chat);
    await incoming(message("后来的发言", "3"));
    await db.releaseAIToolLoop(guid, "system", "onebot", "background");
    await current;
    assert.equal(requests.length, 1);
    assert.equal(rateChecks, 1);
    assert.match(requests[0][0].content, /先前的发言/);
    assert.doesNotMatch(requests[0][0].content, /排队问题|后来的发言/);
    assert.deepEqual((await db.getChatContext(guid, "onebot", 10)).map((m) => m.text),
      ["先前的发言", "排队问题", "后来的发言"]);
  });

  await t.test("第一条还在准备时后来的消息不插队，发完回复并写完历史才开始下一条", async () => {
    reset();
    const sending = pause(), firstGate = pause();
    const first = turn("order", "A", "甲", { onSend: () => sending.wait() });
    const bQueued = Promise.withResolvers(), cQueued = Promise.withResolvers();
    const b = turn("order", "B", "乙", { onSend: (text) => bQueued.resolve(text) });
    const c = turn("order", "C", "丙", { onSend: (text) => cQueued.resolve(text) });
    thirdParty = async (e) => { if (e === first) await firstGate.wait(); return false; };
    const firstRun = chat(first);
    await firstGate.entered;
    const secondRun = chat(b), thirdRun = chat(c);
    firstGate.resume();
    await sending.entered;
    assert.match(await bQueued.promise, /第 1 位/);
    assert.match(await cQueued.promise, /第 2 位/);
    assert.equal((await db.getAIToolLoopState("order", "onebot")).userID, "A");
    assert.equal(requests.length, 1);
    const independent = turn("other", "B", "另一群");
    await chat(independent);
    assert.deepEqual(independent.sent, ["答 另一群"]);
    sending.resume();
    await Promise.all([firstRun, secondRun, thirdRun]);
    assert.deepEqual(requests.map((list) => list.at(-1).content), ["甲", "另一群", "乙", "丙"]);
    assert.equal(requests[2].at(-2).content, "答 甲");
    assert.equal(requests[3].at(-2).content, "答 乙");
    assert.deepEqual([first, b, c].map((e) => e.next), [1, 1, 1]);
    assert.equal(await db.getAIToolLoopState("order", "onebot"), null);
  });

  await t.test("同一人追加两次都交给本轮，其他用户只进入独立回合", async () => {
    reset();
    const generating = pause();
    reply = async (last) => { if (last === "提问") await generating.wait(); };
    const first = turn("append", "A", "提问");
    const main = chat(first);
    await generating.entered;
    const b = turn("append", "B", "别人的问题");
    const other = chat(b);
    const x = turn("append", "A", "补充一"), y = turn("append", "A", "补充二");
    await Promise.all([chat(x), chat(y)]);
    assert.equal(x.sent.length + y.sent.length, 1);
    generating.resume();
    await Promise.all([main, other]);
    assert.equal(requests.length, 3);
    assert.match(requests[1].at(-2).content, /补充引导.*\n补充一/);
    assert.match(requests[1].at(-1).content, /补充二/);
    assert.doesNotMatch(JSON.stringify(requests[1]), /别人的问题/);
    assert.equal(requests[2].at(-1).content, "别人的问题");
    assert.equal(first.sent.length, 1);
    assert.equal(b.sent.at(-1), "答 别人的问题");
  });

  await t.test("同一人补充附件时前一轮结束，附件独立处理一次且不会混入下一位", async () => {
    reset();
    const generating = pause(), uploading = pause();
    const first = turn("late", "A", "第一条");
    const attachment = turn("late", "A", "图片");
    reply = async (last) => { if (last === "第一条") await generating.wait(); };
    prepare = async (e) => { if (e === attachment) await uploading.wait(); };
    const main = chat(first);
    await generating.entered;
    const added = chat(attachment);
    await uploading.entered;
    generating.resume();
    await main;
    uploading.resume();
    await added;
    assert.equal(attachment.builds, 1);
    assert.deepEqual(attachment.sent, ["答 图片"]);
    assert.deepEqual(requests.map((items) => items.at(-1).content), ["第一条", "图片"]);
    assert.deepEqual(await db.getAIGuidanceMessages("late", "onebot"), []);
  });

  await t.test("等待期间本人可以取消，其他成员、其他群和正在执行的任务不受影响", async () => {
    reset();
    const generating = pause(), queued = Promise.withResolvers(), next = Promise.withResolvers();
    reply = async (last) => { if (last === "执行") await generating.wait(); };
    const a = turn("cancel", "A", "执行");
    const b = turn("cancel", "B", "取消我", { onSend: queued.resolve });
    const c = turn("cancel", "C", "下一位", { onSend: next.resolve });
    const active = chat(a);
    await generating.entered;
    const pending = chat(b), after = chat(c);
    await Promise.all([queued.promise, next.promise]);
    const wrongGroup = turn("wrong", "B", "#停止任务");
    await stop(wrongGroup);
    assert.match(wrongGroup.sent[0], /没有正在运行/);
    const cancel = turn("cancel", "B", "#停止任务");
    await stop(cancel);
    assert.match(cancel.sent[0], /取消你的 1 条排队消息/);
    await pending;
    assert.equal(b.builds, undefined);
    assert.equal((await db.getAIToolLoopState("cancel", "onebot")).userID, "A");
    generating.resume();
    await Promise.all([active, after]);
    assert.deepEqual(requests.map((items) => items.at(-1).content), ["执行", "下一位"]);
    assert.equal(c.sent.at(-1), "答 下一位");
  });

  await t.test("平台重复投递只计一次额度，重复文字不同 ID、不同平台以及空 ID 都保留", async () => {
    reset();
    const msg = (MessageId, Platform = "onebot") => turn("dup", "A", "同样的内容", { MessageId, Platform });
    await Promise.all(Array.from({ length: 8 }, () => chat(msg("id1"))));
    assert.equal(rateChecks, 1);
    assert.equal(requests.length, 1);
    await chat(msg("id2"));
    await chat(msg("id1", "scbbs"));
    await chat(msg(""));
    await chat(msg(""));
    assert.equal(requests.length, 5);
  });

  await t.test("平台的空艾特列表与未艾特一致，只有真实提及他人才走额外判断", async (st) => {
    st.mock.method(Math, "random", () => 0.15);
    const event = { name: "message.create", at: [] };
    assert.equal(passesReplyChance(event, "1"), false);
    assert.equal(passesReplyChance({ ...event, at: [{ data: { qq: "B" } }] }, "1"), true);
    assert.equal(passesReplyChance({ ...event, at: [{ data: { qq: "B" } }] }, "0"), false);
    assert.equal(passesReplyChance({ ...event, atBot: true }, "0"), true);
  });

  await t.test("空艾特和不触发的普通发言不进队列，显式艾特不受概率影响", async (st) => {
    reset();
    const generating = pause();
    st.mock.method(Math, "random", () => 0.99);
    reply = async (last) => { if (last === "正在执行") await generating.wait(); };
    const running = chat(turn("gate", "A", "正在执行", { at: false }));
    await generating.entered;
    const empty = turn("gate", "A", "   ");
    const ordinary = turn("gate", "B", "普通发言", { atBot: false, at: false });
    await chat(empty);
    await chat(ordinary);
    assert.equal(ordinary.sent.length + empty.sent.length, 0);
    assert.equal(rateChecks, 1);
    generating.resume();
    await running;
    assert.equal(requests.length, 1);
  });

  await t.test("后台锁占用时排队序号准确，取消队首不影响下一人", async () => {
    reset();
    const guid = "external";
    await db.acquireAIToolLoop(guid, "system", "onebot", "heartbeat", false);
    const first = Promise.withResolvers(), second = Promise.withResolvers();
    const a = turn(guid, "A", "等待", { onSend: first.resolve });
    const b = turn(guid, "B", "继续", { onSend: second.resolve });
    const pending = chat(a);
    assert.match(await first.promise, /第 1 位/);
    const after = chat(b);
    assert.match(await second.promise, /第 2 位/);
    await stop(turn(guid, "A", "#停止任务"));
    await pending;
    assert.equal(await db.releaseAIToolLoop(guid, "system", "onebot", "heartbeat"), true);
    await after;
    assert.equal(a.builds, undefined);
    assert.equal(requests.length, 1);
    assert.equal(b.sent.length, 2);
    assert.equal(b.sent.at(-1), "答 继续");
  });

  await t.test("同一条已触发的消息排队后不再抽取概率，提示失败也能处理", async (st) => {
    reset();
    const generating = pause(), queued = Promise.withResolvers();
    let chance = 0;
    st.mock.method(Math, "random", () => chance++ === 0 ? 0.02 : 0.96);
    reply = async (last) => { if (last === "当前任务") await generating.wait(); };
    const active = chat(turn("probability", "A", "当前任务"));
    await generating.entered;
    const b = turn("probability", "B", "已触发", {
      at: false, atBot: false, onSend: (text) => {
        if (text.includes("排队") || text.includes("队列")) { queued.resolve(); throw new Error("模拟提示发送失败"); }
      },
    });
    const next = chat(b);
    await queued.promise;
    generating.resume();
    await Promise.all([active, next]);
    assert.equal(chance, 1);
    assert.equal(requests.length, 2);
    assert.equal(b.sent.at(-1), "答 已触发");
  });

  await t.test("网页普通回复和流式回复同时发起都能拿到各自的结果，面板历史并发追加不丢失", async () => {
    reset();
    const panel = await import(url("panel/chat"));
    const generating = pause(), events = [];
    reply = async (last) => { if (last === "面板一") await generating.wait(); };
    const first = panel.sendPanelChatMessage("panel", "A", "甲", "面板一");
    await generating.entered;
    const second = panel.sendPanelChatMessageStream("panel", "B", "乙", "面板二", (e) => events.push(e));
    while (!(await panel.getPanelChatMessages("panel", "B")).length) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(requests.length, 1);
    generating.resume();
    const [a, b] = await Promise.all([first, second]);
    assert.deepEqual(a.messages.map((m) => m.text), ["答 面板一"]);
    assert.deepEqual(b.messages.map((m) => m.text), ["答 面板二"]);
    assert.deepEqual(events.filter((e) => e.type === "delta").map((e) => e.text), ["答 面板二"]);
    assert.equal(events.filter((e) => e.type === "done").length, 1);
    assert.deepEqual((await panel.getPanelChatMessages("panel", "A")).map((m) => m.text), ["面板一", "答 面板一"]);
    assert.deepEqual((await panel.getPanelChatMessages("panel", "B")).map((m) => m.text), ["面板二", "答 面板二"]);
    const entries = Array.from({ length: 30 }, (_, i) => ({ name: "A", from: "user", text: String(i), time: "" }));
    await Promise.all(entries.map((entry) => panel.appendPanelChatMessages("writes", "A", [entry])));
    const saved = await panel.getPanelChatMessages("writes", "A");
    assert.equal(saved.length, 30);
    assert.deepEqual(new Set(saved.map((m) => m.text)), new Set(entries.map((m) => m.text)));
    await panel.appendPanelChatMessages("writes", "A", [...entries, ...entries]);
    assert.equal((await panel.getPanelChatMessages("writes", "A")).length, 80);
  });

  await t.test("聊天繁忙保留到期的一次任务、每日任务和心跳，重叠轮询只领取一次", async () => {
    reset();
    const { runScheduledAITasks: tick } = await import(url("scheduler"));
    const now = Date.now();
    const base = { platform: "onebot", userID: "A", spaceId: "S", isPrivate: false };
    const once = await db.createScheduledAITask({ ...base, guid: "once", runAt: now - 1000, prompt: "单次", repeat: "once" });
    const daily = await db.createScheduledAITask({ ...base, guid: "daily", runAt: now - 1000, prompt: "每日", repeat: "daily" });
    const heartbeat = { ...base, guid: "heartbeat", mode: "interval", value: 60000, nextRunAt: now - 1000 };
    await db.setHeartbeatTask(heartbeat);
    for (const task of [once, daily, heartbeat]) {
      await db.acquireAIToolLoop(task.guid, "B", task.platform, "active", false);
    }
    await tick();
    assert.equal(requests.length, 0);
    assert.deepEqual(await db.getScheduledAITasks("once"), [once]);
    assert.deepEqual(await db.getScheduledAITasks("daily"), [daily]);
    assert.deepEqual(await db.getHeartbeatTask("heartbeat"), heartbeat);
    for (const task of [once, daily, heartbeat]) {
      await db.releaseAIToolLoop(task.guid, "B", task.platform, "active");
    }
    await Promise.all([tick(), tick()]);
    await tick();
    assert.deepEqual(requests.map((messages) => messages.at(-1).content).sort(),
      ["定时任务：单次", "定时任务：每日", "定时任务：心跳"].sort());
    assert.deepEqual(await db.getScheduledAITasks("once"), []);
    assert.ok((await db.getScheduledAITasks("daily"))[0].runAt > now);
    assert.equal((await db.getHeartbeatTask("heartbeat")).nextRunAt, heartbeat.nextRunAt + heartbeat.value);
    assert.equal(await db.claimScheduledAITask(once), false);
    assert.equal(await db.claimScheduledAITask(daily, now), false);
    assert.equal(await db.claimHeartbeatTask(heartbeat, now), false);
    await db.deleteScheduledAITask(daily.guid, daily.id);
    await db.clearHeartbeatTask(heartbeat.guid);
    assert.equal(await db.claimHeartbeatTask(heartbeat, now), false);
    assert.equal(await db.getHeartbeatTask("heartbeat"), null);
  });

  await t.test("停止正在上传的补充消息及其后续同人请求，不会在附件完成后重新启动", async () => {
    reset();
    const generating = pause(), uploading = pause();
    const first = turn("stop-attachment", "A", "执行");
    const attachment = turn("stop-attachment", "A", "附件");
    const later = turn("stop-attachment", "A", "还有一条");
    const other = turn("stop-attachment", "B", "其他成员");
    reply = async (last) => { if (last === "执行") await generating.wait(); };
    prepare = async (e) => { if (e === attachment) await uploading.wait(); };
    const active = chat(first);
    await generating.entered;
    const pending = chat(attachment);
    await uploading.entered;
    const rest = chat(later), next = chat(other);
    const cancel = turn("stop-attachment", "A", "#停止任务");
    await stop(cancel);
    assert.match(cancel.sent[0], /已停止当前这轮 AI 回复.*已取消你的 2 条排队消息/);
    await Promise.all([active, pending, rest, next]);
    uploading.resume();
    generating.resume();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(requests.map((messages) => messages.at(-1).content), ["执行", "其他成员"]);
    assert.equal(first.sent.length + attachment.sent.length + later.sent.length, 0);
    assert.equal(other.sent.at(-1), "答 其他成员");
  });

  await t.test("清空对话取消本会话旧请求，即使正在发消息也不再写回历史", async () => {
    reset();
    const sending = pause(), queued = Promise.withResolvers();
    const first = turn("clear", "A", "旧请求", { onSend: () => sending.wait() });
    const b = turn("clear", "B", "不应执行", { onSend: queued.resolve });
    const current = chat(first);
    await sending.entered;
    const waiting = chat(b);
    await queued.promise;
    await db.clearAIChatHistory("clear");
    await chat(turn("unaffected", "C", "不受影响"));
    sending.resume();
    await Promise.all([current, waiting]);
    assert.equal(requests.length, 2);
    assert.deepEqual(await db.getAIChatHistory("clear"), []);
    assert.equal((await db.getAIChatHistory("unaffected")).length, 2);
    await chat(turn("clear", "A", "新请求"));
    assert.deepEqual((await db.getAIChatHistory("clear")).map((m) => m.content), ["新请求", "答 新请求"]);
  });

  await t.test("上游失败明确提示未处理的补充消息，不重放也不混入下一位", async () => {
    reset();
    const generating = pause();
    reply = async (last) => {
      if (last !== "故障") return;
      await generating.wait();
      throw Object.assign(new Error("secret not for users"), { status: 401 });
    };
    const first = turn("failure", "A", "故障");
    const current = chat(first);
    await generating.entered;
    await chat(turn("failure", "A", "追加问题"));
    const next = chat(turn("failure", "B", "下一位"));
    generating.resume();
    await Promise.all([current, next]);
    assert.equal(requests.length, 2);
    assert.match(first.sent[0], /401.*1 条补充消息未处理/);
    assert.doesNotMatch(first.sent[0], /secret/);
    assert.doesNotMatch(JSON.stringify(requests[1]), /追加问题/);
  });

  await t.test("按实际会话匹配仅艾特与正则，闲聊不占额度，限流保留下一条消息订阅", async (st) => {
    reset();
    const guid = "real-guid";
    const real = Object.getPrototypeOf(db);
    for (const name of ["getAtTriggerSwitch", "getChatRateLimit", "checkChatRateLimit"]) {
      st.mock.method(db, name, real[name].bind(db));
    }
    const msg = (text, extra = {}) => turn(guid, "A", text, {
      ChannelId: "different-channel", atBot: false, at: false, ...extra,
    });
    await db.setChatRateLimit(guid, 1);
    await db.setAtTriggerSwitch(guid, true);
    await db.addRegexRule(guid, "^触发");
    await chat(msg("闲聊"));
    await chat(msg("闲聊2"));
    await chat(msg("触发一次"));
    assert.equal(requests.length, 1);
    await db.subscribeNextUserMessage(guid, "A", "onebot");
    const denied = msg("现在超限");
    await chat(denied);
    assert.equal(denied.rateLimited, true);
    assert.equal(await db.hasNextUserMessageSubscription(guid, "A", "onebot"), true);
    await db.setChatRateLimit(guid, 0);
    const subscribed = msg("关闭限制后");
    await chat(subscribed);
    assert.equal(subscribed.nextUserMessageSubscriptionTriggered, true);
    assert.equal(await db.hasNextUserMessageSubscription(guid, "A", "onebot"), false);
    await chat(msg("不应再次触发"));
    await chat(msg("主动提问", { atBot: true, at: true }));
    assert.deepEqual(requests.map((messages) => messages.at(-1).content), ["触发一次", "关闭限制后", "主动提问"]);
  });

  await t.test("自动压缩时保留当前问题，归档期间并发追加的历史不会被旧快照覆盖", async (st) => {
    reset();
    const guid = "context-compression";
    await db.setCAPIContextLimit(guid, 500);
    await db.addAIChatHistory(guid, { role: "user", content: "旧记录".repeat(900) });
    prepare = async () => db.addAIChatHistory(guid, { role: "assistant", content: "准备期间写入" });
    const archive = db.archiveAIChatHistory.bind(db);
    const call = st.mock.method(db, "archiveAIChatHistory", async (...args) => {
      const result = await archive(...args);
      await db.addAIChatHistory(guid, { role: "assistant", content: "归档期间写入" });
      return result;
    });
    const question = turn(guid, "A", "当前问题");
    await chat(question);
    assert.equal(call.mock.callCount(), 1);
    assert.equal(requests.length, 1);
    const stored = (await db.getAIChatHistory(guid)).map((item) => item.content);
    assert.deepEqual({
      last: requests[0].at(-1).content,
      reply: question.sent.at(-1),
      added: stored.filter((text) => text.endsWith("期间写入")),
    }, { last: "当前问题", reply: "答 当前问题", added: ["准备期间写入", "归档期间写入"] });
  });
});
