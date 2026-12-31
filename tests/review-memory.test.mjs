import { test, mock } from "node:test";
import assert from "node:assert/strict";
const requests = [];
mock.module(new URL("../lib/config.js", import.meta.url).href, {
  defaultExport: {
    getAIConfig: async (guid) =>
      guid === "empty"
        ? {}
        : {
            model: guid || "default",
            host: "https://example.invalid",
            key: "test",
          },
    isToolProxyEnabled: async () => true,
  },
});
mock.module(new URL("../lib/config/app.js", import.meta.url).href, {
  namedExports: { getAiChatConfigValue: () => ({ httpProxy: "test-proxy" }) },
});
mock.module(new URL("../lib/api/ai-text.js", import.meta.url).href, {
  namedExports: {
    requestAIText: async (...args) => {
      requests.push(args);
      return '{"changes":[]}';
    },
  },
});
const { reviewMemory } = await import("../lib/api/review-memory.js");
test("复用会话与默认模型，沿用代理，只提供当前用户记录", async () => {
  for (const guid of ["room", undefined, "empty"])
    await reviewMemory(["甲", "乙"], guid);
  assert.deepEqual(
    requests.map((r) => r[0].model),
    ["room", "default", "default"],
  );
  for (const [, messages, options] of requests) {
    assert.equal(messages.length, 2);
    assert.deepEqual(JSON.parse(messages[1].content), ["甲", "乙"]);
    assert.equal(options.useProxy, true);
    assert.equal(options.httpProxy, "test-proxy");
  }
});
