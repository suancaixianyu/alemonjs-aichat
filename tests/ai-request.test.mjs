import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import OpenAI from "openai";
import { AIRequestError, formatAIError, withAIRequest } from "../lib/api/ai-request.js";
import { requestGeminiCompletion } from "../lib/api/gemini.js";
import { requestCapiCompletion } from "../lib/response/zreply/capi-request.js";
import { requestRapiCompletion } from "../lib/response/zreply/rapi.js";

const params = { model: "gemini-4-hydrogen", messages: [{ role: "user", content: "测试" }] };
const protocols = {
  capi: {
    request: requestCapiCompletion,
    path: "/v1/chat/completions",
    success: { choices: [{ message: { role: "assistant", content: "成功" } }] },
    delta: { choices: [{ delta: { content: "开头" } }] },
  },
  rapi: {
    request: requestRapiCompletion,
    path: "/v1/responses",
    success: { output: [{ type: "message", content: [{ type: "output_text", text: "成功" }] }] },
    delta: { type: "response.output_text.delta", delta: "开头" },
  },
  gemini: {
    request: requestGeminiCompletion,
    path: "/v1beta/interactions",
    success: { id: "local", model: params.model, status: "completed",
      steps: [{ type: "model_output", content: [{ type: "text", text: "成功" }] }] },
    delta: { event_type: "step.delta", index: 0, delta: { type: "text", text: "开头" } },
  },
};

const upstreamError = (status, headers = { "retry-after-ms": "1" }) =>
  Object.assign(new Error("sk-private https://example.invalid/private"), { status, headers });

for (const [protocol, { request, path, success, delta }] of Object.entries(protocols)) {
  test(protocol + " 真实 SDK 的 HTTP 请求次数受统一上限约束，失败提示不会泄露上游内容", async (t) => {
    const received = [];
    let statuses;
    const server = createServer((req, res) => {
      req.resume();
      received.push(req.url);
      const status = statuses.shift() ?? 503;
      if (status === "partial" || status === "complete") {
        const error = { code: "server_error", message: "sk-private" };
        const failed = protocol === "gemini" ? { event_type: "error", error }
          : protocol === "rapi" ? { type: "response.failed", response: { error } } : { error };
        res.writeHead(200, { "content-type": "text/event-stream" });
        const completed = protocol === "gemini" ? { event_type: "interaction.completed", interaction: success }
          : protocol === "rapi" ? { type: "response.completed", response: success }
          : { choices: [{ delta: {}, finish_reason: "stop" }] };
        for (const event of [delta, status === "partial" ? failed : completed]) res.write("data: " + JSON.stringify(event) + "\n\n");
        res.end();
        return;
      }
      res.writeHead(status, { "content-type": "application/json", "retry-after-ms": "1" });
      res.end(JSON.stringify(status === 200 ? success : {
        error: { code: status, message: upstreamError(status).message, status: "UNAVAILABLE" },
      }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const host = "http://127.0.0.1:" + server.address().port;
    const client = protocol === "gemini" ? undefined : new OpenAI({ baseURL: host + "/v1", apiKey: "test" });
    const send = (overrides) => request({
      config: { host, key: "test", model: params.model }, client, params, signal: new AbortController().signal,
      ...overrides,
    });
    statuses = [503, 200];
    assert.equal((await send()).choices[0].message.content, "成功");
    assert.deepEqual(received.splice(0), [path, path]);
    const fragments = [];
    statuses = ["complete"];
    const streamed = await send({
      params: { ...params, stream: true }, stream: true, onTextDelta: (text) => fragments.push(text),
    });
    assert.equal(streamed.choices[0].message.content, protocol === "capi" ? "开头" : "成功");
    assert.deepEqual(fragments.splice(0), ["开头"]);
    assert.deepEqual(received.splice(0), [path]);
    statuses = [503, "partial"];
    await assert.rejects(send({
      params: { ...params, stream: true }, stream: true, onTextDelta: (text) => fragments.push(text),
    }), { partial: true, retried: true });
    assert.deepEqual(fragments, ["开头"]);
    assert.deepEqual(received.splice(0), [path, path]);

    for (const [status, kind, retries] of [[503, "server", 1], [429, "rate", 1], [401, "auth", 0]]) {
      statuses = [status, status];
      await assert.rejects(send(), (error) => {
        assert.ok(error instanceof AIRequestError);
        assert.equal(error.kind, kind);
        assert.equal(error.status, status);
        assert.equal(error.retried, !!retries);
        assert.equal(formatAIError(error).includes("已自动重试 1 次"), !!retries);
        assert.doesNotMatch(formatAIError(error), /sk-private|example\.invalid/);
        return true;
      });
      assert.deepEqual(received.splice(0), Array(retries + 1).fill(path));
    }
  });

  test(protocol + " 流式开始后断线，只交付一次片段，不重发请求", async () => {
    let count = 0;
    const sent = [];
    const create = async function* (_, options) {
      count++;
      assert.equal(options.maxRetries, 0);
      yield delta;
      throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    };
    const client = { chat: { completions: { create } }, responses: { create }, interactions: { create } };
    await assert.rejects(request({
      client, params: { ...params, stream: true }, signal: new AbortController().signal,
      stream: true, onTextDelta: (text) => sent.push(text),
    }), { kind: "network", partial: true, retried: false });
    assert.equal(count, 1);
    assert.deepEqual(sent, ["开头"]);
  });
}

test("永久性失败、上游禁止重试和过长的等待要求均立即返回原因", async () => {
  const cases = [
    [upstreamError(400), "params"],
    [{ status: 400, error: { code: "context_length_exceeded" } }, "context"],
    [upstreamError(401), "auth"],
    [upstreamError(402), "quota"],
    [upstreamError(403), "forbidden"],
    [upstreamError(404), "endpoint"],
    [upstreamError(413), "size"],
    [{ status: 429, error: { code: "insufficient_quota" } }, "quota"],
    [upstreamError(429, new Headers({ "retry-after": "60" })), "rate"],
    [upstreamError(429, { "Retry-After-Ms": "invalid", "Retry-After": "60" }), "rate"],
    [upstreamError(503, { "x-should-retry": "false" }), "server"],
    [upstreamError(501), "server"],
    [{ name: "APIConnectionError", cause: { code: "ERR_INVALID_URL" } }, "endpoint"],
    [{ name: "APIConnectionError", cause: { code: "CERT_HAS_EXPIRED" } }, "certificate"],
    [new Error("sk-private"), "unknown"],
  ];
  for (const [error, kind] of cases) {
    let count = 0;
    await assert.rejects(withAIRequest(async () => {
      count++;
      throw error;
    }), { kind, retried: false });
    assert.equal(count, 1);
  }
  assert.doesNotMatch(formatAIError(new Error("sk-private")), /sk-private/);
});

test("临时网络故障或超时只重试一次，提示最后一次失败的具体原因", async () => {
  for (const first of [{ cause: { code: "ECONNRESET" } }, upstreamError(408), upstreamError(504)]) {
    let count = 0;
    await assert.rejects(withAIRequest(async () => {
      if (++count === 1) throw first;
      throw upstreamError(401);
    }), { kind: "auth", retried: true });
    assert.equal(count, 2);
  }
  const signals = [];
  await assert.rejects(withAIRequest(async (signal) => {
    signals.push(signal);
    return new Promise(() => {});
  }, { timeoutMs: 10 }), { kind: "timeout", retried: true });
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  assert.ok(signals.every((signal) => signal.aborted));
});

test("在请求前、请求中、等待重试时停止均取消本轮", async () => {
  for (const stage of ["before", "during", "backoff"]) {
    const controller = new AbortController();
    let count = 0;
    if (stage === "before") controller.abort();
    await assert.rejects(withAIRequest(async () => {
      count++;
      setImmediate(() => controller.abort());
      if (stage === "backoff") throw upstreamError(503, {});
      return new Promise(() => {});
    }, { signal: controller.signal }), { name: "AbortError" });
    assert.equal(count, stage === "before" ? 0 : 1);
  }
});

test("CAPI 流合并交错工具片段、思考与用量，只把可见文本交给输出", async () => {
  const create = async function* () {
    yield { choices: [{ delta: { role: "assistant", reasoning_content: "分析" } }] };
    yield { choices: [{ delta: { content: [{ type: "text", text: "查" }] } }] };
    yield { choices: [{ delta: { content: "询", tool_calls: [
      { index: 1, id: "second", function: { name: "get", arguments: '{"b":' } },
      { index: 0, id: "first", function: { name: "read", arguments: '{"a":' } },
    ] } }] };
    yield { choices: [{ delta: { tool_calls: [
      { index: 0, function: { name: "File", arguments: '1}' } },
      { index: 1, function: { name: "Info", arguments: '2}' } },
    ] }, finish_reason: "tool_calls" }] };
    yield { choices: [], usage: { total_tokens: 42 } };
  };
  const deltas = [];
  const result = await requestCapiCompletion({
    client: { chat: { completions: { create } } }, params: { ...params, stream: true },
    onTextDelta: (text) => deltas.push(text),
  });
  const { message } = result.choices[0];
  assert.deepEqual(deltas, ["查", "询"]);
  assert.equal(message.content, "查询");
  assert.equal(message.reasoning_content, "分析");
  assert.equal(result.usage.total_tokens, 42);
  assert.deepEqual(message.tool_calls, [
    { id: "first", type: "function", function: { name: "readFile", arguments: '{"a":1}' } },
    { id: "second", type: "function", function: { name: "getInfo", arguments: '{"b":2}' } },
  ]);
});

test("模型明确表示工具输出被截断或内容被拦截时，不能继续执行", async () => {
  const call = { index: 0, function: { name: "query", arguments: "{}" } };
  const response = (finish_reason) => ({ choices: [{ message: { tool_calls: [call] }, finish_reason }] });
  for (const [reason, kind] of [["length", "incomplete"], ["content_filter", "filtered"]]) {
    const client = { chat: { completions: { create: async () => response(reason) } } };
    await assert.rejects(requestCapiCompletion({ client, params }), { kind, retried: false });
    client.chat.completions.create = async function* () {
      yield { choices: [{ delta: { tool_calls: [call] } }] };
      yield { choices: [{ finish_reason: reason }] };
    };
    await assert.rejects(requestCapiCompletion({ client, params: { ...params, stream: true } }),
      { kind, partial: true, retried: false });
  }
});

test("Gemini 即使收到完成事件也不能把半截参数回退为空对象", async () => {
  const create = async function* () {
    yield { event_type: "step.start", index: 0, step: { type: "function_call", name: "query", arguments: {} } };
    yield { event_type: "step.delta", index: 0, delta: { type: "arguments_delta", arguments: '{"private":' } };
    yield { event_type: "interaction.completed", interaction: { status: "completed" } };
  };
  await assert.rejects(requestGeminiCompletion({ client: { interactions: { create } }, params, stream: true }),
    { kind: "tool", partial: true, retried: false });
});

test("拒绝无效回复和未完成的工具流，防止执行残缺参数", async () => {
  const create = async function* () {
    yield { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "query", arguments: '{"x":' } }] } }] };
  };
  const client = { chat: { completions: { create } } };
  await assert.rejects(requestCapiCompletion({ client, params: { ...params, stream: true } }),
    { kind: "incomplete", partial: true, retried: false });
  for (const { request } of Object.values(protocols)) {
    const empty = async () => ({});
    const invalid = { chat: { completions: { create: empty } }, responses: { create: empty }, interactions: { create: empty } };
    await assert.rejects(request({ client: invalid, params }), { kind: "invalid", retried: false });
  }
});
