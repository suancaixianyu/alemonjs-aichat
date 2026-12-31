import { collectFileMedia, formatFileBlock, resolveFileContent } from "./fileMessage.js";
import { inlineHttpFileAsDataUrl } from "./opencode-attachment.js";
import { uploadImageToR2 } from "../s3.js";
import mime from "mime-types";
import path from "node:path";

// src/api/tool-message-content.ts
const mediaItems = (event) => [...(Array.isArray(event.MessageMedia) ? event.MessageMedia : []).filter((item) => [
	"image",
	"sticker",
	"animation"
].includes(String(item?.Type).toLowerCase())), ...collectFileMedia(event)].filter((item) => item && typeof item === "object");
const hasToolMessageAttachments = (event) => Array.isArray(event.img) && event.img.length > 0 || mediaItems(event).some((item) => [
	"image",
	"sticker",
	"animation",
	"file",
	"audio",
	"video"
].includes(String(item.Type || "").toLowerCase())) || Array.isArray(event.reply?.message) && event.reply.message.some((item) => [
	"image",
	"file",
	"record",
	"video"
].includes(String(item?.type)));
const resolveMime = (url, fileName, fallback) => {
	if (fallback?.trim()) return fallback;
	const byName = fileName ? mime.lookup(fileName) : false;
	if (byName) return String(byName);
	try {
		const byUrl = mime.lookup(path.basename(new URL(url).pathname));
		if (byUrl) return String(byUrl);
	} catch {}
	return "application/octet-stream";
};
const imageName = (url, index, preferred) => {
	if (preferred?.trim()) return preferred;
	try {
		return path.basename(new URL(url).pathname) || `image-${index + 1}.webp`;
	} catch {
		return `image-${index + 1}.webp`;
	}
};
const buildToolMessageContent = async (event) => {
	let text = String(event.value?.raw_message || event.raw_message || event.msg || "").replace(/\[CQ:image,[^\]]+\]/g, "").replace(/\[CQ:file,[^\]]+\]/g, "").trim();
	const allMedia = mediaItems(event);
	const imageCandidates = [];
	for (const url of Array.isArray(event.img) ? event.img : []) if (url) imageCandidates.push({ url: String(url) });
	for (const item of allMedia) if ([
		"image",
		"sticker",
		"animation"
	].includes(String(item.Type || "").toLowerCase()) && item.Url) imageCandidates.push({
		url: item.Url,
		name: item.FileName,
		mime: item.MimeType
	});
	for (const item of Array.isArray(event.reply?.message) ? event.reply.message : []) if (item?.type === "image" && item.data?.url) imageCandidates.push({
		url: String(item.data.url),
		name: item.data.name
	});
	const uniqueImages = [...new Map(imageCandidates.map((item) => [item.url, item])).values()];
	const files = [];
	for (const [index, image] of uniqueImages.entries()) try {
		const publicUrl = await uploadImageToR2(image.url);
		const filename = imageName(publicUrl, index, image.name);
		const mimeType = resolveMime(publicUrl, filename, image.mime || "image/webp");
		const inlined = await inlineHttpFileAsDataUrl(publicUrl, mimeType);
		files.push({
			type: "file",
			mime: inlined.mime,
			filename,
			url: inlined.url
		});
	} catch (error) {
		console.error("[tool-message] 图片附件准备失败:", error);
	}
	const ordinaryFiles = allMedia.filter((item) => [
		"file",
		"audio",
		"video",
		"record"
	].includes(String(item.Type || "").toLowerCase()));
	const resolvedFiles = (await Promise.all(ordinaryFiles.map((item) => resolveFileContent(item, event)))).filter((item) => item !== null);
	const fallbackBlocks = [];
	for (const file of resolvedFiles) {
		if (file.url) files.push({
			type: "file",
			mime: resolveMime(file.url, file.fileName),
			filename: file.fileName,
			url: file.url
		});
		if (!file.url || file.kind === "text" || file.error) fallbackBlocks.push(formatFileBlock(file));
	}
	if (fallbackBlocks.length) text = [text, ...fallbackBlocks].filter(Boolean).join("\n\n");
	if (!text && files.length) text = "请处理随消息发送的附件。";
	return {
		text,
		files
	};
};

export { buildToolMessageContent, hasToolMessageAttachments };