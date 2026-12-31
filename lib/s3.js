import { getAiChatConfigValue } from "./config/app.js";
import { getOpenAIProxyFetch } from "./api/openaiProxy.js";
import { buildRemoteImageFetchHeaders, formatImageDownloadError, isLikelyLocalImagePath, normalizeRemoteImageUrl, qqMultimediaHttpFallbackUrl } from "./api/image-source.js";
import redisClient from "./config.js";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import fs from "fs/promises";
import path from "path";
import mime from "mime-types";
import sharp from "sharp";

// src/s3.ts
const value = getAiChatConfigValue();
const R2_CONFIG = {
	accessKeyId: process.env.CF_IMAGE_S3_ACCESS_KEY || "",
	secretAccessKey: process.env.CF_IMAGE_S3_SECRET_KEY || "",
	bucket: process.env.CF_IMAGE_S3_BUCKET_NAME || "schub",
	publicDomain: process.env.CF_IMAGE_S3_ACCESS_PATH || "https://r2.ccxk.top",
	endpoint: process.env.CF_IMAGE_S3_ENDPOINT || "https://f311d9f5723b811e4d86e1d395701cbf.r2.cloudflarestorage.com"
};
const sanitizeR2FileName = (name) => name.trim().replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^\.+|\.+$/g, "");
/** 生成唯一 object key 片段：时间戳 + 随机串，避免同名覆盖（如 download.webp） */
const randomObjectId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
/**
* 构建 R2 对象 key。
* - 传入 key 时：使用自定义名（仍做安全化）
* - 未传 key 时：始终用时间戳+随机，避免源文件名相同（如 CDN 的 /download）互相覆盖
*/
const buildR2ObjectKey = (key, _fallbackBaseName, extension) => {
	const normalizedExtension = extension.startsWith(".") ? extension : `.${extension}`;
	if (key?.trim()) {
		const parsed = path.parse(key.trim());
		return `${sanitizeR2FileName(parsed.name || key.trim() || "file") || "file"}${normalizedExtension}`;
	}
	return `${randomObjectId()}${normalizedExtension}`;
};
/**
* 判断是否为动画图片并获取信息
* @param buffer 图片buffer
* @returns 动画状态和帧数
*/
const getImageAnimationInfo = async (buffer) => {
	try {
		const metadata = await sharp(buffer, { animated: true }).metadata();
		return {
			isAnimated: metadata.pages && metadata.pages > 1 || false,
			frameCount: metadata.pages
		};
	} catch {
		return { isAnimated: false };
	}
};
/**
* 预处理图片：转换格式、压缩、处理动图
* @param buffer 原始图片buffer
* @param options 处理选项
* @returns 处理后的buffer和新的contentType
*/
const preprocessImage = async (buffer, options = {}) => {
	const { maxWidth = 1920, maxHeight = 1080, quality = 80, format = "webp", animatedBehavior = "first-frame" } = options;
	const { isAnimated, frameCount } = await getImageAnimationInfo(buffer);
	let preserveAnimation = false;
	if (isAnimated) {
		console.log(`检测到动图，共 ${frameCount} 帧，处理方式: ${animatedBehavior}`);
		if (animatedBehavior === "error") throw new Error(`不支持上传动画图片 (共 ${frameCount} 帧)`);
		if (animatedBehavior === "keep") {
			console.log("保持动图格式");
			preserveAnimation = true;
		}
		if (animatedBehavior === "first-frame") {
			console.log("提取第一帧作为静态图片");
			buffer = await sharp(buffer, {
				animated: true,
				pages: 1
			}).resize(maxWidth, maxHeight, {
				fit: "inside",
				withoutEnlargement: true
			}).toBuffer();
		}
	}
	try {
		const sharpInstance = sharp(buffer, preserveAnimation ? { animated: true } : {}).resize(maxWidth, maxHeight, {
			fit: "inside",
			withoutEnlargement: true
		});
		let processedBuffer;
		let finalContentType;
		switch (format) {
			case "webp":
				processedBuffer = await sharpInstance.webp({ quality }).toBuffer();
				finalContentType = "image/webp";
				break;
			case "png":
				processedBuffer = await sharpInstance.png({
					compressionLevel: 9,
					quality
				}).toBuffer();
				finalContentType = "image/png";
				break;
			default:
				processedBuffer = await sharpInstance.jpeg({
					quality,
					mozjpeg: true
				}).toBuffer();
				finalContentType = "image/jpeg";
		}
		return {
			buffer: processedBuffer,
			contentType: finalContentType,
			format,
			wasAnimated: isAnimated
		};
	} catch (error) {
		console.error("图片处理失败:", error);
		throw new Error("图片格式不支持或处理失败");
	}
};
/**
* 从各种源获取图片buffer
*/
const getImageBuffer = async (source) => {
	let buffer;
	let contentType;
	let fileName;
	const looksLikeLocalPath = isLikelyLocalImagePath(source);
	if (source.startsWith("http://") || source.startsWith("https://")) {
		let url = normalizeRemoteImageUrl(source);
		const isXAIImage = url.startsWith("https://imgen.x.ai");
		if (isXAIImage && value.xaiImgProxy) url = url.replace("https://imgen.x.ai", value.xaiImgProxy);
		const grokConfig = isXAIImage ? await redisClient.getProviderAIConfig("grok") : null;
		const requestFetch = isXAIImage && !value.xaiImgProxy ? getOpenAIProxyFetch(value.httpProxy, await redisClient.isToolProxyEnabled(grokConfig)) || fetch : fetch;
		const fetchImage = (target) => requestFetch(target, { headers: buildRemoteImageFetchHeaders(target) });
		let response = await fetchImage(url);
		if (!response.ok) {
			if (url.startsWith("https://img.suancaixianyu.cn")) {
				url = url.replace("https://img.suancaixianyu.cn", "https://r2.scbbs.top");
				response = await fetchImage(url);
			}
		}
		if (!response.ok) {
			const httpFallback = qqMultimediaHttpFallbackUrl(url);
			if (httpFallback && httpFallback !== url) {
				const fallbackResponse = await fetchImage(httpFallback);
				if (fallbackResponse.ok) {
					response = fallbackResponse;
					url = httpFallback;
				}
			}
		}
		if (!response.ok) throw new Error(formatImageDownloadError(response, url));
		buffer = Buffer.from(await response.arrayBuffer());
		contentType = response.headers.get("content-type") || mime.lookup(source) || "image/jpeg";
		fileName = path.basename(new URL(url).pathname) || `image-${Date.now()}.jpg`;
	} else if (source.startsWith("data:")) {
		const matches = source.match(/^data:([A-Za-z-+/]+);base64,(.+)$/);
		if (!matches) throw new Error("无效的 data URI 格式");
		contentType = matches[1];
		buffer = Buffer.from(matches[2], "base64");
		fileName = `image-${Date.now()}.${mime.extension(contentType) || "jpg"}`;
	} else if (looksLikeLocalPath) {
		buffer = await fs.readFile(source);
		contentType = mime.lookup(source) || "image/jpeg";
		fileName = path.basename(source);
	} else {
		buffer = Buffer.from(source, "base64");
		contentType = "image/jpeg";
		fileName = `image-${Date.now()}.jpg`;
	}
	return {
		buffer,
		contentType,
		fileName
	};
};
/**
* 上传图片到 Cloudflare R2，自动转换为静态WebP/PNG，智能处理动图
* @param {string} source - 支持三种格式：
*   1. 本地路径: "/path/to/image.jpg"
*   2. base64 数据: "data:image/jpeg;base64,xxxx..." 或纯 base64 字符串
*   3. 远程 URL: "https://example.com/image.png"
* @param {string} [key] - 可选，自定义文件名（不含路径），默认用时间戳+随机
* @param {ImageProcessOptions} [processOptions] - 图片处理选项
* @returns {Promise<string>} 公共 URL
*/
const uploadImageToR2 = async (source, key, processOptions = {}) => {
	const { buffer: originalBuffer, contentType: originalContentType, fileName: originalFileName } = await getImageBuffer(source);
	const { buffer: processedBuffer, contentType, format, wasAnimated } = await preprocessImage(originalBuffer, processOptions);
	const s3Client = new S3Client({
		region: process.env.CF_IMAGE_S3_REGION || "auto",
		endpoint: R2_CONFIG.endpoint,
		credentials: {
			accessKeyId: R2_CONFIG.accessKeyId,
			secretAccessKey: R2_CONFIG.secretAccessKey
		},
		maxAttempts: 3
	});
	const extension = format;
	const baseFileName = originalFileName.replace(/\.[^/.]+$/, "");
	const objectKey = buildR2ObjectKey(key, baseFileName, extension);
	const command = new PutObjectCommand({
		Bucket: R2_CONFIG.bucket,
		Key: objectKey,
		Body: processedBuffer,
		ContentType: contentType
	});
	await s3Client.send(command);
	const publicUrl = `${R2_CONFIG.publicDomain}/${objectKey}`;
	console.log(`上传成功: ${publicUrl} [原始: ${originalContentType}, 转换后: ${contentType}${wasAnimated ? " (原为动图，已取第一帧)" : ""}]`);
	return publicUrl;
};
/**
* 上传音频或视频文件到 Cloudflare R2，支持本地路径和远程URL
* @param {string} filePath - 本地文件路径
* @param {string} [key] - 可选，自定义文件名（不含路径），默认用时间戳+随机
*/
const uploadMediaToR2 = async (filePath, key) => {
	let buffer;
	let contentType;
	let originalFileName;
	if (filePath.startsWith("http://") || filePath.startsWith("https://")) {
		let url = normalizeRemoteImageUrl(filePath);
		let response = await fetch(url, { headers: buildRemoteImageFetchHeaders(url) });
		if (!response.ok) {
			const httpFallback = qqMultimediaHttpFallbackUrl(url);
			if (httpFallback && httpFallback !== url) {
				const fallbackResponse = await fetch(httpFallback, { headers: buildRemoteImageFetchHeaders(httpFallback) });
				if (fallbackResponse.ok) {
					response = fallbackResponse;
					url = httpFallback;
				}
			}
		}
		if (!response.ok) throw new Error(formatImageDownloadError(response, url).replace("下载图片失败", "下载文件失败"));
		buffer = Buffer.from(await response.arrayBuffer());
		contentType = response.headers.get("content-type") || mime.lookup(filePath) || "application/octet-stream";
		originalFileName = path.basename(new URL(url).pathname) || `media-${Date.now()}`;
	} else {
		buffer = await fs.readFile(filePath);
		contentType = mime.lookup(filePath) || "application/octet-stream";
		originalFileName = path.basename(filePath);
	}
	const s3Client = new S3Client({
		region: process.env.CF_IMAGE_S3_REGION || "auto",
		endpoint: R2_CONFIG.endpoint,
		credentials: {
			accessKeyId: R2_CONFIG.accessKeyId,
			secretAccessKey: R2_CONFIG.secretAccessKey
		},
		maxAttempts: 3
	});
	const extension = path.extname(originalFileName) || ".bin";
	const baseFileName = originalFileName.replace(/\.[^/.]+$/, "");
	const objectKey = buildR2ObjectKey(key, baseFileName, extension);
	const command = new PutObjectCommand({
		Bucket: R2_CONFIG.bucket,
		Key: objectKey,
		Body: buffer,
		ContentType: contentType
	});
	await s3Client.send(command);
	const publicUrl = `${R2_CONFIG.publicDomain}/${objectKey}`;
	console.log(`上传成功: ${publicUrl} (Content-Type: ${contentType})`);
	return publicUrl;
};
/**
* 工具函数：设置默认图片处理选项
*/
const setImageProcessOptions = {
	/**
	* 转换为WebP格式（默认）
	*/
	toWebP: (options) => ({
		format: "webp",
		...options
	}),
	/**
	* 转换为PNG格式
	*/
	toPNG: (options) => ({
		format: "png",
		...options
	}),
	/**
	* 转换为JPEG格式
	*/
	toJPEG: (options) => ({
		format: "jpeg",
		...options
	}),
	/**
	* 动图处理策略
	*/
	animated: {
		/**
		* 取第一帧（默认）
		*/
		firstFrame: (options) => ({
			animatedBehavior: "first-frame",
			...options
		}),
		/**
		* 报错
		*/
		error: (options) => ({
			animatedBehavior: "error",
			...options
		}),
		/**
		* 保持原样
		*/
		keep: (options) => ({
			animatedBehavior: "keep",
			...options
		})
	}
};

export { getImageBuffer, setImageProcessOptions, uploadImageToR2, uploadMediaToR2 };