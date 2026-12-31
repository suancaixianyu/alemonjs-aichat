import { cacheDirPath } from "./paths.js";
import { audioUrlWithVersion, audioVersion, cacheId, cacheStats, pruneCache, readCache, shouldReadCache, writeCache } from "./audio/cache.js";
import { pcmDurationSeconds, pcmToWav, wavDurationSeconds } from "./audio/wav.js";
import { encodeOggToMp3, findFfmpeg, isOggContainer } from "./audio/convert.js";
import { normalizeForSpeech } from "./ds/text.js";
import { fetchVoices, setVoice, synthFromMessage } from "./ds/tts.js";
import { attach, deliverText, ensureBrowser, listDsPages, pickWorkPage, readHistory, readPageUrl, readToken, sessionIdFromUrl, waitForDsOrigin, waitForNewMessage } from "./browser/page.js";
import { fetchCdpVersion } from "./browser/cdp.js";
import { join } from "node:path";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";

// src/api/ds-tts/engine.ts
/**
* 合成编排引擎。
*
* 一条文本要走完的路：
*   串行排队 → 归一化 → 缓存查命中 → 确保浏览器 → 选/开专用 DS 页面 → 读 token（仅内存）
*   → 投递文本（v1 固定 echo：指令 → 助手回显 → 朗读助手消息）
*   → 取 message_id → ticket + wss 合成 → PCM→WAV（或 Ogg/Opus→MP3）→ 写缓存
*
* 关键不变量：
* - **单飞**：只有一套浏览器会话，所有合成串行排队，避免并发投递互相污染。
* - **缓存优先**：命中缓存绝不碰浏览器（所以浏览器关着也能重播已朗读过的内容）。
* - **凭据不落盘**：token 由 `takeToken()` 从页面读出、当次用完即弃。
* - **失败不撒谎**：任何阶段失败都返回结构化错误码，不做静默降级。
*/
const resolveInput = (request, cfg) => {
	const normalized = normalizeForSpeech(request.text ?? "", cfg.maxChars);
	const voice = request.voice || cfg.voice;
	const format = request.format ?? cfg.format;
	return {
		normalized,
		voice,
		format,
		id: cacheId([
			"voice-v2",
			voice,
			format,
			normalized.text
		])
	};
};
/** DS 官方朗读合成引擎。 */
var TtsEngine = class {
	deps;
	chain = Promise.resolve();
	pending = [];
	activeEntry;
	browser;
	lastBrowserError = "";
	cacheHits = 0;
	cacheMisses = 0;
	pruned = false;
	/**
	* @param deps - 配置存储与日志。
	*/
	constructor(deps) {
		this.deps = deps;
	}
	/** 排队中的任务数。 */
	get queueLength() {
		return this.pending.length;
	}
	/** 是否有任务正在执行。 */
	get isBusy() {
		return this.activeEntry !== void 0;
	}
	/**
	* 串行执行（前一个失败不影响后一个）。
	* @param entry - 队列登记。
	* @param work - 实际工作。
	* @returns 工作结果。
	*/
	enqueue(entry, work) {
		this.pending.push(entry);
		const run = async () => {
			const index = this.pending.indexOf(entry);
			if (index >= 0) this.pending.splice(index, 1);
			this.activeEntry = entry;
			try {
				return await work();
			} finally {
				if (this.activeEntry === entry) this.activeEntry = void 0;
			}
		};
		const result = this.chain.then(run, run);
		this.chain = result.then(() => void 0, () => void 0);
		return result;
	}
	/**
	* 取消排队中/进行中的合成。
	* @param id - 指定 id；缺省取消全部。
	* @returns 被取消的数量。
	*/
	cancel(id) {
		const targets = [];
		if (id === void 0) {
			targets.push(...this.pending);
			if (this.activeEntry !== void 0) targets.push(this.activeEntry);
		} else {
			const matches = (entry) => (entry.id ?? resolveInput(entry.request, this.deps.config.current()).id) === id;
			targets.push(...this.pending.filter(matches));
			if (this.activeEntry && matches(this.activeEntry)) targets.push(this.activeEntry);
		}
		for (const entry of targets) entry.controller.abort();
		return {
			ok: true,
			cancelled: targets.length
		};
	}
	/**
	* 确保浏览器可用（复用缓存句柄；附着式句柄每次重新确认）。
	* @param cfg - 生效配置。
	* @returns 句柄或失败。
	*/
	async ensureBrowserFor(cfg) {
		if (this.browser !== void 0 && this.browser.launched) {
			if (await fetchCdpVersion(this.browser.base, 1500) !== void 0) return this.browser;
			this.browser = void 0;
		}
		const handle = await ensureBrowser(cfg);
		if (!handle.ok) {
			this.browser = void 0;
			this.lastBrowserError = handle.error;
			return {
				ok: false,
				code: handle.code,
				error: handle.error,
				detail: handle.detail
			};
		}
		this.browser = handle;
		this.lastBrowserError = "";
		return handle;
	}
	/**
	* 打开一个可用的 DS 页面并连上它。
	* @param cfg - 生效配置。
	* @param effectiveSessionId - 专用会话 id（空串=需要一个新会话）。
	* @returns CDP 客户端或失败。
	*/
	async openPage(cfg, effectiveSessionId) {
		const handle = await this.ensureBrowserFor(cfg);
		if (!handle.ok) return handle;
		const page = await pickWorkPage(handle.base, effectiveSessionId);
		if (!page.ok) return {
			ok: false,
			code: page.code,
			error: page.error,
			detail: page.detail
		};
		let client;
		try {
			client = await attach(page.target);
		} catch (error) {
			return {
				ok: false,
				code: "NO_BROWSER",
				error: "连接 DS 页面失败",
				detail: error instanceof Error ? error.message : String(error)
			};
		}
		const ready = await waitForDsOrigin(client, 2e4);
		if (!ready.ok) {
			client.close();
			return {
				ok: false,
				code: "PAGE_NOT_READY",
				error: "DS 页面还没加载完成，请稍后重试",
				detail: ready.detail
			};
		}
		return {
			ok: true,
			client
		};
	}
	/**
	* 从页面读 token（仅当次使用，不落盘、不日志）。
	* @param client - 页面连接。
	* @returns token 或"未登录"失败。
	*/
	async takeToken(client) {
		let token = "";
		try {
			token = await readToken(client);
		} catch (error) {
			return {
				ok: false,
				code: "NO_BROWSER",
				error: "读取页面登录态失败",
				detail: error instanceof Error ? error.message : String(error)
			};
		}
		if (token === "") {
			let pageUrl = "";
			try {
				pageUrl = await readPageUrl(client);
			} catch {}
			return {
				ok: false,
				code: "NOT_LOGGED_IN",
				error: "DS 页面里没有登录态",
				detail: `页面=${pageUrl === "" ? "(未知)" : pageUrl}；请在专用浏览器窗口登录 chat.deepseek.com（profile 目录 data/ds-tts/browser；登录后不用重启，再调一次即可）`
			};
		}
		return {
			ok: true,
			token
		};
	}
	/**
	* 走完一次"投递 → 取 message_id → 合成"。
	* @param client - 页面连接。
	* @param token - 用户 token。
	* @param format - 本次请求的 DS 线上格式。
	* @param spec - 模式与投递文本。
	* @param signal - 取消信号。
	* @param deadline - 总截止时间戳。
	* @returns 成功产物或带阶段信息的失败。
	*/
	async runAttempt(client, token, format, spec, signal, deadline) {
		const baseline = /* @__PURE__ */ new Set();
		if (spec.knownSessionId !== "") {
			const before = await readHistory(client, spec.knownSessionId, 2e4);
			if (before.ok) for (const message of before.messages) baseline.add(message.id);
		}
		const delivered = await deliverText(client, spec.deliveryText);
		if (!delivered.ok) return {
			ok: false,
			stage: "deliver",
			code: delivered.code,
			error: delivered.error,
			detail: delivered.detail
		};
		this.deps.log("已投递文本", {
			mode: spec.mode,
			method: delivered.method,
			selector: delivered.selector
		});
		const url = await readPageUrl(client);
		const fromUrl = sessionIdFromUrl(url);
		const sessionId = fromUrl !== "" ? fromUrl : spec.knownSessionId;
		if (sessionId === "") return {
			ok: false,
			stage: "session",
			code: "DELIVER_FAILED",
			error: "投递完成后仍拿不到 DS 会话 id",
			detail: `页面 URL=${url === "" ? "(空)" : url}`
		};
		const found = await waitForNewMessage(client, sessionId, {
			baselineIds: baseline,
			role: spec.waitRole,
			matchText: spec.matchText,
			timeoutMs: Math.min(Math.max(5e3, deadline - Date.now()), 9e4),
			signal
		});
		if (!found.ok) return {
			ok: false,
			stage: "message",
			code: found.code,
			error: found.error,
			detail: found.detail
		};
		if (found.degraded) this.deps.log("未等到完成态就取音频（消息可能仍在生成）", {
			messageId: found.message.id,
			status: found.message.status
		});
		const audio = await synthFromMessage({
			token,
			chatSessionId: sessionId,
			messageId: found.message.id,
			format,
			signal,
			timeoutMs: Math.max(5e3, deadline - Date.now())
		});
		if (!audio.ok) {
			const failure = {
				ok: false,
				stage: "synth",
				code: audio.code,
				error: audio.error,
				detail: audio.detail
			};
			if (audio.bizCode !== void 0) failure.bizCode = audio.bizCode;
			return failure;
		}
		return {
			ok: true,
			sessionId,
			messageId: found.message.id,
			messageContent: found.message.content,
			audio: audio.data
		};
	}
	/**
	* 把服务端音频变成可播放文件字节。
	* @param audio - 服务端产物。
	* @returns 文件字节、扩展名、时长（秒）与说明。
	*/
	async materialize(audio) {
		if ((audio.serverFormat === "" ? "pcm" : audio.serverFormat) !== "opus") return {
			bytes: pcmToWav(audio.bytes),
			ext: "wav",
			seconds: pcmDurationSeconds(audio.bytes.length),
			note: ""
		};
		if (isOggContainer(audio.bytes)) {
			const ffmpeg = await findFfmpeg("");
			if (ffmpeg !== void 0) {
				const tmpDir = join(cacheDirPath(), ".tmp");
				const stamp = Date.now().toString();
				const oggPath = join(tmpDir, `ds-tts-${stamp}.ogg`);
				const mp3Path = join(tmpDir, `ds-tts-${stamp}.mp3`);
				try {
					await mkdir(tmpDir, { recursive: true });
					await writeFile(oggPath, audio.bytes);
					const converted = await encodeOggToMp3(ffmpeg, oggPath, mp3Path);
					if (converted.ok) {
						const mp3 = await readFile(mp3Path);
						return {
							bytes: new Uint8Array(mp3),
							ext: "mp3",
							seconds: 0,
							note: ""
						};
					}
					this.deps.log("Opus→MP3 转码失败，原样落 .opus", converted.detail);
				} catch (error) {
					this.deps.log("Opus→MP3 转码异常，原样落 .opus", error instanceof Error ? error.message : String(error));
				} finally {
					await unlink(oggPath).catch(() => void 0);
					await unlink(mp3Path).catch(() => void 0);
				}
			}
		}
		return {
			bytes: audio.bytes,
			ext: "opus",
			seconds: 0,
			note: "服务端返回的是裸 Opus 包，已原样保存为 .opus"
		};
	}
	/**
	* 文本进、音频出。
	* @param request - 合成请求。
	* @param external - 外部取消信号（工具传 `exec.signal`，实现协作式取消）。
	* @returns 成功带 URL 与元数据；失败带结构化错误码。
	*/
	async synthesize(request, external) {
		const started = Date.now();
		const entry = {
			request,
			controller: new AbortController()
		};
		const onExternalAbort = () => entry.controller.abort();
		if (external?.aborted) onExternalAbort();
		else external?.addEventListener("abort", onExternalAbort, { once: true });
		try {
			return await this.enqueue(entry, () => this.synthesizeQueued(entry, started));
		} finally {
			external?.removeEventListener("abort", onExternalAbort);
		}
	}
	async synthesizeQueued(entry, started) {
		const { request, controller: { signal } } = entry;
		if (signal.aborted) return {
			ok: false,
			code: "CANCELLED",
			error: "已取消"
		};
		const cfg = await this.deps.config.view();
		const { normalized, voice, format, id } = resolveInput(request, cfg);
		entry.id = id;
		if (normalized.text.trim() === "") return {
			ok: false,
			code: "NO_CONTENT",
			error: "这段内容没有可朗读的正文（可能整段都是代码块、表格或链接）",
			detail: `原文字符数 ${normalized.originalChars.toString()}，其中代码块 ${normalized.stats.codeBlocks.toString()} 段`
		};
		if (normalized.originalChars > cfg.maxChars * 8) return {
			ok: false,
			code: "TOO_LONG",
			error: `文本太长（${normalized.originalChars.toString()} 字，上限约 ${cfg.maxChars.toString()} 字）`,
			detail: "请分段朗读，或在设置里调大 maxChars"
		};
		const text = normalized.text;
		const regenerate = request.regenerate === true;
		const dir = cacheDirPath();
		this.maybePrune(cfg, dir);
		if (shouldReadCache(cfg.cacheEnabled, regenerate)) {
			const hit = await readCache(dir, id);
			if (signal.aborted) return {
				ok: false,
				code: "CANCELLED",
				error: "已取消"
			};
			if (hit !== void 0) {
				this.cacheHits += 1;
				const mode = "echo";
				const version = audioVersion(hit.meta?.audioId, hit.meta?.at ?? Date.now());
				return {
					ok: true,
					id,
					url: audioUrlWithVersion(id, hit.ext, version),
					version,
					regenerated: false,
					ext: hit.ext,
					bytes: hit.bytes,
					ms: Date.now() - started,
					cached: true,
					voice: hit.meta?.voice ?? voice,
					mode,
					seconds: hit.meta?.seconds ?? 0,
					text,
					truncated: hit.meta?.truncated ?? normalized.truncated
				};
			}
		}
		this.cacheMisses += 1;
		if (signal.aborted) return {
			ok: false,
			code: "CANCELLED",
			error: "已取消"
		};
		const deadline = started + cfg.timeoutMs;
		if (Date.now() >= deadline) return {
			ok: false,
			code: "SYNTH_FAILED",
			error: "朗读排队超时，请稍后再试"
		};
		const live = await this.deps.config.runtime();
		const effectiveSessionId = live.chatSessionId !== "" ? live.chatSessionId : cfg.chatSessionId;
		const opened = await this.openPage(cfg, effectiveSessionId);
		if (!opened.ok) return this.toError(opened);
		const client = opened.client;
		try {
			const tokenResult = await this.takeToken(client);
			if (!tokenResult.ok) return this.toError(tokenResult);
			const token = tokenResult.token;
			const selected = await setVoice(token, voice, {
				signal,
				timeoutMs: Math.min(2e4, Math.max(1, deadline - Date.now()))
			});
			if (!selected.ok) return this.toError(selected);
			await this.deps.config.setRuntime({ voicesCache: null });
			const attempt = async (mode) => await this.runAttempt(client, token, format, {
				mode,
				deliveryText: mode === "user" ? text : cfg.echoPrompt.replace("{text}", text),
				waitRole: mode === "user" ? "user" : "assistant",
				matchText: mode === "user" ? text : "",
				knownSessionId: effectiveSessionId
			}, signal, deadline);
			const mode = "echo";
			const outcome = await attempt(mode);
			if (!outcome.ok) return this.toError(outcome);
			if (outcome.sessionId !== live.chatSessionId) await this.deps.config.setRuntime({ chatSessionId: outcome.sessionId });
			if (outcome.audio.voiceId !== "" && outcome.audio.voiceId !== voice) return {
				ok: false,
				code: "SYNTH_FAILED",
				error: "DS 返回的音色与请求不一致，请重试",
				detail: `请求音色 ${voice}，实际音色 ${outcome.audio.voiceId}`
			};
			if (outcome.messageContent.trim() === "") this.deps.log("历史未返回正文，跳过内容校验", {
				mode,
				messageId: outcome.messageId
			});
			else if (cfg.echoVerify && !this.looksLikeExpected(text, outcome.messageContent)) return {
				ok: false,
				code: "SYNTH_FAILED",
				error: "模型没有原样复述（长文本更容易走样）。请在设置里调小 maxChars 后分段朗读，或关闭内容校验",
				detail: `原文 ${text.length.toString()} 字 / 取到 ${outcome.messageContent.length.toString()} 字：${outcome.messageContent.slice(0, 120)}`
			};
			const materialized = await this.materialize(outcome.audio);
			if (cfg.cacheEnabled) {
				const meta = {
					voice: outcome.audio.voiceId !== "" ? outcome.audio.voiceId : voice,
					mode,
					format,
					seconds: materialized.seconds,
					audioId: outcome.audio.audioId,
					traceId: outcome.audio.traceId,
					serverFormat: outcome.audio.serverFormat,
					text,
					truncated: normalized.truncated
				};
				try {
					await writeCache(dir, id, materialized.ext, materialized.bytes, meta);
				} catch (error) {
					this.deps.log("写缓存失败", error instanceof Error ? error.message : String(error));
				}
			}
			const seconds = materialized.ext === "wav" ? wavDurationSeconds(materialized.bytes) : materialized.seconds;
			const version = audioVersion(outcome.audio.audioId, Date.now());
			this.deps.log("合成完成", {
				id,
				ext: materialized.ext,
				bytes: materialized.bytes.length,
				mode,
				version,
				regenerate,
				note: materialized.note
			});
			return {
				ok: true,
				id,
				url: audioUrlWithVersion(id, materialized.ext, version),
				version,
				regenerated: regenerate,
				ext: materialized.ext,
				bytes: materialized.bytes.length,
				ms: Date.now() - started,
				cached: false,
				voice: outcome.audio.voiceId !== "" ? outcome.audio.voiceId : voice,
				mode,
				seconds,
				text,
				truncated: normalized.truncated
			};
		} finally {
			client.close();
		}
	}
	/** 内部失败 → 对外错误分支。 */
	toError(failure) {
		return {
			ok: false,
			code: failure.code,
			error: failure.error,
			...failure.detail === "" ? {} : { detail: failure.detail }
		};
	}
	/** 取到的正文是否足够像预期文本（首尾双向包含，容忍 DS 侧的轻微规整）。 */
	looksLikeExpected(expected, got) {
		const a = expected.replace(/\s+/g, "");
		const b = got.replace(/\s+/g, "");
		if (a === "" || b === "") return false;
		const head = a.slice(0, Math.min(60, a.length));
		const tail = a.slice(Math.max(0, a.length - 40));
		return b.includes(head) && b.includes(tail);
	}
	/** 首次调用时按保留期清理一次缓存。 */
	async maybePrune(cfg, dir) {
		if (this.pruned) return;
		this.pruned = true;
		try {
			const removed = await pruneCache(dir, cfg.cacheKeepDays);
			if (removed > 0) this.deps.log("已清理过期缓存", removed);
		} catch {}
	}
	/**
	* 取 DS 官方音色列表（默认 1 小时内存缓存）。
	* @param force - 跳过缓存强制刷新。
	* @returns 音色列表或结构化失败。
	*/
	async voices(force = false) {
		const cfg = await this.deps.config.view();
		const runtime = await this.deps.config.runtime();
		const cached = runtime.voicesCache;
		if (!force && cached !== null && Date.now() - cached.at < 36e5 && Array.isArray(cached.voices) && cached.voices.length > 0) return {
			ok: true,
			voices: cached.voices,
			currentVoiceId: cached.currentVoiceId === "" ? null : cached.currentVoiceId,
			cached: true
		};
		const opened = await this.openPage(cfg, runtime.chatSessionId !== "" ? runtime.chatSessionId : cfg.chatSessionId);
		if (!opened.ok) return this.toError(opened);
		try {
			const token = await this.takeToken(opened.client);
			if (!token.ok) return this.toError(token);
			const res = await fetchVoices(token.token, { timeoutMs: 2e4 });
			if (!res.ok) return {
				ok: false,
				code: res.code,
				error: res.error,
				detail: res.detail
			};
			await this.deps.config.setRuntime({ voicesCache: {
				at: Date.now(),
				currentVoiceId: res.data.currentVoiceId ?? "",
				voices: res.data.voices
			} });
			return {
				ok: true,
				voices: res.data.voices,
				currentVoiceId: res.data.currentVoiceId,
				cached: false
			};
		} finally {
			opened.client.close();
		}
	}
	/**
	* 切换 DS 账号级朗读音色。
	* @param voiceId - 目标 voice_id。
	* @returns 成功或结构化失败。
	*/
	async setVoice(voiceId) {
		const cfg = await this.deps.config.view();
		const runtime = await this.deps.config.runtime();
		const opened = await this.openPage(cfg, runtime.chatSessionId !== "" ? runtime.chatSessionId : cfg.chatSessionId);
		if (!opened.ok) return this.toError(opened);
		try {
			const token = await this.takeToken(opened.client);
			if (!token.ok) return this.toError(token);
			const res = await setVoice(token.token, voiceId, { timeoutMs: 2e4 });
			if (!res.ok) return {
				ok: false,
				code: res.code,
				error: res.error,
				detail: res.detail
			};
			await this.deps.config.setRuntime({ voicesCache: null });
			return {
				ok: true,
				voiceId,
				note: "已改写你在 DS 账号里的「朗读音色」设置（官方接口是账号级的）"
			};
		} finally {
			opened.client.close();
		}
	}
	/**
	* 诊断快照。**不会**触发浏览器自启，也不会打开/导航任何标签页。
	* @returns 状态结果。
	*/
	async status() {
		const cfg = await this.deps.config.view();
		const runtime = await this.deps.config.runtime();
		const cdpUrl = cfg.cdpUrl !== "" ? cfg.cdpUrl : `http://127.0.0.1:${cfg.cdpPort.toString()}`;
		let connected = false;
		let browserVersion = "";
		if (this.browser !== void 0) {
			const live = await fetchCdpVersion(this.browser.base, 1200);
			if (live !== void 0) {
				connected = true;
				browserVersion = live.browser;
			} else this.browser = void 0;
		}
		if (!connected) {
			const version = await fetchCdpVersion(cdpUrl, 1200);
			if (version !== void 0) {
				connected = true;
				browserVersion = version.browser;
			}
		}
		let loggedIn = false;
		let pageUrl = "";
		let pageFound = false;
		if (connected) try {
			const pages = await listDsPages(cdpUrl);
			pageFound = pages.length > 0;
			const target = pages[pages.length - 1];
			if (target !== void 0) {
				const client = await attach(target);
				try {
					const ready = await waitForDsOrigin(client, 3e3);
					pageUrl = ready.ok ? ready.href : await readPageUrl(client);
					if (ready.ok) loggedIn = await readToken(client) !== "";
				} finally {
					client.close();
				}
			}
		} catch {}
		const stats = await cacheStats(cacheDirPath());
		return {
			ok: true,
			browser: {
				connected,
				cdpUrl: connected ? cdpUrl : "",
				browserVersion,
				pageUrl,
				launched: this.browser?.launched ?? false,
				lastError: this.lastBrowserError
			},
			ds: {
				pageFound,
				loggedIn,
				allowed: runtime.lastProbe === null ? null : runtime.lastProbe.code === 0,
				lastProbe: runtime.lastProbe,
				userModeSupported: runtime.userModeSupported,
				chatSessionId: runtime.chatSessionId !== "" ? runtime.chatSessionId : cfg.chatSessionId
			},
			queue: {
				pending: this.pending.length,
				active: this.activeEntry !== void 0
			},
			cache: {
				files: stats.files,
				bytes: stats.bytes,
				hits: this.cacheHits,
				misses: this.cacheMisses
			},
			config: cfg
		};
	}
	/**
	* 显式探针：读 token + 列音色，把服务端放行结论写进运行时状态（供状态页展示）。
	* @returns 探测到的结果；失败时 code 为 -1。
	*/
	async probeAccess() {
		const cfg = await this.deps.config.view();
		const runtime = await this.deps.config.runtime();
		const opened = await this.openPage(cfg, runtime.chatSessionId !== "" ? runtime.chatSessionId : cfg.chatSessionId);
		const record = async (result) => {
			await this.deps.config.setRuntime({ lastProbe: {
				...result,
				at: Date.now()
			} });
			return result;
		};
		if (!opened.ok) return await record({
			code: -1,
			msg: opened.error
		});
		try {
			const token = await this.takeToken(opened.client);
			if (!token.ok) return await record({
				code: -1,
				msg: token.error
			});
			const res = await fetchVoices(token.token, { timeoutMs: 15e3 });
			if (res.ok) {
				await this.deps.config.setRuntime({ voicesCache: {
					at: Date.now(),
					currentVoiceId: res.data.currentVoiceId ?? "",
					voices: res.data.voices
				} });
				return await record({
					code: 0,
					msg: `可用，检测到 ${res.data.voices.length.toString()} 个音色`
				});
			}
			return await record({
				code: -1,
				msg: `${res.error}${res.detail === "" ? "" : `（${res.detail}）`}`
			});
		} finally {
			opened.client.close();
		}
	}
};

export { TtsEngine };