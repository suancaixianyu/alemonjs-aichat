import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";

const url = (file) => new URL("../lib/" + file + ".js", import.meta.url).href;
const calls = [];
const sessions = new Map();
const received = new Set();
const sent = [];
const record = (name, result) => async (...args) => {
  calls.push([name, ...args]);
  return result;
};
const config = {
  claimAIMessage: async (scope, id) => {
    const key = JSON.stringify([...scope, id]);
    if (received.has(key)) return false;
    received.add(key);
    return true;
  },
  redis: {
    get: async (key) => sessions.get(key) ?? null,
    set: async (key, value) => sessions.set(key, value),
    del: async (...keys) => keys.forEach((key) => sessions.delete(key)),
  },
  addPrompt: record("addPrompt"),
  getPromptList: record("listPrompts", ["示例", "备用"]),
  switchPrompt: async (guid, name) => {
    calls.push(["switchPrompt", guid, name]);
    return name === "示例" ? "现有内容" : null;
  },
  deletePrompt: record("deletePrompt", 0),
  closeChat: record("closeChat"),
  getFileMessageSwitch: async () => "1",
  setFileMessageSwitch: record("file"),
  setChatContextCount: async (guid, count) => {
    calls.push(["history", guid, count]);
    return count;
  },
  getAIConfig: async () => ({ model: "test" }),
  getPromptOptimization: async () => "0",
  isToolProxyEnabled: async () => false,
  setPromptOptimization: record("optimize"),
  getR18Switch: async () => "0",
  switchCurrentAIModel: record("model", true),
  addRegexRule: record("regex", true),
  setToolSwitch: record("allTools"),
  setToolPromptSwitch: record("toolPrompt"),
  enableTool: record("enableTool"),
  disableTool: record("disableTool"),
};
mock.module(url("config"), { defaultExport: config });
mock.module(url("config/app"), { namedExports: { getAiChatConfigValue: () => ({}) } });
mock.module(url("api/tool-session-controller"), { namedExports: { toolSessionController: {} } });
mock.module(url("response/speech/res"), { namedExports: {
  handleSpeechMessage: async () => false,
  isSpeechConfigCommand: () => false,
  getSpeechSessionKey: () => "speech",
} });
let optimize;
mock.module(url("api/ai-text"), { namedExports: {
  requestAIText: async (...args) => optimize(...args),
} });
mock.module(url("s3"), { namedExports: { uploadImageToR2: async () => "" } });
mock.module(url("api/gpt-image-delivery"), { namedExports: { prepareGPTImage: async () => ({}) } });
mock.module(url("api/review"), { namedExports: { imageReview: async () => ({}) } });
mock.module(url("api/aitools"), { namedExports: { availableTools: {
  StableDiffusionGenerateImage: record("draw", []),
  GPTGenerateImage: record("gpt", []),
  AIVideos: record("video", "未配置"),
} } });
mock.module("alemonjs", { namedExports: {
  Text: (value) => ({ type: "Text", value }),
  Image: String, ImageFile: String, ImageURL: String, Video: String, Mention: String,
  defineRouter: (routes) => routes,
  lazy: (load) => async () => (await load()).default,
  useMessage: () => [{ send: async (items) => sent.push(items.map((item) => item.value).join("")) }],
} });
globalThis.onSelects = (events) => events;
globalThis.onResponse = (select, current) => ({ select, current });
globalThis.onMiddleware = (_, current) => current;
globalThis.format = (...items) => items;

const { commandChildren, executeAlemonCommand } = await import(url("routes/commands"));
const { default: configureAI } = await import(url("middleware/ai-config"));
const owner = { name: "message.create", IsMaster: true, guid: "group", UserId: "owner" };
const routes = (text) => commandChildren.filter(({ regular }) => regular.test(text));
const run = async (text, event = owner) => {
  assert.equal(routes(text).length, 1, text);
  const result = await executeAlemonCommand(event, text);
  assert.equal(result.matched, true, text);
  return result.output.text.join("\n");
};
beforeEach(() => {
  calls.length = 0;
  sessions.clear();
  received.clear();
  sent.length = 0;
});

test("连续配置按到达顺序读取进度，重复投递的选项不会被当作下一步的密钥", async () => {
  const forwarded = [];
  const send = (text, MessageId, value = {}) => configureAI(
    { ...owner, ChannelId: owner.guid, Platform: "onebot", MessageText: text, MessageId, value },
    () => { forwarded.push(text); },
  );
  const key = "ai:add:session:onebot:group:owner";
  await Promise.all([send("#添加AI", "1"), send("4", "2"), send("4", "0", { message_id: "2" })]);
  assert.equal(JSON.parse(sessions.get(key)).stage, "key");
  assert.equal(sent.length, 2);
  await Promise.all([send("test-placeholder", "3"), send("test-placeholder", "3")]);
  assert.equal(JSON.parse(sessions.get(key)).stage, "host");
  assert.equal(sent.length, 3);
  await Promise.all([send("#帮助", "4"), send("#帮助", "4")]);
  assert.deepEqual(forwarded, ["#帮助"]);
});

test("配置等待密钥或序号时，其他指令正常派发，原流程仍可继续或取消", async () => {
  const forwarded = [];
  const send = (text) => configureAI(
    { ...owner, ChannelId: owner.guid, Platform: "onebot", MessageText: text },
    () => { forwarded.push(text); },
  );
  const key = "ai:add:session:onebot:group:owner";
  await send("#添加AI");
  await send("4");
  assert.equal(JSON.parse(sessions.get(key)).stage, "key");
  for (const input of ["#帮助1 2", "/终止任务", "#设置文件"]) await send(input);
  assert.deepEqual(forwarded, ["#帮助1 2", "/终止任务", "#设置文件"]);
  assert.equal(JSON.parse(sessions.get(key)).stage, "key");
  assert.equal(sent.length, 2);
  await send("test-placeholder");
  assert.equal(JSON.parse(sessions.get(key)).stage, "host");
  await send("/切换AI");
  assert.equal(sessions.has(key), false);
  await send("#设置聊天记录 3");
  assert.equal(forwarded.at(-1), "#设置聊天记录 3");
  await send("取消");
  assert.match(sent.at(-1), /已取消切换/);
  assert.equal(sessions.size, 0);
});

test("聊天正文、链接和其他插件的参数里出现指令时不触发", async () => {
  const examples = [
    "请不要发送 #关闭聊天", "说明\n/关闭全部聊天", "示例 #删除ai 1",
    "示例 /清空全部好感度", "https://example.org/查询/123", "他说 #画图 猫",
    "#其他插件 #生成视频 田园", "测试 /开启工具", "这不是 #设置聊天记录5",
    "#设置上下文 12k多余文字", "/设置文件夹 下载", "#设置聊天记录备份",
  ];
  assert.deepEqual(examples.filter((text) => routes(text).length), []);
  for (const text of examples) assert.equal((await executeAlemonCommand(owner, text)).matched, false);
  assert.deepEqual(calls, []);
});

test("文件消息指令可查看和切换，错误参数不写配置", async () => {
  assert.match(await run("/设置文件"), /已开启/);
  assert.match(await run("#设置文件 关闭"), /已关闭/);
  assert.match(await run("/设置文件开启"), /已开启/);
  assert.match(await run("/设置文件 OFF"), /已关闭/);
  assert.match(await run("#设置文件1"), /已开启/);
  assert.match(await run("/设置文件 未知"), /格式错误/);
  assert.deepEqual(calls, [
    ["file", "group", false], ["file", "group", true],
    ["file", "group", false], ["file", "group", true],
  ]);
});

test("聊天记录支持紧凑写法和 0，空参数、越界、私聊和非主人不能修改", async () => {
  assert.match(await run("/设置聊天记录5"), /最近 5 条/);
  assert.match(await run("#设置聊天记录 0"), /已关闭/);
  for (const input of ["", " 21", " -1", " 2.5", " abc"]) {
    assert.match(await run("#设置聊天记录" + input), /0-20/);
  }
  assert.match(await run("#设置聊天记录 5", { ...owner, name: "private.message.create" }), /只对群聊/);
  assert.match(await run("#设置聊天记录 5", { ...owner, IsMaster: false }), /仅主人/);
  assert.deepEqual(calls, [["history", "group", 5], ["history", "group", 0]]);
});

test("添加提示词和正则时，正文里的其他指令只作为内容保存", async () => {
  const body = "回复 #画图 猫\n/关闭聊天\n#测试";
  assert.match(await run("#添加提示词 示例 " + body), /添加成功/);
  assert.match(await run("/添加正则规则 #关闭聊天"), /添加成功/);
  assert.deepEqual(calls, [["addPrompt", "示例", body], ["regex", "group", "#关闭聊天"]]);
});

test("切换提示词省略名称时只列出选项，明确清空时才重置", async () => {
  for (const input of ["/切换提示词", "#设置提示词"]) {
    assert.match(await run(input), /示例\n备用/);
  }
  assert.deepEqual(calls, [["listPrompts"], ["listPrompts"]]);
  assert.match(await run("#切换提示词 不存在"), /未找到/);
  assert.match(await run("/切换提示词 示例"), /现有内容/);
  assert.match(await run("#清空提示词"), /已清空/);
  assert.deepEqual(calls.slice(2), [
    ["switchPrompt", "group", "不存在"],
    ["switchPrompt", "group", "示例"],
    ["switchPrompt", "group", ""],
  ]);
});

test("不完整的添加、删除和模型删除命令不写配置，删除不存在的提示词不报成功", async () => {
  for (const input of ["#添加提示词", "/添加提示词 示例", "#删除提示词", "/删除AI"]) {
    assert.match(await run(input), /用法/);
  }
  assert.deepEqual(calls, []);
  assert.match(await run("#删除提示词 不存在"), /未找到/);
  assert.deepEqual(calls, [["deletePrompt", "不存在"]]);
});

test("总开关、工具调用提示和指定工具互不串用", async () => {
  await run("#开启工具");
  await run("/关闭工具调用提示");
  await run("#开启工具 RunServerCommand");
  await run("/关闭工具RunServerCommand");
  assert.deepEqual(calls, [
    ["allTools", "group", true], ["toolPrompt", "group", false],
    ["enableTool", "group", "RunServerCommand"], ["disableTool", "group", "RunServerCommand"],
  ]);
});

test("画图提示词优化指令只处理开关，缺少动作时提示用法", async () => {
  assert.match(await run("#画图提示词优化"), /开启画图提示词优化/);
  assert.match(await run("/AI开启画图提示词优化"), /已开启/);
  assert.match(await run("#关闭画图提示词优化"), /已关闭/);
  assert.deepEqual(calls, [["optimize", "group", "1"], ["optimize", "group", "0"]]);
});

test("多行、无空格、AI 别名及正文中的第二条指令均只调用指定的生成工具", async () => {
  await run("/AI画图第一行\n第二行 #生成视频 文字");
  await run("#gpt画图 说明 #画图 参数");
  await run("#生成视频 日落\n第二行 #画图 参数");
  assert.deepEqual(calls, [
    ["draw", { prompt: "第一行\n第二行 #生成视频 文字", base64: true }],
    ["gpt", { image_url: undefined, size: "1360x2048", prompt: "说明 #画图 参数" }],
    ["video", { image_url: [], instruction: "日落\n第二行 #画图 参数" }],
  ]);
});

test("切换模型不带名称时提示格式，带名称时只传模型 ID", async () => {
  assert.match(await run("#切换模型"), /模型名称/);
  assert.match(await run("/切换模型 vendor/model"), /vendor\/model/);
  assert.deepEqual(calls, [["model", "group", "vendor/model"]]);
});

test("提示词优化和绘图分开处理，画图失败不重复提交，优化失败使用原文", async (t) => {
  const { AIRequestError } = await import(url("api/ai-request"));
  t.mock.method(config, "getPromptOptimization", async () => "1");
  optimize = async () => "optimized";
  assert.match(await run("#画图 猫"), /画图失败/);
  assert.deepEqual(calls.splice(0), [["draw", { prompt: "optimized", base64: true }]]);
  optimize = async () => { throw new AIRequestError("server", 503, true); };
  assert.match(await run("#画图 猫"), /503.*已自动重试 1 次.*将使用原提示词/);
  assert.deepEqual(calls, [["draw", { prompt: "猫", base64: true }]]);
});
