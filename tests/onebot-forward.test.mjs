import { test } from "node:test";
import assert from "node:assert/strict";
import { readForwards } from "../lib/api/onebot-forward.js";

const event = { Platform: "onebot", value: { raw_message: "[CQ:forward,id=A]" } };
test("OneBot 转发按顺序读取嵌套、图片并终止循环", async () => {
  const images = [], calls = [];
  const text = await readForwards(event, async id => {
    calls.push(id);
    return id === "A" ? { messages: [{ sender: { nickname: "甲" }, message: [
      { type: "text", data: { text: "你好" } },
      { type: "forward", data: { id: "B" } },
    ] }] } : [{ code: 200, data: { messages: [{ type: "node", data: {
      name: "乙", content: "[CQ:image,url=https://example.org/a][CQ:forward,id=A]",
    } }] } }];
  }, images);
  assert.deepEqual(calls, ["A", "B"]);
  assert.deepEqual(images, ["https://example.org/a"]);
  assert.match(text, /甲：你好.*乙：\[图片1\].*已省略/s);
});
test("引用内联转发、关闭图片及超长截断", async () => {
  const reply = { message: [{ type: "forward", data: { content: [
    { message: "[CQ:image,url=https://example.org/a]" + "文".repeat(13000) },
  ] } }] };
  const text = await readForwards({ Platform: "onebot", reply }, assert.fail);
  assert.match(text, /引用的.*图片已省略.*已截断/s);
  assert.ok(text.length < 12100);
});
test("读取失败可继续，其他平台不读取", async () => {
  assert.match(await readForwards(event, async () => { throw Error(); }), /读取失败/);
  assert.equal(await readForwards({ ...event, Platform: "scbbs" }, assert.fail), "");
});
