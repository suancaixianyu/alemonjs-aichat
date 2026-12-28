import { setTimeout } from 'node:timers/promises';

const keyOf = (event) => JSON.stringify([event.Platform || "", event.guid]);
const admissions = new Map();
const pendingAdmissions = new Map();
const queues = new Map();
/** 只串行指定键对应的工作，前一条失败后继续处理下一条。 */
const runInOrder = async (key, task) => {
    const current = (admissions.get(key) ?? Promise.resolve()).then(task);
    const tail = current.then(() => { }, () => { });
    admissions.set(key, tail);
    try {
        return await current;
    }
    finally {
        if (admissions.get(key) === tail)
            admissions.delete(key);
    }
};
/** 按消息到达顺序判定触发和归属，不等待模型回复，以便同一用户在执行期间追加消息。 */
const routeInOrder = async (event, route) => {
    const key = keyOf(event);
    const pending = pendingAdmissions.get(key) ?? new Set();
    const entry = { guid: event.guid, userID: String(event.UserId || ""), controller: new AbortController() };
    pending.add(entry);
    pendingAdmissions.set(key, pending);
    const { signal } = entry.controller;
    try {
        return await runInOrder(key, async () => {
            if (!signal.aborted)
                return route(signal);
        });
    }
    catch (error) {
        if (!signal.aborted)
            throw error;
    }
    finally {
        pending.delete(entry);
        if (!pending.size)
            pendingAdmissions.delete(key);
    }
};
const processQueue = async (key, queue) => {
    while (queue.length) {
        const job = queue[0];
        const { signal } = job.controller;
        try {
            // 同一个进程中的普通消息直接串行。只有定时任务、后台结果等抢到锁时才等待。
            while (!signal.aborted) {
                const handled = await job.run(signal, () => { job.waitingForLock = false; });
                if (handled || signal.aborted)
                    break;
                job.waitingForLock = true;
                // 平台发送回执可能很慢，不能让它阻塞后续抢锁和用户取消。
                void job.notify(1);
                await setTimeout(250, undefined, { signal });
            }
            job.resolve();
        }
        catch (error) {
            if (signal.aborted)
                job.resolve();
            else
                job.reject(error);
        }
        finally {
            queue.shift();
        }
    }
    queues.delete(key);
};
/** 返回 true 表示本轮处理完毕，false 仅表示 Redis 锁正被其他入口占用。 */
const enqueueAITurn = (event, run, onWait) => {
    const key = keyOf(event);
    const queue = queues.get(key) ?? [];
    const ahead = queue.length;
    let notice;
    const notify = (position) => notice ??= Promise.resolve()
        .then(() => onWait(position))
        .catch(() => console.warn("AI 排队提示发送失败，队列继续处理"));
    const completed = new Promise((resolve, reject) => {
        queue.push({
            guid: event.guid, userID: String(event.UserId || ""), controller: new AbortController(),
            waitingForLock: false, notify, run, resolve, reject,
        });
    });
    if (!ahead) {
        queues.set(key, queue);
        void processQueue(key, queue);
    }
    else {
        // 队首可能也在等后台任务释放锁，此时它也占一个排队位置。
        void notify(ahead + Number(queue[0].waitingForLock));
    }
    return completed;
};
const cancelPending = (key, matches, activeAborted) => {
    let cancelled = 0;
    for (const entry of pendingAdmissions.get(key) ?? []) {
        if (!matches(entry) || entry.controller.signal.aborted)
            continue;
        entry.controller.abort();
        cancelled++;
    }
    const queue = queues.get(key);
    if (!queue)
        return cancelled;
    for (let i = queue.length - 1; i >= 0; i--) {
        const job = queue[i];
        if (!matches(job) || job.controller.signal.aborted)
            continue;
        job.controller.abort();
        if (i > 0) {
            queue.splice(i, 1);
            job.resolve();
        }
        if (i > 0 || !activeAborted || job.waitingForLock)
            cancelled++;
    }
    return cancelled;
};
/** 停止指令仅影响本人。还在准备附件、尚未正式入队的消息也不能重新启动。 */
const cancelQueuedAITurns = (event, activeAborted) => {
    const userID = String(event.UserId || "");
    if (!userID)
        return 0;
    return cancelPending(keyOf(event), (entry) => entry.userID === userID, activeAborted);
};
/** 显式清空历史时，旧队列不能继续往已经清空的对话写入。 */
const cancelPendingForHistory = (guid) => {
    for (const key of new Set([...queues.keys(), ...pendingAdmissions.keys()])) {
        cancelPending(key, (entry) => !guid || entry.guid === guid, false);
    }
};

export { cancelPendingForHistory, cancelQueuedAITurns, enqueueAITurn, routeInOrder, runInOrder };
