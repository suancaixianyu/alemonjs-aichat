// src/api/ds-tts/ds/text.ts
/** emoji / 符号区段（JS 层面用显式码点区间，避免依赖 Unicode 属性转义的可移植性）。 */
const SYMBOL_RANGES = /[\u2190-\u21FF\u2300-\u23FF\u2460-\u24FF\u25A0-\u27BF\u2B00-\u2BFF\u3030\u303D\u3297\u3299]|\uFE0F|\u200D|\u20E3/g;
/** 星面 emoji 与补充符号（代理对区间）。 */
const ASTRAL_EMOJI = /[\u{1F000}-\u{1FAFF}\u{1F1E6}-\u{1F1FF}]/gu;
/** 零宽 / 方向控制 / BOM。 */
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
/**
* 在句末边界截断（找不到就硬截），避免把半句话读出来。
* @param text - 已归一化文本。
* @param maxChars - 上限。
* @returns 截断后的文本与是否发生截断。
*/
function truncateAtSentence(text, maxChars) {
	if (text.length <= maxChars) return {
		text,
		truncated: false
	};
	const window = text.slice(0, maxChars);
	const enders = [
		"。",
		"！",
		"？",
		"!",
		"?",
		"；",
		";",
		"\n",
		".",
		"，",
		","
	];
	let cut = -1;
	for (const ender of enders) {
		const at = window.lastIndexOf(ender);
		if (at > cut) cut = at;
	}
	return {
		text: (cut >= Math.floor(maxChars / 2) ? window.slice(0, cut + 1) : window).trimEnd(),
		truncated: true
	};
}
/**
* 把 Markdown 正文压成适合朗读的纯文本。
* @param input - 原始 Markdown 文本。
* @param maxChars - 归一化后的长度上限（在句末截断）。
* @returns 归一化结果。
*/
function normalizeForSpeech(input, maxChars) {
	const stats = {
		codeBlocks: 0,
		links: 0,
		images: 0,
		tableRows: 0,
		bareUrls: 0
	};
	const originalChars = input.length;
	let text = input.replace(/\r\n?/g, "\n").replace(INVISIBLE, "");
	text = text.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[ \t]*$/gm, () => {
		stats.codeBlocks += 1;
		return "";
	});
	text = text.replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*$/m, () => {
		stats.codeBlocks += 1;
		return "";
	});
	text = text.replace(/(```|~~~)/g, "");
	text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, () => {
		stats.images += 1;
		return "";
	});
	text = text.replace(/\[([^\]]*)\]\([^)]*\)/g, (_m, label) => {
		stats.links += 1;
		return label;
	});
	text = text.replace(/<(https?:\/\/[^>\s]+)>/g, () => {
		stats.bareUrls += 1;
		return "";
	});
	text = text.replace(/\bhttps?:\/\/[^\s<>()"']+/g, () => {
		stats.bareUrls += 1;
		return "";
	});
	text = text.replace(/<\/?[A-Za-z][^>\n]{0,300}>/g, "");
	text = text.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "");
	text = text.replace(/^[ \t]*>[ \t]?/gm, "");
	text = text.replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, "");
	text = text.split("\n").map((line) => {
		const trimmed = line.trim();
		if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return line;
		stats.tableRows += 1;
		return trimmed.slice(1, -1).split("|").map((cell) => cell.trim()).filter((cell) => cell !== "" && !/^:?-{2,}:?$/.test(cell)).join("，");
	}).join("\n");
	text = text.replace(/^[ \t]*([-*+]|\d{1,3}[.)])[ \t]+/gm, "");
	text = text.replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/__([^_\n]+)__/g, "$1").replace(/\*([^*\n]+)\*/g, "$1").replace(/~~([^~\n]+)~~/g, "$1").replace(/`([^`\n]+)`/g, "$1").replace(/(^|[\s(（])_([^_\n]+)_(?=[\s)）]|$)/g, "$1$2");
	text = text.replace(ASTRAL_EMOJI, "").replace(SYMBOL_RANGES, "");
	text = text.split("\n").map((line) => line.replace(/[ \t]+/g, " ").trim()).filter((line) => line !== "").join("\n").trim();
	const { text: finalText, truncated } = truncateAtSentence(text, maxChars);
	return {
		text: finalText,
		truncated,
		originalChars,
		stats
	};
}
/**
* 生成用于比对/匹配的宽松指纹：去空白、去标点、统一大小写。
* @param text - 任意文本。
* @returns 指纹串。
*/
function looseFingerprint(text) {
	return text.replace(/\s+/g, "").replace(/[\p{P}\p{S}]/gu, "").toLowerCase();
}

export { looseFingerprint, normalizeForSpeech };