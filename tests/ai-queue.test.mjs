import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cancelQueuedAITurns, enqueueAITurn, routeInOrder,
} from "../lib/api/ai-queue.js";

const event = (UserId, Platform = "onebot") => ({ UserId, guid: "g", Platform });
const noop = async () => {};

test("同一会话 50 条消息按顺序执行，单条失败不阻塞队伍，其他平台独立", async () => {
  const first = Promise.withResolvers(), started = [], notices = [];
  let active = 0;
  const work = Array.from({ length: 50 }, (_, i) =>
    enqueueAITurn(event(String(i)), async () => {
      assert.equal(++active, 1);
      started.push(i);
      if (i === 0) await first.promise;
      active--;
      if (i === 9) throw new Error("测试队首失败");
      return true;
    }, async (position) => { notices.push(position); }));
  await enqueueAITurn(event("0", "scbbs"), async () => true, noop);
  assert.deepEqual(started, [0]);
  first.resolve();
  const results = await Promise.allSettled(work);
  assert.deepEqual(results.flatMap((result, i) => result.status === "rejected" ? [i] : []), [9]);
  assert.deepEqual(started, Array.from({ length: 50 }, (_, i) => i));
  assert.deepEqual(notices, started.slice(1));
});

test("排队提示没有回执也能立即取消等待中的本人，其他发言人继续", { timeout: 2500 }, async () => {
  const prompted = Promise.withResolvers(), receipt = Promise.withResolvers();
  let calls = 0;
  const waiting = enqueueAITurn(event("A"), async () => false, async (position) => {
    prompted.resolve(position);
    await receipt.promise;
  });
  assert.equal(await prompted.promise, 1);
  const another = enqueueAITurn(event("B"), async () => { calls++; return true; }, noop);
  assert.equal(cancelQueuedAITurns(event("A", "scbbs"), false), 0);
  assert.equal(cancelQueuedAITurns(event("A"), false), 1);
  await Promise.all([waiting, another]);
  assert.equal(calls, 1);
  receipt.resolve();
});

test("入口拒绝后仍处理后续消息，取消尚未开始的入口不会执行准备工作", async () => {
  const gate = Promise.withResolvers(), order = [];
  const failed = routeInOrder(event("A"), async () => {
    order.push("A");
    await gate.promise;
    throw new Error("测试分派失败");
  });
  const cancelled = routeInOrder(event("B"), async () => order.push("B"));
  const next = routeInOrder(event("C"), async () => order.push("C"));
  assert.equal(cancelQueuedAITurns(event("B"), false), 1);
  gate.resolve();
  await assert.rejects(failed, /测试分派失败/);
  await Promise.all([cancelled, next]);
  assert.deepEqual(order, ["A", "C"]);
});
