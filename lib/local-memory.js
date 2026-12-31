import { consolidate } from "./memory-review.js";
import path from "node:path";
import { createHash } from "node:crypto";

// src/local-memory.ts
const prefixes = [
	"ai:user:",
	"ai:summary:",
	"ai:summary_detail:",
	"ai:memory:chat:"
];
const digest = (text) => createHash("sha256").update(text).digest("hex");
const vectorId = (key, index) => digest(key) + ":" + index;
var LocalMemory = class {
	source;
	store;
	embed;
	review;
	retryAfter = /* @__PURE__ */ new Map();
	pending = /* @__PURE__ */ new Map();
	constructor(source, store, embed, review) {
		this.source = source;
		this.store = store;
		this.embed = embed;
		this.review = review;
	}
	sync(key, guid) {
		const task = (this.pending.get(key) || Promise.resolve()).catch(() => {}).then(() => this.replace(key, guid)).finally(() => {
			if (this.pending.get(key) === task) this.pending.delete(key);
		});
		this.pending.set(key, task);
		return task;
	}
	async replace(key, guid) {
		const raw = await this.source.get(key);
		const head = await this.store.get(vectorId(key, 0));
		const oldCount = Number(head?.payload.count || 0);
		const revision = raw === null ? null : digest(raw);
		const user = key.startsWith("ai:user:");
		const shouldReview = user && this.review && raw;
		if (head && revision === head.payload.revision && (!shouldReview || head.payload.reviewed)) return;
		let view = raw;
		let reviewed = false;
		if (raw && user && this.review) {
			const prior = head?.payload;
			const offset = prior?.rawLength;
			const appended = prior?.reviewed && raw[offset] === "\n" && digest(raw.slice(0, offset)) === prior.revision;
			try {
				if (appended && (prior.view.length > 8e3 || prior.view.split("\n").length > 64)) {
					const added = raw.slice(offset + 1);
					const hits = await this.store.search(await this.embed(added.slice(0, 320)), 32, { key });
					const lines = prior.view.split("\n");
					const selected = /* @__PURE__ */ new Set();
					let budget = 8e3;
					for (const hit of hits) {
						const fragment = String(hit.payload.data).trim();
						if (!fragment) continue;
						const index = lines.findIndex((line) => line.includes(fragment));
						if (index < 0 || selected.has(index) || lines[index].length > budget) continue;
						selected.add(index);
						budget -= lines[index].length;
					}
					const matches = lines.filter((_, i) => selected.has(i));
					const merged = await consolidate([...matches, added].join("\n"), this.review, guid);
					const remaining = new Set(merged.split("\n"));
					view = [...lines.filter((line, i) => {
						const unchanged = remaining.delete(line);
						return !selected.has(i) || unchanged;
					}), ...remaining].join("\n");
				} else view = await consolidate(appended ? prior.view + raw.slice(offset) : raw, this.review, guid);
				reviewed = true;
				this.retryAfter.delete(key);
			} catch {
				if (guid) this.retryAfter.set(key, Date.now() + 3e5);
				console.warn("[Mem0] 记忆整理未完成，保留原文，下次同步重试");
			}
		}
		const prefix = prefixes.find((p) => key.startsWith(p));
		if (!prefix) throw new Error("Unknown memory key");
		const scope = user ? key.slice(prefix.length) : key.slice(prefix.length, key.lastIndexOf(":"));
		const chunks = view === null ? [] : view.match(user ? /[^\n]{1,320}\n?|\n/gu : /[\s\S]{1,320}/gu) || [""];
		const vectors = [];
		const rows = [];
		for (const [index, data] of chunks.entries()) {
			const id = vectorId(key, index);
			if ((await this.store.get(id))?.payload.data === data && index > 0) continue;
			vectors.push(await this.embed(data || " "));
			rows.push({
				key,
				data,
				index,
				scope,
				kind: user ? "user" : "archive",
				...index === 0 ? {
					revision,
					count: chunks.length,
					...reviewed ? {
						reviewed,
						view,
						rawLength: raw?.length
					} : {}
				} : {}
			});
		}
		if (user && await this.source.get(key) !== raw) return;
		if (rows.length) await this.store.insert(vectors, rows.map((row) => vectorId(key, row.index)), rows);
		for (let i = oldCount - 1; i >= chunks.length; i--) await this.store.delete(vectorId(key, i));
	}
	async readUser(userKey, raw, guid) {
		const data = (await this.store.get(vectorId("ai:user:" + userKey, 0)))?.payload;
		if (data?.reviewed && data.revision === digest(raw) && typeof data.view === "string") return data.view;
		const key = "ai:user:" + userKey;
		if (guid && this.review && !this.pending.has(key) && Date.now() >= (this.retryAfter.get(key) || 0)) this.sync(key, guid).catch(() => this.retryAfter.set(key, Date.now() + 3e5));
		return raw;
	}
	async migrate() {
		let checked = 0;
		let failed = 0;
		const check = async (key) => {
			try {
				await this.sync(key);
				checked++;
			} catch {
				failed++;
			}
		};
		const [existing] = await this.store.list({}, Number.MAX_SAFE_INTEGER);
		const counts = new Map(existing.filter((row) => row.payload.index === 0).map((row) => [String(row.payload.key), Number(row.payload.count)]));
		for (const { id, payload } of existing) if (payload.index >= (counts.get(payload.key) || 0)) await this.store.delete(id);
		const stale = new Set(existing.map((item) => String(item.payload.key)));
		for (const prefix of prefixes) {
			let cursor = "0";
			do {
				const page = await this.source.scan(cursor, "MATCH", prefix + "*", "COUNT", 100);
				cursor = page[0];
				for (const key of page[1]) {
					stale.delete(key);
					await check(key);
				}
			} while (cursor !== "0");
		}
		for (const key of stale) await check(key);
		return {
			checked,
			failed
		};
	}
	async search(query, kind, scope) {
		if (!query.trim()) return [];
		const hits = await this.store.search(await this.embed(query.slice(0, 320)), 24, {
			kind,
			...scope ? { scope } : {}
		});
		const valid = /* @__PURE__ */ new Map();
		const results = [];
		for (const hit of hits) {
			if ((hit.score || 0) < .55) continue;
			const key = String(hit.payload.key);
			if (!valid.has(key)) {
				const raw = await this.source.get(key);
				const head = await this.store.get(vectorId(key, 0));
				valid.set(key, raw !== null && digest(raw) === head?.payload.revision && userKeyMatches(key, kind, scope));
			}
			if (valid.get(key)) results.push({
				key,
				data: String(hit.payload.data),
				score: hit.score || 0
			});
		}
		return results;
	}
};
function userKeyMatches(key, kind, scope) {
	return kind === "user" ? !!scope && key === "ai:user:" + scope : !key.startsWith("ai:user:");
}
let active;
async function startMemory(source, root = path.resolve("data/mem0"), review) {
	process.env.MEM0_TELEMETRY = "false";
	const { MemoryVectorStore } = await import("mem0ai/oss");
	const { pipeline } = await import("@huggingface/transformers");
	const model = await pipeline("feature-extraction", "Xenova/bge-small-zh-v1.5", {
		cache_dir: path.join(root, "models"),
		dtype: "q8",
		local_files_only: process.env.AICHAT_MEMORY_OFFLINE === "1",
		session_options: { intraOpNumThreads: 2 }
	});
	const store = new MemoryVectorStore({
		dimension: 512,
		dbPath: path.join(root, "bge-zh.sqlite")
	});
	active = new LocalMemory(source, store, async (text) => Array.from((await model(text, {
		pooling: "cls",
		normalize: true
	})).data), review);
	return active.migrate();
}
async function readUserMemory(userKey, raw, guid) {
	if (!raw || !active) return raw;
	try {
		return await active.readUser(userKey, raw, guid);
	} catch {
		return raw;
	}
}
function syncMemory(key, guid) {
	active?.sync(key, guid).catch(() => console.warn("[Mem0] 同步失败，下次启动重试"));
}
async function searchMemory(query, kind, scope) {
	try {
		return await active?.search(query, kind, scope) || [];
	} catch {
		console.warn("[Mem0] 检索失败，使用 Redis");
		return [];
	}
}

export { LocalMemory, readUserMemory, searchMemory, startMemory, syncMemory };