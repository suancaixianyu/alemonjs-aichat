import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { redisTestOptions, startIsolatedRedis } from "./helpers/isolated-redis.mjs";

const url = (file) => new URL("../lib/" + file + ".js", import.meta.url).href;

test("独立 Redis 实例上的 AI 会话并发", redisTestOptions, async (t) => {
  const redis = await startIsolatedRedis(t);
  mock.module(url("redis"), { namedExports: { redis } });
  const { default: db } = await import(url("config"));
  const ids = Array.from({ length: 30 }, (_, i) => i);

  await t.test("并发追加、读取互斥，附带的多模态内容保持原样", async () => {
    const guid = "guidance";
    const args = [guid, "onebot", "turn"];
    assert.equal(await db.acquireAIToolLoop(guid, "A", "onebot", "turn"), true);
    const payload = (i) => ({ i, capiMessage: { role: "user", content: [{ type: "text", text: "消息" + i }], images: [] } });
    const add = (i) => db.addAIGuidanceMessage(guid, payload(i), "onebot", "turn", "A");
    const counts = await Promise.all(ids.map(add));
    assert.deepEqual(counts, ids.map((i) => i + 1));
    assert.deepEqual(await db.getAIGuidanceMessages(guid, "onebot"), ids.map(payload));
    const reads = await Promise.all([0, 1, 2].map(() => db.drainAIGuidanceMessages(...args)));
    assert.deepEqual(reads.map((items) => items.length), [30, 0, 0]);
    assert.deepEqual(reads.flat(), ids.map(payload));
    assert.equal(await add(31), 1);
    assert.deepEqual(await db.drainAIGuidanceMessages(...args, true), [payload(31)]);
    assert.equal(await add(32), 1);
    assert.deepEqual(await db.drainAIGuidanceMessages(...args, true), [payload(32)]);
    assert.deepEqual(await db.drainAIGuidanceMessages(...args, true), []);
    assert.equal(await add(33), 0);
    assert.equal((await db.getAIToolLoopState(guid, "onebot")).acceptingGuidance, false);
    assert.equal(await db.releaseAIToolLoop(guid, "A", "onebot", "turn"), true);
  });

  await t.test("并发追加历史不会覆盖之前的批次，工具与结果始终配对", async () => {
    const guid = "history";
    const batch = (i) => [
      { role: "user", content: "问题" + i },
      { role: "assistant", content: "", tool_calls: [{ id: "call" + i, type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "call" + i, content: "结果" + i },
    ];
    await Promise.all(ids.map((i) => db.addAIChatHistoryBatch(guid, batch(i))));
    const stored = await db.getAIChatHistory(guid);
    assert.equal(stored.length, ids.length * 3);
    assert.equal(new Set(stored.filter((m) => m.role === "user").map((m) => m.content)).size, ids.length);
    for (let offset = 0; offset < stored.length; offset += 3) {
      const i = Number(stored[offset].content.slice(2));
      assert.equal(stored[offset + 1].tool_calls[0].id, "call" + i);
      assert.equal(stored[offset + 2].tool_call_id, "call" + i);
    }
  });

  await t.test("同一发言人的旧轮次不能追加、取走或释放下一轮，其他用户也不能追加", async () => {
    const guid = "user-lock", platform = "onebot";
    const take = (id) => db.acquireAIToolLoop(guid, "A", platform, id);
    const release = (id) => db.releaseAIToolLoop(guid, "A", platform, id);
    const append = (id, user) => db.addAIGuidanceMessage(guid, { user }, platform, id, user);
    assert.equal(await take("old"), true);
    assert.equal(await take("new"), false);
    assert.equal(await append("old", "A"), 1);
    assert.equal(await release("old"), true);
    assert.equal(await take("new"), true);
    assert.equal(await append("old", "A"), 0);
    assert.equal(await append("new", "B"), 0);
    assert.equal(await append("new", "A"), 1);
    await assert.rejects(db.drainAIGuidanceMessages(guid, platform, "old"), { aiTurnAborted: true });
    assert.equal(await release("old"), false);
    await db.pushAIToolLoopTool(guid, "current", platform, "A", "new");
    await db.popAIToolLoopTool(guid, platform, "A", "current", "old");
    assert.deepEqual((await db.getAIToolLoopState(guid, platform)).toolStack, ["current"]);
    assert.deepEqual(await db.drainAIGuidanceMessages(guid, platform, "new"), [{ user: "A" }]);
    assert.equal(await release("new"), true);
  });

  await t.test("清除损坏或失效的锁不影响其他平台、订阅或会话", async () => {
    const guid = "separate";
    await db.acquireAIToolLoop(guid, "A", "scbbs", "sc");
    await db.addAIGuidanceMessage(guid, { i: 1 }, "scbbs", "sc", "A");
    await db.subscribeNextUserMessage(guid, "A", "onebot");
    await redis.set("ai:tool_loop_processing:separate:onebot", "broken");
    assert.equal(await db.getAIToolLoopState(guid, "onebot"), null);
    assert.equal(await db.consumeNextUserMessageSubscription(guid, "A", "onebot"), true);
    assert.equal((await db.getAIToolLoopState(guid, "scbbs")).turnId, "sc");
    assert.deepEqual(await db.drainAIGuidanceMessages(guid, "scbbs", "sc"), [{ i: 1 }]);
    assert.equal(await db.acquireAIToolLoop(guid, "A", "onebot", "fresh"), true);
  });

  await t.test("重复投递只允许一个消费者，群、平台和发言人互不占用 ID", async () => {
    const scope = ["onebot", "bot", "message.create", "g1", "A"];
    const claimed = await Promise.all(ids.map(() => db.claimAIMessage(scope, "m1")));
    assert.equal(claimed.filter(Boolean).length, 1);
    for (const index of [0, 1, 2, 3, 4]) {
      assert.equal(await db.claimAIMessage(scope.with(index, "different"), "m1"), true);
    }
    assert.equal(await db.claimAIMessage(scope, "m2"), true);
  });

  await t.test("未配置时默认 2 条，明确关闭后保持为 0，超限的请求不继续扣额度", async () => {
    const guid = "quota";
    assert.equal(await db.getChatRateLimit(guid), 2);
    await db.setChatRateLimit(guid, 0);
    assert.equal(await db.getChatRateLimit(guid), 0);
    assert.equal(await db.checkChatRateLimit(guid, "A", 0), true);
    await db.setChatRateLimit(guid, 2);
    const limit = await db.getChatRateLimit(guid);
    const check = (platform) => db.checkChatRateLimit(guid, "A", limit, 60, platform);
    const accepted = await Promise.all(ids.map(() => check("onebot")));
    assert.equal(accepted.filter(Boolean).length, 2);
    assert.equal(await redis.zcard("ai:chat_rate_used:quota:A:onebot"), 2);
    assert.equal(await check("scbbs"), true);
    assert.equal(await db.checkChatRateLimit(guid, "B", limit, 60, "onebot"), true);
  });

  await t.test("一分钟跟进以接收时刻为界，排队期间收到的其他发言不进入当前判断", async () => {
    const guid = "followup";
    const now = Date.now();
    await db.markFollowupWatch(guid, "A", "onebot");
    for (const [text, ms] of [["旧记录", -61000], ["先到", -500], ["当前", 0], ["后到", 1], ["迟写", -800]]) {
      await db.appendFollowupMessage(guid, "onebot", { userID: "A", name: "A", text, at: now + ms });
    }
    assert.deepEqual((await db.getFollowupMessages(guid, "onebot", now)).map((item) => item.text), ["迟写", "先到"]);
    assert.deepEqual(await db.getFollowupMessages(guid, "scbbs", now), []);
  });

  await t.test("压缩只替换对应版本，清空过的对话不会被旧归档恢复，裁剪保留最后 N 条", async () => {
    const guid = "compress-safe";
    const first = { role: "user", content: "以前" };
    const second = { role: "assistant", content: "后来" };
    const summary = { role: "system", content: "摘要" };
    const previous = await db.addAIChatHistory(guid, first);
    const both = await db.addAIChatHistory(guid, second);
    assert.equal(await db.storeCompressedHistory(guid, previous, [summary]), false);
    assert.deepEqual(await db.getAIChatHistory(guid), both);
    assert.equal(await db.storeCompressedHistory(guid, both, [summary, second]), true);
    assert.deepEqual(await db.getAIChatHistory(guid), [summary, second]);
    await db.clearLastNChatHistory(guid, -1);
    assert.deepEqual(await db.getAIChatHistory(guid), [summary, second]);
    await db.clearLastNChatHistory(guid, 1);
    assert.deepEqual(await db.getAIChatHistory(guid), [second]);
    await db.clearAIChatHistory(guid);
    assert.equal(await db.storeCompressedHistory(guid, [second], [summary]), false);
    assert.deepEqual(await db.getAIChatHistory(guid), []);
  });
});
