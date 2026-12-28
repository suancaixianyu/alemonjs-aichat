import { test, mock } from "node:test";
import assert from "node:assert/strict";

class OneBot {}
class Scbbs {}
class Bubble {}
const config = {
  getBotInfoSwitch: async () => "1",
  setBotInfoSwitch: async () => {},
  appendChatContext: async () => {},
  appendFollowupMessage: async () => {},
  isFollowupWindowActive: async () => false,
};
mock.module(new URL("../lib/config.js", import.meta.url).href, { defaultExport: config });
mock.module("@alemonjs/onebot", { namedExports: { API: OneBot } });
mock.module("@alemonjs/scbbs", { namedExports: { API: Scbbs } });
mock.module("@alemonjs/bubble", { namedExports: { API: Bubble } });
mock.module("alemonjs", { namedExports: {
  Text: (v) => v, format: (...parts) => parts.join(""),
  useClient: (e, api) => {
    assert.equal(api, { onebot: OneBot, scbbs: Scbbs, bubble: Bubble }[e.Platform]);
    return [e.client];
  },
  useMessage: (e) => [{ send: async (text) => e.sent.push(text) }],
} });
globalThis.onMiddleware = (_, handler) => handler;
globalThis.onSelects = (events) => events;
const { default: receive } = await import("../lib/middleware/mw.js");
const run = async (Platform, value, client = {}, extra = {}) => {
  const e = {
    name: "message.create", MessageText: "当前消息", BotId: "88", UserId: "42",
    UserName: "用户", ChannelId: "群", Platform, value, client, sent: [], next: 0, ...extra,
  };
  await receive(e, () => e.next++);
  return e;
};

test("bot 信息开关共用完整指令，在平台接口不可用时仍可直接设置并只回执一次", async (t) => {
  const set = t.mock.method(config, "setBotInfoSwitch");
  const read = t.mock.method(config, "getBotInfoSwitch");
  const e = await run("bubble", {}, {}, { MessageText: " #关闭bot信息  " });
  assert.deepEqual(set.mock.calls[0].arguments, ["bubble", false]);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(e.sent.length, 1);
  assert.match(e.sent[0], /已关闭/);
  assert.equal(e.next, 0);
});

test("OneBot 简化文本和损坏消息段仍进入聊天，保留事件自身的艾特判断", async () => {
  const client = { getLoginInfo: async () => ({ nickname: "助手", user_id: 88 }) };
  for (const message of ["文本", [null, { type: "at" }, { type: "image" }, { type: "reply" }]]) {
    const e = await run("onebot", { message }, client, { IsAtMe: true });
    assert.deepEqual(e.at, []);
    assert.deepEqual(e.img, []);
    assert.equal(e.atBot, true);
    assert.equal(e.next, 1);
  }
});

test("社区引用兼容多层返回和私聊文本，回复机器人能触发且保留引用内容", async () => {
  const content = [{ type: "text", data: { text: "原消息" } }];
  const e = await run("scbbs", {}, {
    getGroupMessage: async () => [{ code: 2000, data: { code: 200, data: { fromUserId: 88, content } } }],
  }, { replyId: "r" });
  assert.equal(e.atBot, true);
  assert.deepEqual(e.reply.message, content);
  const p = await run("scbbs", {}, {
    getMessage: async () => ({ fromUserId: 88, content: "私聊" }),
  }, { name: "private.message.create", replyId: "r" });
  assert.equal(p.reply.message[0].data.text, "私聊");
});

test("仅聊天消息写入上下文和跟进，沿用入站时间与有效的原始消息 ID", async (t) => {
  const chat = t.mock.method(config, "appendChatContext");
  const follow = t.mock.method(config, "appendFollowupMessage");
  const client = { getLoginInfo: async () => ({ nickname: "助手", user_id: 88 }) };
  await run("onebot", { message_id: 17 }, client, { MessageId: "-1", __aiReceivedAt: 120.5 });
  await run("onebot", {}, client, { MessageText: " #修改权限" });
  await run("onebot", {}, client, { name: "private.message.create" });
  assert.equal(chat.mock.callCount(), 1);
  assert.equal(follow.mock.callCount(), 1);
  assert.equal(chat.mock.calls[0].arguments[2].mid, "17");
  assert.equal(chat.mock.calls[0].arguments[2].at, 120.5);
  assert.equal(follow.mock.calls[0].arguments[2].at, 120.5);
});

test("Bubble 支持直接返回与数组回执，图片和文本引用可正常解析", async () => {
  const e = await run("bubble", { content: "请看", replyToId: "r" }, {
    getMe: async () => ({ botUser: { id: 88, name: "机器人" } }),
    request: async () => [{ data: {
      type: "image", authorId: 88, content: "引用", fileMeta: { attachments: [{ url: "a.png" }] },
    } }],
  });
  assert.equal(e.bot.nickname, "机器人");
  assert.equal(e.atBot, true);
  assert.equal(e.reply.message[0].data.text, "引用");
  assert.equal(e.reply.message[1].data.url, "https://bubble-oss-files.alemonjs.com/a.png");
  assert.equal(e.next, 1);
});

test("Bubble 机器人和引用接口报错可降级，纯附件不依赖 content 字段", async () => {
  const unavailable = async () => { throw new Error("unavailable"); };
  const e = await run("bubble", {
    replyToId: "r", fileMeta: { contentType: "image/png", url: "https://example.invalid/i" },
  }, { getMe: unavailable, request: unavailable }, { IsAtMe: true, MessageText: "" });
  assert.equal(e.botInfoFault, true);
  assert.equal(e.bot.user_id, "88");
  assert.equal(e.atBot, true);
  assert.deepEqual(e.img, ["https://example.invalid/i"]);
  assert.equal(e.next, 1);
});
