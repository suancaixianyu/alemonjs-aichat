import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import {
  buildGeminiRequest,
  convertCapiMessagesToGeminiInput,
  convertGeminiInteractionToCapi,
  requestGeminiCompletion,
  resolveGeminiEndpointProfile,
  resolveGeminiModelsUrl,
} from "../lib/api/gemini.js";
import { fetchProviderModels } from "../lib/api/fetch-models.js";

const baseConfig = {
  provider: "gemini",
  host: "https://generativelanguage.googleapis.com",
  key: "gemini-key",
  model: "gemini-4-hydrogen",
  temperature: 0.7,
  max_tokens: 100,
  systemPrompt: "",
};

test("Gemini URL normalization supports official and reverse-proxy hosts", () => {
  assert.deepEqual(resolveGeminiEndpointProfile("https://generativelanguage.googleapis.com"), {
    baseUrl: "https://generativelanguage.googleapis.com",
    apiVersion: "v1beta",
  });
  assert.deepEqual(
    resolveGeminiEndpointProfile("https://generativelanguage.googleapis.com/v1beta"),
    {
      baseUrl: "https://generativelanguage.googleapis.com",
      apiVersion: "v1beta",
    },
  );
  assert.deepEqual(
    resolveGeminiEndpointProfile(
      "https://generativelanguage.googleapis.com/v1beta/interactions",
    ),
    {
      baseUrl: "https://generativelanguage.googleapis.com",
      apiVersion: "v1beta",
    },
  );
  assert.deepEqual(resolveGeminiEndpointProfile("https://proxy.example/gemini/interactions"), {
    baseUrl: "https://proxy.example/gemini",
    apiVersion: "",
  });
  assert.equal(
    resolveGeminiModelsUrl("https://generativelanguage.googleapis.com"),
    "https://generativelanguage.googleapis.com/v1beta/models",
  );
  assert.equal(
    resolveGeminiModelsUrl("https://proxy.example/gemini/interactions"),
    "https://proxy.example/gemini/models",
  );
});

test("CAPI 历史和图片转换为 Interactions steps", () => {
  const converted = convertCapiMessagesToGeminiInput([
    { role: "system", content: "系统规则" },
    {
      role: "user",
      content: [
        { type: "text", text: "看图" },
        {
          type: "image_url",
          image_url: { url: "https://example.com/image.png" },
        },
      ],
    },
    {
      role: "assistant",
      content: "调用工具",
      _geminiOutput: [
        { type: "thought", signature: "sig" },
        {
          type: "model_output",
          content: [{ type: "text", text: "调用工具" }],
        },
        {
          type: "function_call",
          id: "call-1",
          name: "LocalTool",
          arguments: { q: "x" },
        },
      ],
    },
    {
      role: "tool",
      tool_call_id: "call-1",
      name: "LocalTool",
      content: JSON.stringify({ ok: true, result: 1 }),
    },
  ]);

  assert.equal(converted.systemInstruction, "系统规则");
  assert.deepEqual(
    converted.input.map((step) => step.type),
    [
      "user_input",
      "thought",
      "model_output",
      "function_call",
      "function_result",
    ],
  );
  assert.deepEqual(converted.input[0].content[1], {
    type: "image",
    uri: "https://example.com/image.png",
  });
  assert.deepEqual(converted.input[4], {
    type: "function_result",
    call_id: "call-1",
    name: "LocalTool",
    result: { ok: true, result: 1 },
    is_error: undefined,
  });
});

test("Gemini 请求映射函数工具、Google 搜索和 thinking_level", () => {
  const request = buildGeminiRequest({
    ...baseConfig,
    messages: [{ role: "user", content: "今天有什么新闻" }],
    tools: [
      {
        type: "function",
        function: {
          name: "LocalTool",
          description: "本地工具",
          parameters: { type: "object", properties: {} },
        },
      },
    ],
    builtinTools: [{ type: "web_search" }],
    thinking_level: "high",
  });

  assert.equal(request.model, "gemini-4-hydrogen");
  assert.deepEqual(
    request.tools.map((tool) => tool.type),
    ["function", "google_search"],
  );
  assert.equal(request.tools[0].name, "LocalTool");
  assert.equal(request.generation_config.thinking_level, "high");
  assert.equal(request.store, false);
});

test("Interactions 输出归一化为 CAPI choices 和 usage", () => {
  const converted = convertGeminiInteractionToCapi({
    id: "interaction-1",
    model: "gemini-4-hydrogen",
    steps: [
      {
        type: "model_output",
        content: [{ type: "text", text: "你好" }],
      },
      {
        type: "function_call",
        id: "call-1",
        name: "LocalTool",
        arguments: { q: "x" },
      },
    ],
    usage: {
      total_input_tokens: 12,
      total_output_tokens: 5,
      total_tokens: 17,
      total_cached_tokens: 3,
    },
  });

  assert.equal(converted.choices[0].message.content, "你好");
  assert.equal(converted.choices[0].finish_reason, "tool_calls");
  assert.equal(converted.choices[0].message.tool_calls[0].id, "call-1");
  assert.equal(
    converted.choices[0].message.tool_calls[0].function.arguments,
    JSON.stringify({ q: "x" }),
  );
  assert.equal(converted.usage.prompt_tokens, 12);
  assert.equal(converted.usage.prompt_tokens_details.cached_tokens, 3);
});

test("非流式和流式 Interactions 都复用 CAPI 兼容结构", async () => {
  const calls = [];
  const nonStreamClient = {
    interactions: {
      create: async (body, options) => {
        calls.push({ body, options });
        return {
          id: "interaction-2",
          model: body.model,
          steps: [
            {
              type: "model_output",
              content: [{ type: "text", text: "三句话回答" }],
            },
          ],
          usage: { total_input_tokens: 2, total_output_tokens: 4 },
        };
      },
    },
  };
  const nonStream = await requestGeminiCompletion({
    config: baseConfig,
    params: {
      model: baseConfig.model,
      messages: [{ role: "user", content: "解释机器学习" }],
    },
    signal: new AbortController().signal,
    client: nonStreamClient,
  });
  assert.equal(nonStream.choices[0].message.content, "三句话回答");

  const deltas = [];
  const streamClient = {
    interactions: {
      create: async (body, options) => {
        assert.equal(body.stream, true);
        assert.ok(options.signal);
        return (async function* () {
          yield {
            event_type: "step.start",
            index: 0,
            step: { type: "model_output", content: [] },
          };
          yield {
            event_type: "step.delta",
            index: 0,
            delta: { type: "text", text: "你" },
          };
          yield {
            event_type: "step.delta",
            index: 0,
            delta: { type: "text", text: "好" },
          };
          yield {
            event_type: "interaction.completed",
            interaction: {
              id: "interaction-3",
              model: body.model,
              steps: [
                {
                  type: "model_output",
                  content: [{ type: "text", text: "你好" }],
                },
              ],
              usage: { total_input_tokens: 1, total_output_tokens: 2 },
            },
          };
        })();
      },
    },
  };
  const streamed = await requestGeminiCompletion({
    config: baseConfig,
    params: {
      model: baseConfig.model,
      messages: [{ role: "user", content: "打招呼" }],
    },
    signal: new AbortController().signal,
    stream: true,
    onTextDelta: (text) => deltas.push(text),
    client: streamClient,
  });
  assert.deepEqual(deltas, ["你", "好"]);
  assert.equal(streamed.choices[0].message.content, "你好");
});

test("Gemini 模型列表使用 x-goog-api-key 并去掉 models/ 前缀", async () => {
  let request = null;
  const models = await fetchProviderModels({
    host: "https://proxy.example/gemini/interactions",
    key: "gemini-key",
    provider: "gemini",
    fetchImpl: async (url, init) => {
      request = { url: String(url), init };
      return {
        ok: true,
        json: async () => ({
          models: [
            { name: "models/gemini-4-hydrogen" },
            { name: "models/gemini-4-carbon" },
          ],
        }),
      };
    },
  });
  assert.equal(request.url, "https://proxy.example/gemini/models");
  assert.equal(request.init.headers["x-goog-api-key"], "gemini-key");
  assert.deepEqual(models, ["gemini-4-carbon", "gemini-4-hydrogen"]);
});
test("真实 GoogleGenAI SDK 调用独立 interactions 端点", async () => {
  let received = null;
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      received = {
        method: request.method,
        url: request.url,
        apiKey: request.headers["x-goog-api-key"],
        body: JSON.parse(Buffer.concat(chunks).toString("utf8")),
      };
      if (received.body.stream === true) {
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        const events = [
          {
            event_type: "step.start",
            index: 0,
            step: { type: "model_output", content: [] },
          },
          {
            event_type: "step.delta",
            index: 0,
            delta: { type: "text", text: "本地" },
          },
          {
            event_type: "step.delta",
            index: 0,
            delta: { type: "text", text: "流式" },
          },
          {
            event_type: "interaction.completed",
            interaction: {
              id: "interaction-stream-local",
              model: "gemini-4-hydrogen",
              status: "completed",
              steps: [
                {
                  type: "model_output",
                  content: [{ type: "text", text: "本地流式" }],
                },
              ],
              usage: { total_input_tokens: 2, total_output_tokens: 4 },
            },
          },
        ];
        for (const event of events) {
          response.write(`data: ${JSON.stringify(event)}\n\n`);
        }
        response.end();
        return;
      }

      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          id: "interaction-local",
          model: "gemini-4-hydrogen",
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [{ type: "text", text: "本地 SDK 验证" }],
            },
          ],
          usage: { total_input_tokens: 3, total_output_tokens: 5 },
        }),
      );
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    const converted = await requestGeminiCompletion({
      config: {
        ...baseConfig,
        host: `http://127.0.0.1:${address.port}`,
        key: "local-gemini-key",
      },
      params: {
        model: baseConfig.model,
        messages: [{ role: "user", content: "验证接口" }],
      },
      signal: new AbortController().signal,
    });
    assert.equal(received.method, "POST");
    assert.equal(received.url, "/v1beta/interactions");
    assert.equal(received.apiKey, "local-gemini-key");
    assert.equal(received.body.model, "gemini-4-hydrogen");
    assert.deepEqual(received.body.input, [
      {
        type: "user_input",
        content: [{ type: "text", text: "验证接口" }],
      },
    ]);
    assert.equal(converted.choices[0].message.content, "本地 SDK 验证");

    const deltas = [];
    const streamed = await requestGeminiCompletion({
      config: {
        ...baseConfig,
        host: `http://127.0.0.1:${address.port}`,
        key: "local-gemini-key",
      },
      params: {
        model: baseConfig.model,
        messages: [{ role: "user", content: "验证流式接口" }],
      },
      signal: new AbortController().signal,
      stream: true,
      onTextDelta: (text) => deltas.push(text),
    });
    assert.equal(received.body.stream, true);
    assert.deepEqual(deltas, ["本地", "流式"]);
    assert.equal(streamed.choices[0].message.content, "本地流式");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
test("流式事件缺少 completed.steps 时仍保留思考签名和函数参数", async () => {
  const streamClient = {
    interactions: {
      create: async () =>
        (async function* () {
          yield {
            event_type: "step.start",
            index: 0,
            step: { type: "thought" },
          };
          yield {
            event_type: "step.delta",
            index: 0,
            delta: {
              type: "thought_summary",
              content: { type: "text", text: "先分析" },
            },
          };
          yield {
            event_type: "step.delta",
            index: 0,
            delta: { type: "thought_signature", signature: "thought-sig" },
          };
          yield {
            event_type: "step.start",
            index: 1,
            step: {
              type: "function_call",
              id: "call-stream",
              name: "LocalTool",
              arguments: {},
            },
          };
          yield {
            event_type: "step.delta",
            index: 1,
            delta: { type: "arguments_delta", arguments: '{"q":' },
          };
          yield {
            event_type: "step.delta",
            index: 1,
            delta: { type: "arguments_delta", arguments: '"x"}' },
          };
          yield {
            event_type: "interaction.completed",
            interaction: {
              id: "interaction-stream-tools",
              model: "gemini-4-hydrogen",
              usage: { total_input_tokens: 2, total_output_tokens: 3 },
            },
          };
        })(),
    },
  };

  const converted = await requestGeminiCompletion({
    config: baseConfig,
    params: {
      model: baseConfig.model,
      messages: [{ role: "user", content: "调用工具" }],
    },
    signal: new AbortController().signal,
    stream: true,
    client: streamClient,
  });

  const steps = converted.choices[0].message._geminiOutput;
  assert.deepEqual(steps[0], {
    type: "thought",
    summary: [{ type: "text", text: "先分析" }],
    signature: "thought-sig",
  });
  assert.deepEqual(steps[1].arguments, { q: "x" });
  assert.equal(converted.choices[0].message.tool_calls[0].id, "call-stream");
  assert.equal(
    converted.choices[0].message.tool_calls[0].function.arguments,
    JSON.stringify({ q: "x" }),
  );
});