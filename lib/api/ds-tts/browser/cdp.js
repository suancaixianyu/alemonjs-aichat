import WebSocket from "ws";

// src/api/ds-tts/browser/cdp.ts
/**
* 极简 CDP（Chrome DevTools Protocol）客户端。
*
* 为什么自己写而不上 playwright/puppeteer：本包以 link: 装进 profile，pnpm 不会
* 为它建 node_modules，多一个重依赖就多一份解析风险；而这里只需要
* `/json/list` 找到页面 + 一条 WebSocket 上的 JSON-RPC，`ws` 就够。
*
* 连接策略：直接用**页面级** target 的 webSocketDebuggerUrl，命令不带 sessionId，
* 省掉 Target.attachToTarget / flatten 那套会话转发。
*/
/**
* 给 promise 加超时（超时时 reject，不取消底层操作）。
* @param promise - 原 promise。
* @param ms - 超时毫秒。
* @param message - 超时错误信息。
* @returns 原 promise 的结果。
*/
async function withTimeout(promise, ms, message) {
	let timer;
	try {
		return await Promise.race([promise, new Promise((_resolve, reject) => {
			timer = setTimeout(() => {
				reject(new Error(message));
			}, ms);
		})]);
	} finally {
		if (timer !== void 0) clearTimeout(timer);
	}
}
/**
* 取某个 CDP HTTP 端点的版本信息。
* @param base - 形如 `http://127.0.0.1:9222`。
* @param timeoutMs - 超时毫秒。
* @returns 版本信息；端点不可达时 undefined。
*/
async function fetchCdpVersion(base, timeoutMs = 3e3) {
	try {
		const res = await fetch(`${base.replace(/\/+$/, "")}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
		if (!res.ok) return void 0;
		const raw = await res.json();
		if (typeof raw !== "object" || raw === null) return void 0;
		const row = raw;
		const wsUrl = typeof row.webSocketDebuggerUrl === "string" ? row.webSocketDebuggerUrl : "";
		if (wsUrl === "") return void 0;
		return {
			browser: typeof row.Browser === "string" ? row.Browser : "",
			webSocketDebuggerUrl: wsUrl
		};
	} catch {
		return;
	}
}
/**
* 列出 CDP 端点上的所有调试目标。
* @param base - 形如 `http://127.0.0.1:9222`。
* @param timeoutMs - 超时毫秒。
* @returns 目标数组；失败时为空数组。
*/
async function listCdpTargets(base, timeoutMs = 5e3) {
	try {
		const res = await fetch(`${base.replace(/\/+$/, "")}/json/list`, { signal: AbortSignal.timeout(timeoutMs) });
		if (!res.ok) return [];
		const raw = await res.json();
		if (!Array.isArray(raw)) return [];
		return raw.filter((item) => typeof item === "object" && item !== null).map((row) => ({
			id: typeof row.id === "string" ? row.id : "",
			type: typeof row.type === "string" ? row.type : "",
			url: typeof row.url === "string" ? row.url : "",
			title: typeof row.title === "string" ? row.title : "",
			webSocketDebuggerUrl: typeof row.webSocketDebuggerUrl === "string" ? row.webSocketDebuggerUrl : void 0
		})).filter((target) => target.id !== "" && target.webSocketDebuggerUrl !== void 0);
	} catch {
		return [];
	}
}
/**
* 新开一个标签页（优先 `PUT /json/new`，失败则退回 `Target.createTarget`）。
* @param base - CDP HTTP 端点。
* @param url - 要打开的地址。
* @param timeoutMs - 超时毫秒。
* @returns 新目标，失败时 undefined。
*/
async function openCdpTarget(base, url, timeoutMs = 15e3) {
	const root = base.replace(/\/+$/, "");
	for (const method of ["PUT", "GET"]) try {
		const res = await fetch(`${root}/json/new?${encodeURIComponent(url)}`, {
			method,
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!res.ok) continue;
		const raw = await res.json();
		if (typeof raw !== "object" || raw === null) continue;
		const row = raw;
		if (typeof row.webSocketDebuggerUrl !== "string") continue;
		return {
			id: typeof row.id === "string" ? row.id : "",
			type: typeof row.type === "string" ? row.type : "page",
			url: typeof row.url === "string" ? row.url : url,
			title: "",
			webSocketDebuggerUrl: row.webSocketDebuggerUrl
		};
	} catch {}
}
/**
* 一条页面级 CDP 连接（JSON-RPC over WebSocket）。
*/
var CdpClient = class CdpClient {
	ws;
	nextId = 1;
	pending = /* @__PURE__ */ new Map();
	handlers = /* @__PURE__ */ new Map();
	closedReason = "";
	constructor(ws) {
		this.ws = ws;
		ws.on("message", (data) => {
			this.onMessage(typeof data === "string" ? data : data.toString("utf8"));
		});
		ws.on("close", (code, reason) => {
			this.closedReason = `CDP 连接关闭（code=${code.toString()} ${reason.toString().slice(0, 120)}）`;
			this.rejectAll(new Error(this.closedReason));
		});
		ws.on("error", (error) => {
			this.closedReason = `CDP 连接错误：${error.message}`;
			this.rejectAll(new Error(this.closedReason));
		});
	}
	/**
	* 连到一个页面级 target。
	* @param wsUrl - target 的 webSocketDebuggerUrl。
	* @param timeoutMs - 握手超时。
	* @returns CDP 客户端。
	*/
	static async connect(wsUrl, timeoutMs = 1e4) {
		const ws = new WebSocket(wsUrl, {
			perMessageDeflate: false,
			maxPayload: 67108864
		});
		await new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				try {
					ws.terminate();
				} catch {}
				reject(/* @__PURE__ */ new Error("连接 CDP target 超时"));
			}, timeoutMs);
			ws.once("open", () => {
				clearTimeout(timer);
				resolve();
			});
			ws.once("error", (error) => {
				clearTimeout(timer);
				reject(/* @__PURE__ */ new Error(`连接 CDP target 失败：${error.message}`));
			});
		});
		return new CdpClient(ws);
	}
	/** 连接是否已关闭。 */
	get isClosed() {
		return this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING;
	}
	/** 关闭原因（空串表示没出错）。 */
	get closeReason() {
		return this.closedReason;
	}
	rejectAll(error) {
		for (const [, entry] of this.pending) entry.reject(error);
		this.pending.clear();
	}
	onMessage(text) {
		let parsed;
		try {
			parsed = JSON.parse(text);
		} catch {
			return;
		}
		if (typeof parsed !== "object" || parsed === null) return;
		const msg = parsed;
		if (typeof msg.id === "number") {
			const entry = this.pending.get(msg.id);
			if (entry === void 0) return;
			this.pending.delete(msg.id);
			if (msg.error !== void 0) entry.reject(new Error(msg.error.message ?? "CDP 命令失败"));
			else entry.resolve(msg.result);
			return;
		}
		if (typeof msg.method === "string") {
			const set = this.handlers.get(msg.method);
			if (set === void 0) return;
			for (const handler of set) try {
				handler(msg.params);
			} catch {}
		}
	}
	/**
	* 发一条 CDP 命令。
	* @param method - CDP 方法名，例如 `Runtime.evaluate`。
	* @param params - 参数对象。
	* @param timeoutMs - 超时毫秒。
	* @returns 命令结果。
	*/
	async send(method, params = {}, timeoutMs = 3e4) {
		if (this.isClosed) throw new Error(this.closedReason !== "" ? this.closedReason : "CDP 连接已关闭");
		const id = this.nextId;
		this.nextId += 1;
		const result = new Promise((resolve, reject) => {
			this.pending.set(id, {
				resolve,
				reject
			});
		});
		this.ws.send(JSON.stringify({
			id,
			method,
			params
		}));
		return await withTimeout(result, timeoutMs, `CDP ${method} 超时`);
	}
	/**
	* 订阅一条 CDP 事件。
	* @param event - 事件名，例如 `Page.loadEventFired`。
	* @param handler - 处理函数。
	* @returns 取消订阅函数。
	*/
	on(event, handler) {
		let set = this.handlers.get(event);
		if (set === void 0) {
			set = /* @__PURE__ */ new Set();
			this.handlers.set(event, set);
		}
		set.add(handler);
		return () => {
			set?.delete(handler);
		};
	}
	/** 关闭连接。 */
	close() {
		try {
			this.ws.close();
		} catch {}
	}
};

export { CdpClient, fetchCdpVersion, listCdpTargets, openCdpTarget, withTimeout };