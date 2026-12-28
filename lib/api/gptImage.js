import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { classifyAIError } from './ai-request.js';

/** 将图片接口返回的无前缀 Base64 保存到统一的图片输出目录。 */
const saveBase64Image = (base64, format = "png", outputDir = "./public/image_out") => {
    fs.mkdirSync(outputDir, { recursive: true });
    const savePath = path.join(outputDir, `${Date.now()}-${randomUUID()}.${format}`);
    fs.writeFileSync(savePath, Buffer.from(base64, "base64"));
    return savePath;
};
const isBase64ImageSource = (source) => {
    const value = source.trim();
    return (/^data:image\//i.test(value) ||
        /^base64:\/\//i.test(value) ||
        (value.length >= 128 && /^[A-Za-z0-9+/]+={0,2}$/.test(value)));
};
/** 将 Base64/data URL 图片保存为本地文件，避免把图片数据继续传给模型。 */
const saveBase64ImageSource = (source, outputDir = "./public/image_out") => {
    const value = source.trim();
    const dataUrl = value.match(/^data:image\/(png|jpe?g|webp|gif);base64,([\s\S]+)$/i);
    const base64 = dataUrl
        ? dataUrl[2]
        : value.startsWith("base64://")
            ? value.slice("base64://".length)
            : value;
    const bytes = Buffer.from(base64, "base64");
    if (!bytes.length)
        return undefined;
    let format;
    if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
        format = "png";
    }
    else if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        format = "jpg";
    }
    else if (bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.toString("ascii", 8, 12) === "WEBP") {
        format = "webp";
    }
    else if (/^GIF8[79]a$/.test(bytes.toString("ascii", 0, 6))) {
        format = "gif";
    }
    else if (dataUrl) {
        format = dataUrl[1].toLowerCase() === "jpeg" ? "jpg" : dataUrl[1].toLowerCase();
    }
    else if (isBase64ImageSource(value)) {
        return undefined;
    }
    else {
        return undefined;
    }
    return saveBase64Image(bytes.toString("base64"), format, outputDir);
};
/** 兼容 Grok 图片接口的 URL 旧格式与 b64_json 新格式。 */
const normalizeGrokImageData = (data, outputDir = "./public/image_out") => {
    if (typeof data === "string") {
        const savedPath = saveBase64ImageSource(data, outputDir);
        if (savedPath)
            return [{ type: "image", url: savedPath }];
        return isBase64ImageSource(data)
            ? "图片 Base64 数据无法保存为本地文件"
            : data;
    }
    if (!Array.isArray(data))
        return data;
    return data.map((item) => {
        if (!item || typeof item !== "object")
            return item;
        const { b64_json, ...rest } = item;
        if (typeof b64_json === "string" && b64_json.trim()) {
            return {
                ...rest,
                type: "image",
                url: saveBase64Image(b64_json, "jpg", outputDir),
            };
        }
        if (typeof rest.url === "string") {
            const savedPath = saveBase64ImageSource(rest.url, outputDir);
            if (savedPath)
                return { ...rest, type: "image", url: savedPath };
            if (isBase64ImageSource(rest.url)) {
                throw new Error("图片 Base64 数据无法保存为本地文件");
            }
        }
        if (typeof b64_json === "string")
            return rest;
        return {
            ...item,
        };
    });
};
/** 构造 Responses API 的内置画图工具请求。 */
const buildGPTImageResponsesRequest = ({ chatModel, imageModel, prompt, sourceImageUrl, size, quality, }) => ({
    model: chatModel,
    input: sourceImageUrl
        ? [
            {
                role: "user",
                content: [
                    { type: "input_text", text: prompt },
                    {
                        type: "input_image",
                        image_url: sourceImageUrl,
                        detail: "high",
                    },
                ],
            },
        ]
        : prompt,
    tools: [
        {
            type: "image_generation",
            model: imageModel,
            action: sourceImageUrl ? "edit" : "generate",
            size,
            quality,
            moderation: "low",
        },
    ],
    tool_choice: { type: "image_generation" },
});
/** 提取 Responses API image_generation_call 返回的 Base64 图片。 */
const extractGPTImageResponseBase64 = (response) => {
    const output = Array.isArray(response?.output) ? response.output : [];
    const imageCall = output.find((item) => item?.type === "image_generation_call" &&
        typeof item.result === "string" &&
        item.result.length > 0);
    return imageCall?.result;
};
const getErrorMessage = (error) => String(error?.error?.message || error?.message || error || "未知错误");
/** 仅在当前协议端点/能力确实不可用时，才尝试另一种画图协议。 */
const shouldFallbackGPTImageMode = (error) => {
    const message = getErrorMessage(error).toLowerCase();
    if (/model.+(does not exist|not found|unknown)/i.test(message))
        return false;
    if (/organization.+verif|verify.+organization/i.test(message))
        return false;
    const status = Number(error?.status || error?.response?.status || 0);
    if ([404, 405, 501].includes(status))
        return true;
    return (/unsupported endpoint|unknown endpoint|endpoint.+not (found|supported)/i.test(message) ||
        /(image_generation|image generation).+(not supported|unsupported|unavailable)/i.test(message));
};
/** 将常见权限和模型错误转换为聊天里可直接操作的提示。 */
const formatGPTImageError = (error, model) => {
    const message = getErrorMessage(error);
    if (/organization.+verif|verify.+organization/i.test(message)) {
        return (`模型 ${model} 已被接口识别，但当前 API Key 所属组织尚未通过图片模型验证。` +
            "请在 https://platform.openai.com/settings/organization/general 完成 Verify Organization，" +
            "或改用已有 GPT 图片权限的 AI 配置；验证后通常需要等待一段时间生效。");
    }
    if (/model.+(does not exist|not found|unknown)/i.test(message)) {
        return (`当前接口不提供画图模型 ${model}。` +
            "请用 #gpt画图配置 <AI配置编号> <该接口实际支持的图片模型> 重新配置。");
    }
    if (/sexual/i.test(message))
        return "图片内容未通过审核，请调整提示词。";
    return classifyAIError(error).message;
};

export { buildGPTImageResponsesRequest, extractGPTImageResponseBase64, formatGPTImageError, isBase64ImageSource, normalizeGrokImageData, saveBase64Image, saveBase64ImageSource, shouldFallbackGPTImageMode };
