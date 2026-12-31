// src/api/sub-agent-progress.ts
const duration = (ms) => `${Math.max(0, ms / 1e3).toFixed(1)}秒`;
/** 只接受结构化阶段信息；任务原文、工具参数、结果和异常正文不进入日志。 */
const createSubAgentProgress = (options) => {
	const now = options.now ?? Date.now;
	const startedAt = now();
	const id = /^sub_[a-f0-9]{12}$/.test(options.id) ? options.id : "sub_task";
	let closed = false;
	let stage = "启动中";
	let round = 0;
	let pending = [];
	let chain = Promise.resolve();
	let timer;
	const deliver = (lines) => {
		if (!options.notify || !lines.length) return chain;
		const text = `后台任务 ${id}\n${lines.join("\n")}`;
		chain = chain.then(async () => {
			let timeout;
			try {
				await Promise.race([Promise.resolve().then(() => options.send(text)), new Promise((_, reject) => {
					timeout = setTimeout(() => reject(/* @__PURE__ */ new Error("progress timeout")), options.sendTimeoutMs ?? 8e3);
					timeout.unref?.();
				})]);
			} catch {
				options.log(`[子agent ${id}] 进度消息发送失败，任务继续执行`);
			} finally {
				if (timeout) clearTimeout(timeout);
			}
		});
		return chain;
	};
	const flush = () => {
		if (timer) clearTimeout(timer);
		timer = void 0;
		const lines = pending;
		pending = [];
		return deliver(lines);
	};
	const record = (line) => {
		const text = `[子agent ${id}] ${line}`;
		options.log(text);
		options.onActivity?.(line);
	};
	const heartbeat = setInterval(() => {
		if (closed) return;
		const line = `仍在执行：${stage}，总耗时 ${duration(now() - startedAt)}`;
		record(line);
		pending = [...pending, line].slice(-3);
		flush();
	}, options.heartbeatMs ?? 3e4);
	heartbeat.unref?.();
	const emit = (event) => {
		if (closed) return;
		round = event.round ?? round;
		const tool = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(event.tool || "") ? event.tool : "未知工具";
		let line;
		switch (event.type) {
			case "started":
				line = "已启动";
				stage = "启动中";
				break;
			case "thinking":
				line = `第 ${round} 轮：正在请求 AI`;
				stage = `第 ${round} 轮等待 AI`;
				break;
			case "tool_start":
				line = `第 ${round} 轮：开始 ${tool}`;
				stage = `第 ${round} 轮执行 ${tool}`;
				break;
			case "tool_finish":
				line = `第 ${round} 轮：${tool} ${event.success ? "成功" : "失败"}（${duration(event.durationMs ?? 0)}）`;
				stage = `第 ${round} 轮分析工具结果`;
				break;
			default:
				line = `${event.type === "completed" ? "已完成" : event.type === "cancelled" ? "已取消" : "执行失败"}，共 ${round} 轮，总耗时 ${duration(now() - startedAt)}`;
				closed = true;
				clearInterval(heartbeat);
		}
		record(line);
		pending = [...pending, line].slice(-3);
		if (event.type === "started" || closed) flush();
		else if (!timer && options.notify) {
			timer = setTimeout(() => {
				flush();
			}, options.intervalMs ?? 5e3);
			timer.unref?.();
		}
	};
	return {
		emit,
		flush,
		finish: async (status) => {
			emit({ type: status });
			await chain;
		}
	};
};

export { createSubAgentProgress };