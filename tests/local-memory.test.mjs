import { test } from "node:test";
import assert from "node:assert/strict";
import { LocalMemory } from "../lib/local-memory.js";

process.env.MEM0_TELEMETRY = "false";
const { MemoryVectorStore } = await import("mem0ai/oss");

function fixture() {
  const data = new Map([
    ["ai:user:a", "篮球🏀\n\n" + "汉".repeat(350)],
    ["ai:user:b", "篮球"],
    ["ai:summary:g1:1", "篮球"],
    ["ai:summary_detail:g1:1", "篮球场"],
    ["ai:memory:chat:g2:2", JSON.stringify({ transcript: "篮球" })],
    ["ai:other:1", "不要迁移"],
  ]);
  const source = {
    get: async (key) => data.get(key) ?? null,
    scan: async (cursor, _, pattern) => {
      const keys = [...data.keys()].filter((key) =>
        key.startsWith(pattern.slice(0, -1)),
      );
      return cursor === "0" ? ["1", keys.slice(0, 1)] : ["0", keys.slice(1)];
    },
  };
  const store = new MemoryVectorStore({ dimension: 2, dbPath: ":memory:" });
  const embed = async (text) => (text.includes("篮球") ? [1, 0] : [0, 1]);
  const memory = new LocalMemory(source, store, embed);
  return { data, source, store, memory, embed };
}

test("分页迁移四类记忆，原文无损，重启跳过未变记录", async () => {
  const { data, source, store, memory } = fixture();
  assert.deepEqual(await memory.migrate(), { checked: 5, failed: 0 });
  const [rows] = await store.list();
  for (const [key, value] of data) {
    const raw = rows
      .map((r) => r.payload)
      .filter((p) => p.key === key)
      .sort((a, b) => a.index - b.index)
      .map((p) => p.data)
      .join("");
    assert.equal(raw, key.startsWith("ai:other:") ? "" : value);
  }
  const restart = new LocalMemory(source, store, async () =>
    assert.fail("重复计算"),
  );
  assert.deepEqual(await restart.migrate(), { checked: 5, failed: 0 });
  assert.equal((await store.list())[1], rows.length);
});

test("个人记忆隔离，归档可按会话或全局搜索，更新删除后不召回旧内容", async () => {
  const { memory, data, store } = fixture();
  await memory.migrate();
  assert.deepEqual(
    (await memory.search("篮球", "user", "a")).map((r) => r.key),
    ["ai:user:a"],
  );
  assert.equal((await memory.search("篮球", "archive", "g1")).length, 2);
  assert.equal((await memory.search("篮球", "archive")).length, 3);
  data.set("ai:user:a", "游泳");
  assert.deepEqual(await memory.search("篮球", "user", "a"), []);
  await memory.sync("ai:user:a");
  assert.equal((await store.list({ key: "ai:user:a" }))[1], 1);
  data.delete("ai:user:a");
  await memory.migrate();
  assert.equal((await store.list({ key: "ai:user:a" }))[1], 0);
});

test("单条写入失败不影响其余记录，下次启动补齐", async () => {
  const { source, store, memory, embed } = fixture();
  const interrupted = new LocalMemory(source, store, async (t) => {
    if (t.includes("🏀")) throw Error("test");
    return embed(t);
  });
  assert.deepEqual(await interrupted.migrate(), { checked: 4, failed: 1 });
  assert.deepEqual(await memory.migrate(), { checked: 5, failed: 0 });
});

test("已迁移数据按用户合并，追加更正使用会话模型，重启不重复调用", async () => {
  const { data, store, memory, source, embed } = fixture();
  const key = "ai:user:a";
  data.set(key, "住在杭州\n喜欢篮球\n喜欢篮球\n家在杭州");
  await memory.migrate();
  const calls = [];
  const reviewed = new LocalMemory(
    source,
    store,
    embed,
    async (records, guid) => {
      calls.push({ records, guid });
      return JSON.stringify({
        changes: [
          { ids: guid ? [1, 2] : [0, 2], text: guid ? "现居上海" : "住在杭州" },
        ],
      });
    },
  );
  await reviewed.migrate();
  assert.deepEqual(calls, [
    { records: ["住在杭州", "喜欢篮球", "家在杭州"], guid: undefined },
  ]);
  assert.equal(
    await reviewed.readUser("a", data.get(key)),
    "喜欢篮球\n住在杭州",
  );
  data.set(key, data.get(key) + "\n搬到上海了");
  await reviewed.sync(key, "room");
  assert.deepEqual(calls[1], {
    records: ["喜欢篮球", "住在杭州", "搬到上海了"],
    guid: "room",
  });
  assert.equal(
    await reviewed.readUser("a", data.get(key)),
    "喜欢篮球\n现居上海",
  );
  assert.match(data.get(key), /家在杭州/);
  assert.deepEqual(
    (await reviewed.search("上海", "user", "a")).map((r) => r.data),
    ["现居上海"],
  );
  await reviewed.migrate();
  assert.equal(calls.length, 2);
});

test("越界合并、模型故障保留原文，恢复后重试；整理期间被删除的数据不回写", async () => {
  const { data, store, source, embed } = fixture();
  const key = "ai:user:a";
  data.set(key, "旧地址\n新地址");
  let step = 0;
  const memory = new LocalMemory(source, store, embed, async () => {
    if (++step === 1) return '{"changes":[{"ids":[0,9],"text":"错误"}]}';
    if (step === 2) throw Error("timeout");
    if (step === 4) data.delete(key);
    return '{"changes":[{"ids":[0,1],"text":"新地址"}]}';
  });
  for (let i = 0; i < 2; i++) {
    await memory.sync(key);
    assert.equal(await memory.readUser("a", data.get(key)), data.get(key));
  }
  await memory.sync(key);
  assert.equal(await memory.readUser("a", data.get(key)), "新地址");
  data.set(key, "旧地址\n新地址\n其他");
  await memory.sync(key);
  assert.deepEqual(await memory.search("地址", "user", "a"), []);
  await memory.sync(key);
  assert.equal((await store.list({ key }))[1], 0);
});

test("长记忆追加只发送相关候选，保留未参与的旧记录", async () => {
  const { source, store, embed, data } = fixture();
  const key = "ai:user:a";
  data.set(
    key,
    ["喜欢篮球", ...Array.from({ length: 110 }, (_, i) => "记录" + i)].join(
      "\n",
    ),
  );
  const memory = new LocalMemory(
    source,
    store,
    embed,
    async (records, guid) => {
      if (!guid) return '{"changes":[]}';
      assert.ok(records.length <= 33);
      assert.equal(records[0], "喜欢篮球");
      return JSON.stringify({
        changes: [{ ids: [0, records.length - 1], text: "现在不爱篮球了" }],
      });
    },
  );
  await memory.sync(key);
  data.set(key, data.get(key) + "\n不再喜欢篮球");
  await memory.sync(key, "group");
  const view = await memory.readUser("a", data.get(key));
  assert.equal(view.split("\n").length, 111);
  assert.match(view, /记录109/);
  assert.ok(view.endsWith("现在不爱篮球了"));
});
