import { browserProfilePath } from "../paths.js";
import { looseFingerprint } from "../ds/text.js";
import { describeHistoryRows, normalizeHistoryRows, pickNewMessage } from "../ds/history.js";
import { CdpClient, fetchCdpVersion, listCdpTargets, openCdpTarget } from "./cdp.js";
import { createRequire } from "node:module";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";

// src/api/ds-tts/browser/page.ts
/**
* DS 网页驱动（CDP）：把待读文本变成 DS 会话里的一条真实消息，并取回它的 message_id。
*
* 这是整个插件唯一"脏"的地方，也是腿1 的全部价值所在：用**真实浏览器真行为**
* 完成投递，于是 DeepSeekHashV1 的 PoW、Cloudflare 的 cf_clearance、浏览器 TLS
* 指纹全部由页面自己处理，我们一行都不碰。
*
* 安全约定：`userToken` 只在页面上下文里读出来用于**当次**请求，宿主不落盘、不日志化。
*/
/** DS 网页 origin。 */
const DS_ORIGIN = "https://chat.deepseek.com";
/**
* 在候选路径里找出浏览器可执行文件。
* @param explicit - 配置里的显式路径。
* @returns 可用路径；找不到时 undefined。
*/
function detectBrowserExecutable(explicit) {
	if (explicit !== "" && existsSync(explicit)) return explicit;
	const candidates = [];
	if (process.platform === "win32") {
		const pf = process.env.ProgramFiles ?? "C:\\Program Files";
		const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
		const local = process.env.LOCALAPPDATA ?? "";
		candidates.push(join(pf, "Microsoft", "Edge", "Application", "msedge.exe"), join(pf86, "Microsoft", "Edge", "Application", "msedge.exe"), join(pf, "Google", "Chrome", "Application", "chrome.exe"), join(pf86, "Google", "Chrome", "Application", "chrome.exe"));
		if (local !== "") {
			candidates.push(join(local, "Microsoft", "Edge", "Application", "msedge.exe"));
			candidates.push(join(local, "Google", "Chrome", "Application", "chrome.exe"));
		}
	} else {
		candidates.push("/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge");
		try {
			const exe = createRequire(import.meta.url)("playwright-core")?.chromium?.executablePath?.();
			if (typeof exe === "string" && exe !== "") candidates.unshift(exe);
		} catch {}
	}
	for (const candidate of candidates) if (existsSync(candidate)) return candidate;
}
/**
* 确保有一个可用的 CDP 端点（优先复用，必要时按配置拉起专用浏览器）。
* @param options - 浏览器相关配置。
* @returns 浏览器句柄或结构化失败。
*/
async function ensureBrowser(options) {
	if (options.cdpUrl !== "") {
		const base = options.cdpUrl.replace(/\/+$/, "");
		const version = await fetchCdpVersion(base, 3e3);
		if (version === void 0) return {
			ok: false,
			code: "NO_BROWSER",
			error: `配置的 CDP 端点不可达：${base}`,
			detail: "确认浏览器是以 --remote-debugging-port 启动的，或在设置里清空 cdpUrl 让 ds-tts 自动拉起专用浏览器"
		};
		return {
			ok: true,
			base,
			browser: version.browser,
			launched: false
		};
	}
	const base = `http://127.0.0.1:${options.cdpPort.toString()}`;
	const existing = await fetchCdpVersion(base, 2e3);
	if (existing !== void 0) return {
		ok: true,
		base,
		browser: existing.browser,
		launched: false
	};
	if (!options.autoLaunch) return {
		ok: false,
		code: "NO_BROWSER",
		error: `127.0.0.1:${options.cdpPort.toString()} 上没有可用的浏览器调试端点`,
		detail: "autoLaunch 已关闭；请手动以 --remote-debugging-port 启动浏览器，或打开 autoLaunch"
	};
	const executable = detectBrowserExecutable(options.browserPath);
	if (executable === void 0) return {
		ok: false,
		code: "NO_BROWSER",
		error: "没有找到 Edge / Chrome 可执行文件",
		detail: "请用 #DS朗读配置 填写 browserPath（Linux 例：/usr/bin/google-chrome；Windows 可指向 msedge.exe / chrome.exe）"
	};
	const profileDir = options.userDataDir !== "" ? options.userDataDir : browserProfilePath();
	const child = spawn(executable, [
		`--remote-debugging-port=${options.cdpPort.toString()}`,
		`--user-data-dir=${profileDir}`,
		"--no-first-run",
		"--no-default-browser-check",
		"--disable-features=Translate",
		`${DS_ORIGIN}/`
	], {
		detached: true,
		stdio: "ignore"
	});
	child.unref();
	const deadline = Date.now() + 25e3;
	while (Date.now() < deadline) {
		await new Promise((resolve) => setTimeout(resolve, 500));
		const version = await fetchCdpVersion(base, 1500);
		if (version !== void 0) return {
			ok: true,
			base,
			browser: version.browser,
			launched: true,
			child
		};
	}
	return {
		ok: false,
		code: "NO_BROWSER",
		error: "专用浏览器已启动但调试端点始终没起来",
		detail: `已用 ${executable}（profile=${profileDir}，port=${options.cdpPort.toString()}）启动，25s 内 /json/version 无响应`
	};
}
/**
* 判断一个 URL 是否属于 DS 网页。
* @param url - 待判断的 URL。
* @returns 是否是 chat.deepseek.com 的页面。
*/
function isDsUrl(url) {
	try {
		return new URL(url).hostname === "chat.deepseek.com";
	} catch {
		return false;
	}
}
/**
* 列出当前打开着的 DS 页面（只读，不打开/不导航任何标签页）。
* @param base - CDP HTTP 端点。
* @returns 可连接的 DS 页面 target 列表。
*/
async function listDsPages(base) {
	return (await listCdpTargets(base)).filter((t) => t.type === "page" && isDsUrl(t.url) && t.webSocketDebuggerUrl !== void 0);
}
/**
* 决定用哪个 DS 页面。
*
* 优先级：① URL 带我们专用会话 id 的页面 → ② 任何已开着的 DS 页面 → ③ 才新开。
* 只在第 ③ 种情况下才会新增标签页（绝不关闭别人的页面）。
* @param targets - `/json/list` 给出的全部目标。
* @param chatSessionId - ds-tts 专用会话 id（空串表示还没有）。
* @returns 复用目标或要打开的 URL。
*/
function chooseWorkTarget(targets, chatSessionId) {
	const pages = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl !== void 0 && isDsUrl(t.url));
	if (chatSessionId !== "") {
		const mine = pages.find((t) => t.url.includes(chatSessionId));
		if (mine !== void 0) return {
			kind: "reuse",
			target: mine
		};
		return {
			kind: "open",
			url: `${DS_ORIGIN}/a/chat/s/${chatSessionId}`
		};
	}
	const existing = pages[pages.length - 1];
	if (existing !== void 0) return {
		kind: "reuse",
		target: existing
	};
	return {
		kind: "open",
		url: `${DS_ORIGIN}/`
	};
}
/**
* 选出/打开一个用来投递的 DS 页面。
* @param base - CDP HTTP 端点。
* @param chatSessionId - ds-tts 专用会话 id（空串表示需要一个新会话）。
* @returns 页面 target 或阶段失败信息。
*/
async function pickWorkPage(base, chatSessionId) {
	const plan = chooseWorkTarget(await listCdpTargets(base), chatSessionId);
	if (plan.kind === "reuse") return {
		ok: true,
		target: plan.target
	};
	const opened = await openCdpTarget(base, plan.url);
	if (opened === void 0) return {
		ok: false,
		code: "NO_BROWSER",
		error: "无法打开 DS 页面",
		detail: `url=${plan.url}`
	};
	return {
		ok: true,
		target: opened
	};
}
/**
* 判断页面是否真的落在 DS 源上并且可用（纯函数，可单测）。
*
* 为什么需要它：`/json/new` 返回时新标签页往往还在 `about:blank`，此时
* `localStorage` 会抛 SecurityError。早先的实现 attach 后**立刻**读 token，
* 于是把"页面还没导航"误判成"未登录"。
* @param href - 页面当前 URL。
* @param readyState - `document.readyState`。
* @param canUseLocalStorage - 在该 document 上访问 `localStorage` 是否成功。
* @returns 是否已经可以安全地读登录态/执行投递。
*/
function dsOriginReady(href, readyState, canUseLocalStorage) {
	return isDsUrl(href) && readyState === "complete" && canUseLocalStorage;
}
/**
* 轮询等到页面落在 DS 源上、加载完成、且 `localStorage` 可用。
* @param client - 页面 CDP 连接。
* @param timeoutMs - 超时毫秒。
* @returns 就绪时的 URL；超时返回失败（detail 带实际观察到的 href，便于定位）。
*/
async function waitForDsOrigin(client, timeoutMs = 2e4) {
	const expression = `(() => {
    let ls = false
    try { localStorage.getItem('userToken'); ls = true } catch { ls = false }
    return JSON.stringify({ href: location.href, ready: document.readyState, ls })
  })()`;
	const deadline = Date.now() + timeoutMs;
	let lastHref = "(unknown)";
	let lastState = "";
	while (Date.now() < deadline) {
		try {
			const raw = await evaluate(client, expression, { timeoutMs: 8e3 });
			if (typeof raw === "string") try {
				const parsed = JSON.parse(raw);
				lastHref = parsed.href ?? lastHref;
				lastState = `${parsed.ready ?? "?"}/ls=${String(parsed.ls ?? false)}`;
				if (dsOriginReady(lastHref, parsed.ready ?? "", parsed.ls === true)) return {
					ok: true,
					href: lastHref
				};
			} catch {}
		} catch (error) {
			lastState = error instanceof Error ? error.message.slice(0, 80) : String(error);
		}
		await new Promise((resolve) => setTimeout(resolve, 300));
	}
	return {
		ok: false,
		detail: `页面未在 ${timeoutMs.toString()}ms 内就绪：href=${lastHref} state=${lastState}`
	};
}
/** 求值辅助函数：把返回值取成 JSON。 */
async function evaluate(client, expression, options = {}) {
	const result = await client.send("Runtime.evaluate", {
		expression,
		returnByValue: true,
		awaitPromise: options.awaitPromise ?? false,
		userGesture: true,
		allowUnsafeEvalBlockedByCSP: false
	}, options.timeoutMs ?? 3e4);
	if (result.exceptionDetails !== void 0) {
		const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "unknown";
		throw new Error(`页面脚本异常：${detail.slice(0, 300)}`);
	}
	return result.result?.value;
}
/** 输入框探测脚本（多个候选选择器 + 可见性判断），命中后打标记便于后续操作。 */
const COMPOSER_PROBE = `(() => {
  const selectors = ['textarea[placeholder]', 'textarea', 'div[contenteditable="true"]', '[contenteditable="true"]']
  const old = document.querySelector('[data-ds-tts-composer]')
  if (old) old.removeAttribute('data-ds-tts-composer')
  for (const sel of selectors) {
    for (const el of Array.from(document.querySelectorAll(sel))) {
      const r = el.getBoundingClientRect()
      if (r.width < 80 || r.height < 10) continue
      const style = window.getComputedStyle(el)
      if (style.visibility === 'hidden' || style.display === 'none') continue
      el.setAttribute('data-ds-tts-composer', '1')
      el.focus()
      return { sel, tag: el.tagName, editable: el.isContentEditable === true, placeholder: el.getAttribute('placeholder') || '' }
    }
  }
  return null
})()`;
/** 读输入框当前文本。 */
const COMPOSER_READ = `(() => {
  const el = document.querySelector('[data-ds-tts-composer]')
  if (!el) return null
  return el.isContentEditable === true ? (el.innerText || '') : (el.value || '')
})()`;
/** 尝试点发送按钮（真实 click 事件，React 会认）。 */
const SEND_BUTTON_CLICK = `(() => {
  const isVisible = (el) => { const r = el.getBoundingClientRect(); return r.width > 8 && r.height > 8 }
  const texts = ['发送', 'Send', 'send']
  const buttons = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isVisible)
  const bySubmit = buttons.find((b) => b.getAttribute('type') === 'submit' && b.disabled !== true)
  const byLabel = buttons.find((b) => {
    if (b.disabled === true) return false
    const hay = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.textContent || '')).trim()
    return texts.some((t) => hay.includes(t))
  })
  const target = byLabel || bySubmit
  if (!target) return null
  target.click()
  return ((target.getAttribute('aria-label') || target.getAttribute('title') || target.textContent || '') + '').trim().slice(0, 60)
})()`;
/**
* 读取页面登录态与 token。
*
* token 只在内存里返回给调用方当次使用；**不要**写进日志或配置。
* @param client - 页面 CDP 连接。
* @returns token（未登录为空串）。
*/
async function readToken(client) {
	const value = await evaluate(client, `(() => {
      try {
        const raw = localStorage.getItem('userToken')
        if (!raw) return ''
        const parsed = JSON.parse(raw)
        if (typeof parsed === 'string') return parsed
        if (parsed && typeof parsed.value === 'string') return parsed.value
        return ''
      } catch { return '' }
    })()`);
	return typeof value === "string" ? value : "";
}
/**
* 读当前页面 URL。
* @param client - 页面 CDP 连接。
* @returns 绝对 URL（失败时为空串）。
*/
async function readPageUrl(client) {
	const value = await evaluate(client, "location.href");
	return typeof value === "string" ? value : "";
}
/**
* 从 URL 里抽出 DS 会话 id。
* @param url - 页面 URL。
* @returns 会话 id；非会话页返回空串。
*/
function sessionIdFromUrl(url) {
	return /\/a\/chat\/s\/([0-9a-zA-Z-]{8,})/.exec(url)?.[1] ?? "";
}
/**
* 等页面进入可投递状态（document 完成 + 找到输入框）。
* @param client - 页面 CDP 连接。
* @param timeoutMs - 超时毫秒。
* @returns 输入框信息；超时返回 undefined。
*/
async function waitForComposer(client, timeoutMs = 3e4) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const info = await evaluate(client, COMPOSER_PROBE, { timeoutMs: 8e3 });
			if (info !== void 0 && info !== null) return info;
		} catch {}
		await new Promise((resolve) => setTimeout(resolve, 600));
	}
}
/**
* 把一段文本投递进当前 DS 会话（聚焦输入框 → 插入文本 → 校验 → 提交）。
* @param client - 页面 CDP 连接。
* @param text - 待投递文本。
* @returns 投递结果或结构化失败。
*/
async function deliverText(client, text) {
	const composer = await waitForComposer(client, 3e4);
	if (composer === void 0) return {
		ok: false,
		code: "DELIVER_FAILED",
		error: "在 DS 页面里找不到输入框",
		detail: "可能是 DS 前端改版或页面未加载完成；可在状态页确认页面 URL 是否正确"
	};
	await client.send("Input.insertText", { text }, 2e4);
	const typed = await evaluate(client, COMPOSER_READ);
	const expected = looseFingerprint(text);
	const actual = looseFingerprint(typeof typed === "string" ? typed : "");
	if (actual === "" || !actual.includes(expected.slice(0, Math.min(60, expected.length)))) return {
		ok: false,
		code: "DELIVER_FAILED",
		error: "文本没有真正进入 DS 输入框",
		detail: `selector=${composer.sel} 读到 ${String(typeof typed === "string" ? typed.length : -1)} 字符`
	};
	const clicked = await evaluate(client, SEND_BUTTON_CLICK, { timeoutMs: 1e4 });
	if (typeof clicked === "string" && clicked !== "") return {
		ok: true,
		method: `send-button:${clicked}`,
		selector: composer.sel
	};
	await client.send("Input.dispatchKeyEvent", {
		type: "keyDown",
		key: "Enter",
		code: "Enter",
		windowsVirtualKeyCode: 13,
		nativeVirtualKeyCode: 13,
		text: "\r"
	});
	await client.send("Input.dispatchKeyEvent", {
		type: "keyUp",
		key: "Enter",
		code: "Enter",
		windowsVirtualKeyCode: 13,
		nativeVirtualKeyCode: 13
	});
	return {
		ok: true,
		method: "enter-key",
		selector: composer.sel
	};
}
/**
* 在页面上下文里取会话历史。
*
* 页面只负责**取原始行**（截断内容、只留最近若干条以限制 CDP 负载）；
* 字段解释全部交给宿主侧的 ds/history.ts —— 那里是纯函数、可单测，
* 而且失败时能直接把"实际字段名"报出来，不用靠实测撞。
* @param client - 页面 CDP 连接。
* @param chatSessionId - DS 会话 id。
* @param timeoutMs - 超时毫秒。
* @returns 归一化后的历史与取样诊断，或结构化失败。
*/
async function readHistory(client, chatSessionId, timeoutMs = 2e4) {
	const expression = `(async () => {
    try {
      const token = (() => { try { const v = JSON.parse(localStorage.getItem('userToken') || 'null'); return (v && typeof v.value === 'string') ? v.value : (typeof v === 'string' ? v : '') } catch { return '' } })()
      const res = await fetch('/api/v0/chat/history_messages?chat_session_id=' + encodeURIComponent(${JSON.stringify(chatSessionId)}), {
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      })
      const json = await res.json()
      const biz = json && json.data && json.data.biz_data
      const list = (biz && biz.chat_messages) || []
      const trimmed = list.slice(Math.max(0, list.length - 40)).map((row) => {
        if (!row || typeof row !== 'object') return row
        const copy = Object.assign({}, row)
        if (typeof copy.content === 'string' && copy.content.length > 8000) copy.content = copy.content.slice(0, 8000)
        if (Array.isArray(copy.content)) copy.content = copy.content.slice(0, 40)
        delete copy.thinking_content
        return copy
      })
      return { ok: true, rows: trimmed }
    } catch (e) {
      return { ok: false, error: String(e) }
    }
  })()`;
	try {
		const value = await evaluate(client, expression, {
			awaitPromise: true,
			timeoutMs
		});
		if (value === void 0 || value.ok !== true) return {
			ok: false,
			code: "DELIVER_FAILED",
			error: "读取 DS 会话历史失败",
			detail: value?.error ?? "页面内 fetch 无返回"
		};
		return {
			ok: true,
			messages: normalizeHistoryRows(value.rows),
			diagnostics: describeHistoryRows(value.rows)
		};
	} catch (error) {
		return {
			ok: false,
			code: "DELIVER_FAILED",
			error: "读取 DS 会话历史失败",
			detail: error instanceof Error ? error.message : String(error)
		};
	}
}
/**
* 轮询等待一条新消息出现。
*
* 优先等 `FINISHED` 的消息（避免对还在流式生成的助手回复取音频，那种情况下服务端
* 可能只看到半截正文）；到超时仍没等到完成态时，**退而接受**已经出现的那条，
* 而不是把一个本来能用的朗读判死。失败详情里带上真实角色/状态/字段名，便于一眼定位改版。
* @param client - 页面 CDP 连接。
* @param chatSessionId - DS 会话 id。
* @param options - 基线 / 角色 / 匹配文本 / 超时 / 取消。
* @returns 新消息（可能带"未等完成态"的说明）或结构化失败。
*/
async function waitForNewMessage(client, chatSessionId, options) {
	const interval = options.intervalMs ?? 1500;
	const deadline = Date.now() + options.timeoutMs;
	let loose;
	let lastDetail = "还没有看到新消息";
	let diagnostics = {
		count: 0,
		keys: [],
		roles: [],
		statuses: []
	};
	const baseOptions = {
		baselineIds: options.baselineIds,
		role: options.role,
		...options.matchText === void 0 ? {} : { matchText: options.matchText }
	};
	while (Date.now() < deadline) {
		if (options.signal?.aborted === true) return {
			ok: false,
			code: "CANCELLED",
			error: "已取消",
			detail: "等待新消息时被取消"
		};
		const history = await readHistory(client, chatSessionId, 2e4);
		if (!history.ok) lastDetail = `${history.error} / ${history.detail}`;
		else {
			diagnostics = history.diagnostics;
			const finished = pickNewMessage(history.messages, {
				...baseOptions,
				finishedOnly: true
			});
			if (finished !== void 0) return {
				ok: true,
				message: finished,
				degraded: false
			};
			const any = pickNewMessage(history.messages, baseOptions);
			if (any !== void 0) loose = any;
			lastDetail = `等待已完成的新 ${options.role} 消息（历史 ${diagnostics.count.toString()} 条，roles=[${diagnostics.roles.join(",")}] statuses=[${diagnostics.statuses.join(",")}] keys=[${diagnostics.keys.slice(0, 10).join(",")}]${loose === void 0 ? "" : "，已有未完成候选"}）`;
		}
		await new Promise((resolve) => setTimeout(resolve, interval));
	}
	if (loose !== void 0) return {
		ok: true,
		message: loose,
		degraded: true
	};
	return {
		ok: false,
		code: "MESSAGE_NOT_FOUND",
		error: "投递后没能取到对应的 DS 消息 id",
		detail: `${lastDetail}；诊断：count=${diagnostics.count.toString()} roles=[${diagnostics.roles.join(",")}] statuses=[${diagnostics.statuses.join(",")}] keys=[${diagnostics.keys.slice(0, 12).join(",")}]`
	};
}
/**
* 把文本写进页面剪贴板（投递失败时的降级：让用户手动粘一下）。
* @param client - 页面 CDP 连接。
* @param text - 待复制文本。
* @returns 是否成功。
*/
async function copyToPageClipboard(client, text) {
	try {
		return await evaluate(client, `(async () => { try { await navigator.clipboard.writeText(${JSON.stringify(text)}); return true } catch { return false } })()`, {
			awaitPromise: true,
			timeoutMs: 8e3
		}) === true;
	} catch {
		return false;
	}
}
/**
* 连到某个页面 target。
* @param target - `/json/list` 或 `/json/new` 给的目标。
* @returns CDP 客户端。
*/
async function attach(target) {
	const wsUrl = target.webSocketDebuggerUrl;
	if (wsUrl === void 0) throw new Error("target 没有 webSocketDebuggerUrl");
	return await CdpClient.connect(wsUrl);
}

export { attach, chooseWorkTarget, copyToPageClipboard, deliverText, dsOriginReady, ensureBrowser, isDsUrl, listDsPages, pickWorkPage, readHistory, readPageUrl, readToken, sessionIdFromUrl, waitForComposer, waitForDsOrigin, waitForNewMessage };