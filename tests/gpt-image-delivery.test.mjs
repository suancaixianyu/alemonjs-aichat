import assert from "node:assert/strict";
import { test, mock } from "node:test";
import path from "node:path";

const calls = [];
const client = {
  uploadGroupFile: async (args) => calls.push(args),
  uploadPrivateFile: async (args) => calls.push(args),
};
mock.module("alemonjs", { namedExports: { useClient: () => [client], useMessage: () => [] } });
mock.module("@alemonjs/onebot", { namedExports: { API: class {} } });
const stub = (file, namedExports) =>
  mock.module(new URL("../lib/" + file + ".js", import.meta.url).href, { namedExports });
stub("api/review", { imageReview: async () => ({ conclusion: "不合规" }) });
let options;
stub("s3", { uploadImageToR2: async (_, key, opts) => {
  options = opts;
  if (opts) return "https://example.org/generated.png";
  throw Error("offline");
} });
const { COMMAND_OUTPUT_CAPTURE } = await import("../lib/utils/command-message.js");
const { prepareGPTImage } = await import("../lib/api/gpt-image-delivery.js");
const source = "public/image_out/123-abcd.png";
const event = { Platform: "onebot", ChannelId: "12", UserId: "34" };

test("2K 上传保留长边，返回链接", async () => {
  assert.deepEqual(await prepareGPTImage(source, event, "1", 2048),
    { url: "https://example.org/generated.png" });
  assert.deepEqual(options, { maxWidth: 2048, maxHeight: 2048 });
  assert.equal(calls.length, 0);
});
test("审核拦截、SCBBS 和指令捕获均不直接发文件", async () => {
  assert.match((await prepareGPTImage(source, event, "0")).status, /未通过/);
  assert.deepEqual(await prepareGPTImage(source, { Platform: "scbbs" }, "1"), { url: source });
  await prepareGPTImage(source, { ...event, [COMMAND_OUTPUT_CAPTURE]: { sendToUser: false } }, "1");
  assert.equal(calls.length, 0);
});
test("上传失败只向当前群或私聊发原图，返回状态", async () => {
  for (const IsPrivate of [false, true]) {
    const result = await prepareGPTImage(source, { ...event, IsPrivate }, "1");
    assert.match(result.status, /发送原图文件/);
    assert.deepEqual(calls.pop(), {
      ...(IsPrivate ? { user_id: "34" } : { group_id: "12" }),
      name: path.basename(source), file: path.resolve(source),
    });
  }
});
