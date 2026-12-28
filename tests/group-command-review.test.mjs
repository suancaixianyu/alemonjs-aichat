import assert from "node:assert/strict";
import { after, beforeEach, mock, test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";

const url = (name) => new URL(`../lib/${name}.js`, import.meta.url).href;
const group = "shared-agent";
const member = { guid: group, name: "message.create", IsMaster: false, UserId: "member" };
const owner = { ...member, IsMaster: true, UserId: "owner" };
const settings = new Map();
let mode = "capi";
let verdict = '{"allowed":true,"risk":"low","reason":"允许查询"}';
const requests = [];
const config = {
  redis: {
    get: async (key) => settings.get(key),
    set: async (key, value) => settings.set(key, value),
    del: async (key) => settings.delete(key),
    zadd: async () => {}, expire: async () => {}, zremrangebyrank: async () => {},
  },
  getToolStatus: async (guid, name) => settings.get(`ai:tool:disable:${guid}:${name}`) ?? "0",
  getAllToolStatus: async (guid) => {
    const prefix = `ai:tool:disable:${guid}:`;
    return Object.fromEntries([...settings]
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => [key.slice(prefix.length), value]));
  },
  canUseLockedAI: async () => true,
  acquireAIToolLoop: async () => true, releaseAIToolLoop: async () => true,
  pushAIToolLoopTool: async () => {}, popAIToolLoopTool: async () => {},
  addAIChatHistory: async () => {}, addAIChatHistoryBatch: async () => {},
  getCAPIContextLimit: async () => 100000, sanitizeChatMessages: (items) => items,
  drainAIGuidanceMessages: async () => [], markFollowupWatch: async () => {},
  recordAIContextStats: async () => {}, incrementToolUsage: async () => {},
  isAIProxyEnabled: () => false,
  getDeepThoughtEffort: async () => "off",
  getAgentSwitch: async (guid) => settings.get(`ai:agent:switch:${guid}`) ?? "0",
  setAgentSwitch: async (guid, enable) => settings.set(`ai:agent:switch:${guid}`, enable ? "1" : "0"),
  getCurrentAI: async () => "review",
  getAIConfig: async (guid) => {
    assert.equal(guid, group);
    return {
      host: "https://example.invalid", key: "test", model: "model",
      provider: mode === "gemini" ? "gemini" : "openai",
      apiMode: mode === "rapi" ? "rapi" : "capi",
      systemPrompt: "聊天人设不参与审核",
    };
  },
  isToolProxyEnabled: async () => false,
};
mock.module(url("config"), { defaultExport: config, namedExports: { DEFAULT_CAPI_CONTEXT_LIMIT: 0 } });
mock.module("alemonjs", { namedExports: {
  MessageDirect: {}, Mention: String, Text: (value) => ({ type: "Text", value }), ResultCode: { Ok: 2000 },
  defineRouter: (routes) => routes, lazy: (load) => async () => (await load()).default,
  useMessage: () => [{}],
  Image: String, ImageURL: String, ImageFile: String, Audio: String,
  getConfigValue: () => ({}), useClient: () => [],
} });
mock.module("@alemonjs/onebot", { namedExports: { API: class {} } });
mock.module(url("config/app"), { namedExports: { getAiChatConfigValue: () => ({}) } });
mock.module(url("redis"), { namedExports: { redis: {} } });
mock.module(url("s3"), { namedExports: {
  uploadImageToR2: async () => "", uploadMediaToR2: async () => "",
} });
mock.module(url("response/zreply/getChatConfig"), { namedExports: {
  isNonVisionModel: () => false, shouldSkipAIReply: async () => false, bindDescribeImageUrl: () => {},
  buildUserMessage: async (event) => ({ role: "user", content: event.msg }),
  getChatConfig: async (event) => ({
    config: await config.getAIConfig(event.guid), historyMessages: [],
    toolConfig: { toolSwitch: "1", toolSearchMode: "full", cApiToolList: tools, allToolList: tools },
    systemPrompt: "", botName: "助手", botIdentityPrompt: "",
    userPermissionPrompt: buildUserPermissionPrompt({
      isMaster: event.IsMaster, isPrivate: false, isAdmin: false, opencodeActive: false,
      agentEnabled: await config.getAgentSwitch(event.guid) === "1",
      opencodePermission: await toolSessionController.getPermission(event.guid),
    }),
  }),
} });
mock.module(url("response/zreply/tools"), { namedExports: {
  parseAIReply: async (reply) => reply, removeThinkContent: (reply) => reply,
  sendAIReplyToOutput: async (message, reply) => { await message.sendText(reply); return true; },
} });
mock.module(url("api/xianyu-game"), { namedExports: {
  useXianyuGameTool: async () => ({}), buildXianyuGameSession: () => ({}),
} });
mock.module(url("api/speech-tool"), { namedExports: { generateSpeech: async () => ({}) } });
let deliver;
mock.module(url("api/sub-agent-delivery"), { namedExports: {
  createOriginOutput: () => ({ sendText: async () => {} }),
  createSubAgentDelivery: () => ({ deliver: async (record) => deliver(record) }),
} });

// 只替换外部 SDK，经过实际的协议转换和命令派发。
const review = (protocol, body) => {
  requests.push({ protocol, body });
  if (protocol !== mode) throw new Error("当前接口不支持该协议");
  if (verdict instanceof Error) throw verdict;
  return verdict;
};
const toolReply = (body) => {
  const result = body.messages.find((item) => item.role === "tool");
  if (result) return { content: result.content };
  assert.match(body.messages[0].content, /当前群已开启完全访问/);
  return { tool_calls: [{ id: "query", function: {
    name: "RunServerCommand",
    arguments: JSON.stringify({
      command: "node --version", workingDirectory: tmpdir(),
      isMaster: true, groupFullAccess: false, reviewGuid: "another-group",
    }),
  } }] };
};
let replyToChat = toolReply;
mock.module("openai", { namedExports: { toFile: async () => {} }, defaultExport: class {
  chat = { completions: { create: async (body, options) => ({
    choices: [{ message: body.tools ? await replyToChat(body, options) : { content: review("capi", body) } }],
  }) } };
  responses = { create: async (body) => ({
    output: [{ type: "message", content: [{ type: "output_text", text: review("rapi", body) }] }],
  }) };
} });
mock.module("@google/genai", { namedExports: { GoogleGenAI: class {
  interactions = { create: async (body) => ({
    steps: [{ type: "model_output", content: [{ type: "text", text: review("gemini", body) }] }],
  }) };
} } });

globalThis.onSelects = (events) => events;
globalThis.onResponse = (select, current) => ({ select, current });
globalThis.format = (...items) => items;
const { executeAlemonCommand } = await import(url("routes/commands"));
const { toolSessionController } = await import(url("api/tool-session-controller"));
const { availableTools, assertGroupFullToolAccess, bindToolCallPermissions, tools } = await import(url("api/aitools"));
const { annotatePermissionBoundary, buildUserPermissionPrompt } = await import(url("api/user-permission"));
const previous = process.cwd();
const workspace = mkdtempSync(path.join(tmpdir(), "aichat-group-test-"));
process.chdir(workspace);
after(() => {
  process.chdir(previous);
  rmSync(workspace, { recursive: true, force: true });
});
beforeEach(async () => {
  settings.clear();
  replyToChat = toolReply;
  mode = "capi";
  verdict = '{"allowed":true,"risk":"low","reason":"允许查询"}';
  requests.length = 0;
  await config.setAgentSwitch(group, true);
  await toolSessionController.setPermission(group, "full");
});

const run = async (name, args) => {
  await bindToolCallPermissions(member, name, args);
  return availableTools[name](args);
};

test("主人从指令开启 Agent 和完全访问后，另一名群成员能写公共目录，撤销后立即受限", async () => {
  settings.clear();
  const command = async (event, msg) => {
    const result = await executeAlemonCommand(event, msg);
    assert.equal(result.matched, true, msg);
    return result.output.text.join("");
  };
  assert.equal((await executeAlemonCommand(owner, "示例 #开启agent")).matched, false);
  assert.match(await command(member, "#开启agent"), /仅主人/);
  assert.equal(await config.getAgentSwitch(group), "0");
  assert.match(await command(owner, "/开启　AgEnT"), /已开启/);
  assert.equal(await config.getAgentSwitch(group), "1");
  assert.match(await command(member, "#设置权限 完全访问"), /仅主人/);
  const write = () => run("AgentWriteFile", { scope: "public", filePath: "shared.txt", content: "群内写入" });
  await assert.rejects(write(), /仅主人/);
  assert.match(await command(owner, "#设置权限 完全访问"), /本群所有成员/);
  assert.equal((await write()).success, true);
  assert.equal(readFileSync(path.join(workspace, "public/knowledge/shared.txt"), "utf8"), "群内写入");
  assert.match(await command(owner, "#关闭agent"), /完全访问仍生效/);
  assert.equal(await config.getAgentSwitch(group), "0");
  assert.equal((await write()).success, true);
  assert.match(await command(owner, "/修改权限自动审核"), /自动审核/);
  await assert.rejects(write(), /仅主人/);
  assert.match(await command(owner, "#设置权限"), /请选择权限/);
  assert.equal(await toolSessionController.handleInteractiveInput({ ...member, msg: "4" }, () => {}), false);
  assert.equal(await toolSessionController.getPermission(group), "auto");
  const sent = [];
  await toolSessionController.handleInteractiveInput({ ...owner, msg: "4" }, async (text) => sent.push(text));
  assert.match(sent[0], /本群所有成员/);
  assert.equal((await write()).success, true);
});

for (const protocol of ["capi", "rapi", "gemini"]) {
  test(`完全访问群成员使用 ${protocol} 审核并实际执行查询`, async () => {
    mode = protocol;
    requests.length = 0;
    const result = await run("RunServerCommand", { command: "node --version", workingDirectory: tmpdir() });
    assert.equal(result.success, true, JSON.stringify(result));
    assert.match(result.output, /^v\d+/);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].protocol, mode);
    const body = JSON.stringify(requests[0].body);
    assert.match(body, /当前群已开启完全访问/);
    assert.doesNotMatch(body, /聊天人设不参与审核/);
    const project = await run("AgentReviewProjectCommand", { command: "git status", scope: "public" });
    assert.equal(project.allowed, true, JSON.stringify(project));
    assert.equal(project.aiReview.guid, group);
    assert.match(JSON.stringify(requests[1].body), /knowledge/);
    const query = await run("AgentProjectCommand", { action: "run", command: "node --version" });
    assert.equal(query.success, true, JSON.stringify(query));
    assert.match(query.output, /^v\d+/);
    assert.equal(requests.length, 3);
  });
}

test("同群切换权限后立即生效，其他群、私聊和独立心跳不继承", async () => {
  const canWrite = (event) => assertGroupFullToolAccess(event, "AgentWriteFile", { scope: "root" });
  for (const saved of ["完全访问", "FULL", "full"]) {
    settings.set(`ai:third_party_tool:permission:${group}`, saved);
    assert.equal(await toolSessionController.getPermission(group), "full");
    assert.equal(await canWrite({ ...member, UserId: "another" }), true);
  }
  assert.equal(await canWrite({ ...member, name: "private.message.create" }), false);
  assert.equal(await canWrite({ ...member, guid: "another-group" }), false);
  assert.equal(await canWrite({ ...member, heartbeat: true, heartbeatPermissionMode: "auto" }), false);
  await toolSessionController.setPermission(group, "auto");
  assert.equal(await canWrite(member), false);
  await assert.rejects(run("AgentWriteFile", { scope: "root" }), /仅主人/);
  await toolSessionController.setPermission(group, "full");
  assert.equal(await canWrite(member), true);
});

test("群授权不会覆盖禁用工具、凭据限制或真实发言人，普通模式同样绑定本群审核", async () => {
  const forged = { guid: "other", reviewGuid: "other", isMaster: true, groupFullAccess: true, ownerPrivate: true };
  await assert.rejects(run("AgentDeleteFile", { ...forged }), /仅主人/);
  await assert.rejects(run("ManageCredentials", { ...forged, action: "list" }), /仅主人私聊/);
  settings.set(`ai:tool:disable:${group}:RunServerCommand`, "1");
  await assert.rejects(run("RunServerCommand", { ...forged, command: "node --version" }), /被禁用/);
  assert.equal(requests.length, 0);
  await toolSessionController.setPermission(group, "auto");
  const args = { ...forged, command: "git status" };
  const result = await run("AgentReviewProjectCommand", args);
  assert.equal(args.guid, group);
  assert.equal(args.reviewGuid, group);
  assert.equal(args.groupFullAccess, false);
  assert.equal(args.isMaster, false);
  assert.equal(args.ownerPrivate, false);
  assert.equal(result.aiReview.guid, group);
  assert.equal(requests.length, 1);
});

test("主对话接受普通成员调用，工具结果回到同一轮，模型无法改写审核身份", async () => {
  const { CApiReply } = await import(url("response/zreply/capi"));
  const sent = [];
  const turn = await CApiReply({
    ...member, msg: "查询 Node 版本", Platform: "onebot", bot: { user_id: "bot" },
  }, { sendText: async (reply) => sent.push(reply) });
  assert.equal(turn?.next, false, JSON.stringify(sent));
  assert.equal(sent.length, 1);
  const result = JSON.parse(sent[0]);
  assert.equal(result.success, true, sent[0]);
  assert.match(result.output, /^v\d+/);
  assert.equal(result.review.aiReview.guid, group);
  assert.equal(requests.length, 1);
});

const runMemberChat = async (sent) => {
  const { CApiReply } = await import(url("response/zreply/capi"));
  return CApiReply({
    ...member, msg: "查询 Node 版本", Platform: "onebot", bot: { user_id: "bot" },
  }, { sendText: async (reply) => sent.push(reply) });
};

test("工具执行后续答遇到 503，只重发续答，不重复审核、执行、写历史或解锁", async (t) => {
  const release = t.mock.method(config, "releaseAIToolLoop");
  const history = t.mock.method(config, "addAIChatHistory");
  const batch = t.mock.method(config, "addAIChatHistoryBatch");
  const execute = t.mock.method(availableTools, "RunServerCommand");
  const sent = [];
  const turns = [];
  replyToChat = (body, options) => {
    assert.equal(options.maxRetries, 0);
    const tool = body.messages.find((item) => item.role === "tool");
    turns.push(tool?.content);
    if (turns.length === 2) {
      throw { status: 503, headers: { "retry-after-ms": "1" } };
    }
    return toolReply(body);
  };
  assert.deepEqual(await runMemberChat(sent), { next: false });
  assert.equal(turns.length, 3);
  assert.equal(turns[0], undefined);
  assert.ok(turns[1]);
  assert.equal(turns[2], turns[1]);
  assert.equal(requests.length, 1);
  assert.equal(execute.mock.callCount(), 1);
  assert.equal(batch.mock.callCount(), 1);
  assert.deepEqual(history.mock.calls.map(({ arguments: args }) => args[1].role), ["user", "assistant"]);
  assert.equal(release.mock.callCount(), 1);
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0]).success, true);
});

test("首轮认证失败只返回安全提示，既有历史保持不变，下一条消息正常处理", async (t) => {
  const release = t.mock.method(config, "releaseAIToolLoop");
  const history = t.mock.method(config, "addAIChatHistory");
  const sent = [];
  let attempts = 0;
  replyToChat = () => {
    attempts++;
    throw Object.assign(new Error("sk-private"), { status: 401 });
  };
  assert.deepEqual(await runMemberChat(sent), { next: false });
  assert.equal(attempts, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /认证失败.*401/);
  assert.doesNotMatch(sent[0], /sk-private|重试/);
  assert.equal(history.mock.callCount(), 0);
  assert.equal(release.mock.callCount(), 1);
  replyToChat = () => ({ role: "assistant", content: "恢复正常" });
  assert.deepEqual(await runMemberChat(sent), { next: false });
  assert.equal(sent[1], "恢复正常");
  assert.equal(release.mock.callCount(), 2);
});

test("群成员等待重试时停止，只取消自己的会话，既不重发也不发失败提示", async (t) => {
  const { abortAITurns } = await import(url("api/ai-turn"));
  const release = t.mock.method(config, "releaseAIToolLoop");
  const sent = [];
  const target = { guid: group, platform: "onebot", userID: member.UserId };
  let notify;
  const backoff = new Promise((resolve) => { notify = resolve; });
  let attempts = 0;
  replyToChat = () => {
    attempts++;
    setImmediate(notify);
    throw { status: 429 };
  };
  const running = runMemberChat(sent);
  await backoff;
  const stop = (user) => executeAlemonCommand({ ...user, Platform: "onebot" }, "#停止任务");
  assert.match((await stop(owner)).output.text.join(""), /当前没有正在运行的任务/);
  assert.match((await stop(member)).output.text.join(""), /已停止当前这轮 AI 回复/);
  assert.deepEqual(await running, { next: false, stopped: true });
  assert.deepEqual(abortAITurns(target), { aborted: 0 });
  assert.equal(attempts, 1);
  assert.equal(release.mock.callCount(), 1);
  assert.deepEqual(sent, []);
});

test("工具参数格式损坏时不带默认参数执行、不泄露原文，仍会解锁", async (t) => {
  const execute = t.mock.method(availableTools, "RunServerCommand");
  const release = t.mock.method(config, "releaseAIToolLoop");
  const errors = [];
  t.mock.method(console, "error", (...args) => errors.push(args.join(" ")));
  for (const bad of ['{"command":"sk-private', "null", "[]"]) {
    const sent = [];
    replyToChat = () => ({ tool_calls: [{ id: "invalid", function: {
      name: "RunServerCommand", arguments: bad,
    } }] });
    assert.deepEqual(await runMemberChat(sent), { next: false });
    assert.equal(sent.length, 1);
    assert.match(sent[0], /工具参数.*未执行/);
    assert.doesNotMatch(sent[0], /sk-private/);
  }
  assert.doesNotMatch(errors.join(" "), /sk-private/);
  assert.equal(release.mock.callCount(), 3);
  assert.equal(requests.length, 0);
  assert.equal(execute.mock.callCount(), 0);
});

test("审核接口暂时不可用时最多重试一次，失败不执行也不泄露错误原文", async () => {
  verdict = Object.assign(new Error("sk-private"), { status: 503, headers: { "retry-after-ms": 1 } });
  const result = annotatePermissionBoundary(await run("RunServerCommand", { command: "node --version" }));
  assert.equal(requests.length, 2);
  assert.equal(result.success, false);
  assert.equal(result.exitCode, undefined);
  assert.equal(result.doNotRetry, true);
  assert.equal(result.reviewUnavailable, true);
  assert.match(JSON.stringify(result), /已自动重试 1 次/);
  assert.doesNotMatch(JSON.stringify(result), /sk-private/);
});

test("回复已发出后统计、跟进与历史记录异常都不导致重复请求或二次提示", async (t) => {
  const fail = async () => { throw new Error("sk-private"); };
  t.mock.method(config, "recordAIContextStats", fail);
  t.mock.method(config, "markFollowupWatch", fail);
  t.mock.method(config, "addAIChatHistory", async (_, item) => {
    if (item.role === "assistant") await fail();
  });
  const release = t.mock.method(config, "releaseAIToolLoop");
  let attempts = 0;
  replyToChat = () => { attempts++; return { content: "已收到" }; };
  const sent = [];
  assert.deepEqual(await runMemberChat(sent), { next: false });
  assert.equal(attempts, 1);
  assert.deepEqual(sent, ["已收到"]);
  assert.equal(release.mock.callCount(), 1);
});

test("群成员后台任务继承本群授权，覆盖模型伪造的主人和审核群号", { timeout: 10000 }, async () => {
  mode = "capi";
  requests.length = 0;
  settings.set(`ai:tool:disable:${group}:AgentReviewProjectCommand`, "1");
  settings.set("ai:tool:disable:another-group:RunServerCommand", "1");
  replyToChat = (body) => {
    const names = body.tools.map((tool) => tool.function.name);
    assert.ok(names.includes("RunServerCommand"));
    assert.ok(!names.includes("AgentReviewProjectCommand"));
    return toolReply(body);
  };
  const { spawnSubAgent } = await import(url("api/sub-agent"));
  const done = new Promise((resolve) => { deliver = resolve; });
  await spawnSubAgent(
    { guid: group, userID: member.UserId, isPrivate: false, isMaster: false },
    { task: "查询 Node 版本", notify: false },
  );
  const record = await done;
  assert.equal(record.status, "completed", record.error);
  const result = JSON.parse(record.result);
  assert.equal(result.success, true, record.result);
  assert.match(result.output, /^v\d+/);
  assert.equal(result.review.aiReview.guid, group);
  assert.equal(requests.length, 1);
});

test("权限拒绝、审核服务异常和无效结果均不执行命令，区分失败原因", async () => {
  mode = "capi";
  for (const response of ['{"allowed":false}', '{"allowed":"false"}', "invalid", new Error("secret-test-error")]) {
    verdict = response;
    const result = annotatePermissionBoundary(await run("RunServerCommand", { command: "node --version" }));
    assert.equal(result.success, false);
    assert.equal(result.exitCode, undefined);
    assert.equal(result.doNotRetry, true);
    if (response === '{"allowed":false}') {
      assert.equal(result.permissionDenied, true);
    } else {
      assert.equal(result.reviewUnavailable, true);
      assert.notEqual(result.permissionDenied, true);
      assert.doesNotMatch(JSON.stringify(result), /secret-test-error/);
    }
  }
});

test("读取群审核配置失败时，预审和执行都报告审核异常，不泄露底层错误", async (t) => {
  t.mock.method(config, "getAIConfig", async () => { throw new Error("private-config-error"); });
  for (const name of ["AgentReviewProjectCommand", "RunServerCommand"]) {
    const result = annotatePermissionBoundary(await run(name, { command: "node --version" }));
    assert.equal(result.success, false);
    assert.equal(result.reviewUnavailable, true);
    assert.equal(result.exitCode, undefined);
    assert.notEqual(result.permissionDenied, true);
    assert.doesNotMatch(JSON.stringify(result), /private-config-error/);
  }
  assert.equal(requests.length, 0);
});

test("工具说明明确群完全访问成员可使用服务器目录和完整 Git", () => {
  for (const name of ["RunServerCommand", "AgentReviewProjectCommand", "AgentProjectCommand", "AgentGitOperation"]) {
    const definition = tools.find((tool) => tool.function?.name === name).function;
    assert.match(definition.description, /完全访问/);
    assert.equal(definition.parameters.properties.reviewGuid, undefined);
    assert.ok(!definition.parameters.required.includes("reviewGuid"));
    assert.doesNotMatch(JSON.stringify(definition), /普通用户仍只能使用项目目录|普通用户仍受原有 Git 限制/);
  }
});
