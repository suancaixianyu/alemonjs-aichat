import assert from "node:assert/strict";
import test, { mock } from "node:test";

const sessions = new Map();
const sent = [];
const fetchCalls = [];
const added = [];

const redisClient = {
  redis: {
    get: async (key) => sessions.get(key) ?? null,
    set: async (key, value) => {
      sessions.set(key, value);
    },
    del: async (key) => {
      sessions.delete(key);
    },
  },
  getAIList: async () => [],
  isAILocked: async () => false,
  addAI: async (...args) => {
    added.push(args);
  },
};

mock.module("alemonjs", {
  namedExports: {
    Text: (value) => ({ type: "Text", value }),
  },
});
mock.module(new URL("../lib/config.js", import.meta.url).href, {
  defaultExport: redisClient,
});
mock.module(new URL("../lib/config/app.js", import.meta.url).href, {
  namedExports: {
    getAiChatConfigValue: () => ({ httpProxy: "http://127.0.0.1:7897" }),
  },
});
mock.module(new URL("../lib/api/ai-lock.js", import.meta.url).href, {
  namedExports: {
    getLockedAIMessage: () => "locked",
  },
});
mock.module(new URL("../lib/utils/command-message.js", import.meta.url).href, {
  namedExports: {
    useMessage: () => [
      {
        send: async (payload) => {
          sent.push(payload);
        },
      },
    ],
  },
});
mock.module(new URL("../lib/api/fetch-models.js", import.meta.url).href, {
  namedExports: {
    fetchProviderModels: async (options) => {
      fetchCalls.push(options);
      return ["gemini-4-hydrogen"];
    },
  },
});

globalThis.onSelects = (values) => values;
globalThis.onResponse = (_selects, handler) => handler;
globalThis.format = (...items) => items;

const { handleAddAIMessage } = await import("../lib/response/add-ai/res.js");
const event = (msg) => ({
  guid: "g1",
  UserId: "u1",
  IsMaster: true,
  name: "message.create",
  Platform: "test",
  msg,
});
const run = (msg) => handleAddAIMessage(event(msg));
const latestText = () =>
  sent
    .at(-1)
    .map((item) => item.value)
    .join("");

test("Gemini 添加流程保留自定义反代地址并写入 provider=gemini", async () => {
  assert.equal(await run("#添加ai"), true);
  assert.match(latestText(), /4\. Gemini/);

  assert.equal(await run("4"), true);
  assert.match(latestText(), /请输入 API Key/);

  assert.equal(await run("gemini-key"), true);
  assert.match(latestText(), /服务器地址/);

  assert.equal(await run("https://proxy.example/gemini/interactions"), true);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].provider, "gemini");
  assert.equal(fetchCalls[0].host, "https://proxy.example/gemini/interactions");
  assert.equal(fetchCalls[0].key, "gemini-key");
  assert.equal(fetchCalls[0].httpProxy, "http://127.0.0.1:7897");
  assert.equal(fetchCalls[0].useProxy, true);
  assert.match(latestText(), /gemini-4-hydrogen/);

  assert.equal(await run("1"), true);
  assert.match(latestText(), /别名/);

  assert.equal(await run("Gemini Proxy"), true);
  assert.equal(added.length, 1);
  assert.deepEqual(added[0], [
    "g1",
    "Gemini Proxy",
    "https://proxy.example/gemini/interactions",
    "gemini-key",
    "gemini-4-hydrogen",
    "gemini",
    "capi",
    "Gemini Proxy",
  ]);
});