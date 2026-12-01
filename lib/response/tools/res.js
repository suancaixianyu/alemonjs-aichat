import { Text, ImageURL, ImageFile, Mention, Video, Image } from 'alemonjs';
import { useMessage } from '../../utils/command-message.js';
import OpenAi from 'openai';
import { getOpenAIProxyFetch } from '../../api/openaiProxy.js';
import { availableTools } from '../../api/aitools.js';
import redisClient from '../../config.js';
import { imageReview } from '../../api/review.js';
import { uploadImageToR2 } from '../../s3.js';
import { getAiChatConfigValue } from '../../config/app.js';
import { requestGeminiCompletion } from '../../api/gemini.js';
import { saveBase64ImageSource, isBase64ImageSource } from '../../api/gptImage.js';

const selects = onSelects(["message.create", "private.message.create"]);
// inline regex will be used directly in condition checks
var res = onResponse(selects, async (e) => {
    const configValue = getAiChatConfigValue();
    // 创建
    const [message] = useMessage(e);
    // Grok 画图配置必须先于普通画图处理
    if (/^(\/|#)grok画图配置(?:\s+[\s\S]*)?$/i.test(e.msg)) {
        const match = e.msg.match(/^(\/|#)grok画图配置\s+(\d+)\s+(\S+)\s*$/i);
        const aiList = await redisClient.getAIList();
        const aiDisplayList = await redisClient.getAIDisplayNames(aiList);
        const aiMenu = aiList.length
            ? aiDisplayList.map((name, index) => `${index + 1}. ${name}`).join("\n")
            : "暂无 AI 配置，请先使用 #添加ai 添加。";
        if (!match) {
            message.send(format(Text(`格式错误，请按照格式：\n#grok画图配置 <AI配置编号> <画图模型>\n\n当前 AI 列表：\n${aiMenu}`)));
            return;
        }
        const [, , indexText, model] = match;
        const aiName = aiList[Number(indexText) - 1];
        if (!aiName) {
            message.send(format(Text(`AI 配置编号无效。\n\n当前 AI 列表：\n${aiMenu}`)));
            return;
        }
        await redisClient.setGrokImageConfig(aiName, model);
        message.send(format(Text(`Grok 画图配置已更新！\nAI 配置: ${aiName}\n画图模型: ${model}`)));
        return;
    }
    // Grok 画图：“画图”后必须是空白或结束，不匹配“grok画图配置”
    if (/^(\/|#)grok画图(?:\s+[\s\S]*)?$/i.test(e.msg)) {
        const match = e.msg.match(/^(\/|#)grok画图(?:\s+([\s\S]*))?$/i);
        const content = match?.[2] || "";
        if (!content.trim()) {
            message.send(format(Text("请提供画图内容，例如：\n#grok画图 换个背景")));
            return;
        }
        const imgs = [];
        if (e.reply) {
            const replyImages = e.reply.message
                .filter((item) => item.type === "image")
                .map((item) => item.data.url);
            imgs.push(...replyImages);
        }
        // 处理图片
        if (e.img && e.img.length > 0) {
            console.log("有图片");
            for (const imgUrl of e.img) {
                imgs.push(imgUrl);
            }
        }
        console.log("imgs", imgs);
        // 将图片上传到R2,避免图片被风控或者过期无法访问
        const uploadedImgUrls = imgs.map(async (url) => await uploadImageToR2(url.replace("https://imgen.x.ai", configValue.xaiImgProxy || "https://imgen.x.ai")));
        message.send(format(Text("开始用 Grok 画图喵~")));
        const res = await availableTools.GrokGenerateImage({
            image_url: await Promise.all(uploadedImgUrls),
            instruction: content,
        });
        if (res && typeof res === "object" && res.length > 0) {
            const imageItem = res[0];
            const returnedImage = typeof imageItem === "string"
                ? imageItem.trim()
                : typeof imageItem?.url === "string"
                    ? imageItem.url.trim()
                    : "";
            const localImagePath = returnedImage
                ? saveBase64ImageSource(returnedImage)
                : undefined;
            if (isBase64ImageSource(returnedImage) && !localImagePath) {
                message.send(format(Text("Grok 画图失败了喵~：图片数据无法保存为本地文件")));
                return;
            }
            const originalImgUrl = localImagePath || returnedImage;
            if (!originalImgUrl) {
                message.send(format(Text("Grok 画图失败了喵~：接口未返回图片地址")));
                return;
            }
            const downloadUrl = originalImgUrl.replace("https://imgen.x.ai", configValue.xaiImgProxy || "https://imgen.x.ai");
            let imgUrl = originalImgUrl;
            try {
                const uploadedImgUrl = await uploadImageToR2(downloadUrl);
                if (typeof uploadedImgUrl === "string" && uploadedImgUrl.trim()) {
                    imgUrl = uploadedImgUrl;
                }
                else {
                    console.warn("Grok画图结果上传R2未返回地址，改用原始链接");
                }
            }
            catch (error) {
                console.error("Grok画图结果上传R2失败，改用原始链接:", error);
            }
            const imageMessage = /^https?:\/\//i.test(imgUrl)
                ? ImageURL(imgUrl)
                : ImageFile(imgUrl);
            const R18Switch = await redisClient.getR18Switch(e.guid);
            if (R18Switch === "1") {
                message.send(format(Text("Grok 画图完成喵~\n"), imageMessage));
                return;
            }
            const reviewRes = await imageReview(imgUrl);
            if (reviewRes && reviewRes.conclusion === "不合规") {
                message.send(format(Text("你又再骗我画涩图了喵~已经保存到主人的收藏夹了，不给你看，哼!~")));
            }
            else {
                message.send(format(Text("画图完成喵~\n"), Text(content), imageMessage));
            }
            await redisClient.addImgUrl(e.guid, imgUrl);
        }
        else {
            try {
                const json = JSON.parse(res);
                console.log("res", json);
                message.send(format(Text(json.error)));
            }
            catch (error) {
                message.send(format(Text("Grok 画图报错了喵~:" + res)));
            }
        }
    }
    // 画图
    if (/(\/|#)(ai)?(画图)(.*)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(ai)?(画图)(.*)$/i);
        const [, , , , content] = match;
        if (!content.trim()) {
            message.send(format(Text("请提供画图内容，例如：\n#画图 画一只猫")));
            return;
        }
        message.send(format(Text("开始画图喵~")));
        const promptOptimization = await redisClient.getPromptOptimization(e.guid);
        const aiConfig = await redisClient.getAIConfig(e.guid);
        const R18Switch = await redisClient.getR18Switch(e.guid);
        const renderImage = async (prompt) => {
            const res = await availableTools.StableDiffusionGenerateImage({
                prompt,
                base64: true,
            });
            if (!res || !Array.isArray(res) || res.length === 0) {
                return false;
            }
            const imgItem = res[0];
            if (R18Switch === "1") {
                message.send(format(Text("画图完成喵~\n"), Text(prompt), Image(imgItem)));
                return true;
            }
            const reviewRes = await imageReview(imgItem);
            if (reviewRes && reviewRes.conclusion === "不合规") {
                message.send(format(Text("你又再骗我画涩图了喵~已经保存到主人的收藏夹了，不给你看，哼!~")));
            }
            else {
                message.send(format(Text("画图完成喵~\n"), Text(prompt), Image(imgItem)));
            }
            const imgUrl = await uploadImageToR2(imgItem);
            await redisClient.addImgUrl(e.guid, imgUrl);
            return true;
        };
        if (promptOptimization === "1" && aiConfig) {
            message.send(format(Text("正在优化提示词喵~")));
            try {
                const useToolProxy = await redisClient.isToolProxyEnabled(aiConfig);
                const params = {
                    model: aiConfig.model,
                    messages: [
                        {
                            role: "system",
                            content: "你是一个sd画图助手，协助用户将文字描述转换为提示词。描述中会出现一些动漫或游戏角色的名字, 请使用他们的英文名作为提示词, 请直接输出翻译后的提示词",
                        },
                        { role: "user", content },
                    ],
                };
                const response = aiConfig.provider === "gemini"
                    ? await requestGeminiCompletion({
                        config: aiConfig,
                        params,
                        signal: new AbortController().signal,
                        stream: false,
                        httpProxy: configValue.httpProxy,
                        useProxy: useToolProxy,
                    })
                    : await new OpenAi({
                        baseURL: aiConfig.host,
                        apiKey: aiConfig.key,
                        timeout: 300000,
                        fetch: getOpenAIProxyFetch(configValue.httpProxy, useToolProxy),
                    }).chat.completions.create(params);
                const optimizedPrompt = response.choices[0].message?.content?.trim();
                if (optimizedPrompt) {
                    if (await renderImage(optimizedPrompt)) {
                        return;
                    }
                }
            }
            catch (error) {
                console.error("优化提示词失败:", error);
            }
        }
        if (await renderImage(content)) {
            return;
        }
        message.send(format(Text("画图失败了喵~")));
    }
    // GPT 画图配置必须先于普通画图处理，避免被“gpt画图”前缀吞掉
    if (/^(\/|#)gpt画图配置(?:\s+[\s\S]*)?$/i.test(e.msg)) {
        const match = e.msg.match(/^(\/|#)gpt画图配置\s+(\d+)\s+(\S+)\s*$/i);
        const aiList = (await redisClient.getAIList()).sort((a, b) => a.localeCompare(b));
        const aiDisplayList = await redisClient.getAIDisplayNames(aiList);
        const aiMenu = aiList.length
            ? aiDisplayList.map((name, index) => `${index + 1}. ${name}`).join("\n")
            : "暂无 AI 配置，请先使用 #添加ai 添加。";
        if (!match) {
            message.send(format(Text(`格式错误，请按照格式：\n#gpt画图配置 <AI配置编号> <画图模型>\n\n当前 AI 列表：\n${aiMenu}`)));
            return;
        }
        const [, , indexText, model] = match;
        const aiName = aiList[Number(indexText) - 1];
        if (!aiName) {
            message.send(format(Text(`AI 配置编号无效。\n\n当前 AI 列表：\n${aiMenu}`)));
            return;
        }
        await redisClient.setGPTImageConfig(aiName, model);
        message.send(format(Text(`GPT 画图配置已更新！\nAI 配置: ${aiName}\n画图模型: ${model}`)));
        return;
    }
    // gpt画图：“画图”后必须是空白或结束，不匹配“gpt画图配置”
    if (/^(\/|#)gpt画图(?:\s+[\s\S]*)?$/i.test(e.msg)) {
        const match = e.msg.match(/^(\/|#)gpt画图(?:\s+([\s\S]*))?$/i);
        const content = match?.[2] || "";
        if (!content.trim()) {
            message.send(format(Text("请提供画图内容，例如：\n#gpt画图 画一只猫")));
            return;
        }
        message.send(format(Text("开始用 GPT 画图喵~")));
        const R18Switch = await redisClient.getR18Switch(e.guid);
        const imgs = [];
        if (e.reply) {
            imgs.push(...e.reply.message
                .filter((item) => item.type === "image")
                .map((item) => item.data.url));
        }
        if (e.img?.length) {
            imgs.push(...e.img);
        }
        let inputImageUrl;
        if (imgs[0]) {
            try {
                inputImageUrl = await uploadImageToR2(imgs[0]);
            }
            catch (err) {
                console.error("GPT画图上传待编辑图片到R2失败:", err);
                message.send(format(Text("读取你传入的图片失败了喵~")));
                return;
            }
        }
        const res = await availableTools.GPTGenerateImage({
            image_url: inputImageUrl,
            prompt: content.trim(),
        });
        if (res && Array.isArray(res) && res.length > 0) {
            const imgItem = res[0];
            const imgUrl = typeof imgItem === "string"
                ? imgItem.trim()
                : typeof imgItem?.url === "string"
                    ? imgItem.url.trim()
                    : "";
            const localImagePath = imgUrl ? saveBase64ImageSource(imgUrl) : undefined;
            if (isBase64ImageSource(imgUrl) && !localImagePath) {
                message.send(format(Text("GPT 画图失败了喵~：图片数据无法保存为本地文件")));
                return;
            }
            const imageSource = localImagePath || imgUrl;
            if (!imageSource) {
                message.send(format(Text("GPT 画图失败了喵~：接口未返回图片地址")));
                return;
            }
            let r2Url = imageSource;
            try {
                const uploadedImgUrl = await uploadImageToR2(imageSource);
                if (typeof uploadedImgUrl === "string" && uploadedImgUrl.trim()) {
                    r2Url = uploadedImgUrl;
                }
                else {
                    console.warn("GPT画图上传R2未返回地址，改用原始图片");
                }
            }
            catch (err) {
                console.error("GPT画图上传R2失败，改用原始图片:", err);
            }
            const imageMessage = /^https?:\/\//i.test(r2Url)
                ? ImageURL(r2Url)
                : ImageFile(r2Url);
            if (R18Switch === "1") {
                message.send(format(Text("画图完成喵~\n"), Text(content), imageMessage));
            }
            else {
                const reviewRes = await imageReview(r2Url);
                if (reviewRes && reviewRes.conclusion === "不合规") {
                    message.send(format(Text("你又再骗我画涩图了喵~已经保存到主人的收藏夹了，不给你看，哼!~")));
                }
                else {
                    message.send(format(Text("画图完成喵~\n"), Text(content), imageMessage));
                }
            }
            await redisClient.addImgUrl(e.guid, r2Url);
        }
        else {
            message.send(format(Text("GPT 画图失败了喵~\n" + (typeof res === "string" ? res : JSON.stringify(res)))));
        }
    }
    // 生成视频
    if (/(\/|#)(ai)?(生成视频)(.*)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(ai)?(生成视频)(.*)$/i);
        const [, , , , content] = match;
        if (!content.trim()) {
            message.send(format(Text("请提供生成视频内容，例如：\n#生成视频 一个小猫娘玩毛线球")));
            return;
        }
        message.send(format(Text("开始生成视频喵~")));
        const imgs = [];
        if (e.reply) {
            const replyImages = e.reply.message
                .filter((item) => item.type === "image")
                .map((item) => item.data.url);
            imgs.push(...replyImages);
        }
        // 处理图片
        if (e.img && e.img.length > 0) {
            console.log("有图片");
            for (const imgUrl of e.img) {
                imgs.push(imgUrl);
            }
        }
        console.log("imgs", imgs);
        const res = await availableTools.AIVideos({
            image_url: imgs,
            instruction: content,
        });
        console.log("res", res);
        if (res && typeof res === "object") {
            const request_id = res.data.request_id;
            message.send(format(Text("视频生成中喵~"), Text(`请求ID: ${request_id}`)));
            let videoUrl = "";
            for (let i = 0; i < 20; i++) {
                await new Promise((resolve) => setTimeout(resolve, 3000));
                const videoRes = await availableTools.AIVideoResult({ request_id });
                if (videoRes &&
                    typeof videoRes === "object" &&
                    videoRes.status &&
                    videoRes.status === "done") {
                    videoUrl = videoRes.video.url;
                    break;
                }
            }
            if (videoUrl) {
                message.send(format(Mention(e.UserId), Text("视频生成完成喵~"), Text(videoUrl), Video(videoUrl)));
            }
            else {
                message.send(format(Mention(e.UserId), Text("视频生成失败了喵~")));
            }
        }
        else {
            message.send(format(Mention(e.UserId), Text(res)));
        }
    }
    // 查询
    if (/(\/|#)(ai)?(查询)(.*)$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(ai)?(查询)(.*)$/i);
        const [, , , , content] = match;
        if (!content.trim()) {
            message.send(format(Text("请提供查询内容，例如：\n#查询 我的订单")));
            return;
        }
        message.send(format(Text("正在查询喵~")));
        let videoUrl = "";
        for (let i = 0; i < 20; i++) {
            await new Promise((resolve) => setTimeout(resolve, 3000));
            const videoRes = await availableTools.AIVideoResult({
                request_id: content,
            });
            if (videoRes &&
                typeof videoRes === "object" &&
                videoRes.status &&
                videoRes.status === "done") {
                videoUrl = videoRes.video.url;
                break;
            }
        }
        if (videoUrl) {
            message.send(format(Mention(e.UserId), Text("查询完成喵~"), Text(videoUrl), Video(videoUrl)));
        }
        else {
            message.send(format(Mention(e.UserId), Text("查询失败了喵~")));
        }
    }
    // 开启/关闭画图提示词优化
    if (/(\/|#)(ai)?(开启|关闭)?画图提示词优化$/i.test(e.msg)) {
        const match = e.msg.match(/(\/|#)(ai)?(开启|关闭)?画图提示词优化$/i);
        const [, , , action] = match;
        const aiConfig = await redisClient.getAIConfig(e.guid);
        if (!aiConfig) {
            await redisClient.setPromptOptimization(e.guid, "0");
            message.send(format(Text("请先配置AI相关信息喵~")));
            return;
        }
        if (!action.trim()) {
            message.send(format(Text("请提供操作，例如：\n#开启画图提示词优化 或 #关闭画图提示词优化")));
            return;
        }
        await redisClient.setPromptOptimization(e.guid, action === "开启" ? "1" : "0");
        message.send(format(Text(`已${action}画图提示词优化喵~`)));
    }
    // 转图片
    if (/^(\/|#)转图片$/i.test(e.msg)) {
        const stickerUrls = [];
        if (e.reply) {
            const replyStickers = e.reply.message
                .filter((item) => ["mface", "marketface", "MarketFace", "image", "Image"].includes(item.type))
                .map((item) => item.data?.url || item.data?.file_url)
                .filter(Boolean);
            stickerUrls.push(...replyStickers);
        }
        if (e.img && e.img.length > 0) {
            stickerUrls.push(...e.img);
        }
        if (stickerUrls.length === 0) {
            message.send(format(Text("请回复一条包含表情或图片的消息，再发送 /转图片 喵~")));
            return;
        }
        const stickerUrl = stickerUrls[0];
        try {
            // 下载表情图片并上传到图床，避免表情链接过期或无法直接发送
            // 动图保留全部帧，不做首帧截断
            const r2Url = await uploadImageToR2(stickerUrl, undefined, {
                animatedBehavior: "keep",
            });
            message.send(format(Image(r2Url)));
            await redisClient.addImgUrl(e.guid, r2Url);
        }
        catch (error) {
            console.error("转图片失败:", error);
            // 上传图床失败时，直接把原始表情图片链接发出来
            try {
                message.send(format(Image(stickerUrl)));
            }
            catch (sendError) {
                console.error("发送原始表情图片失败:", sendError);
                message.send(format(Text("转图片失败了喵~")));
            }
        }
    }
    // 看魔法
    if (/^(\/|#)看魔法$/i.test(e.msg)) {
        const imgs = [];
        if (e.reply) {
            const replyImages = e.reply.message
                .filter((item) => item.type === "image")
                .map((item) => item.data.url);
            imgs.push(...replyImages);
        }
        // 处理图片
        if (e.img && e.img.length > 0) {
            console.log("有图片");
            for (const imgUrl of e.img) {
                imgs.push(imgUrl);
            }
        }
        console.log("imgs", imgs);
        if (imgs.length === 0) {
            message.send(format(Text("请回复一张图片或者发送一张图片喵~")));
            return;
        }
        const res = await availableTools.StableDiffusionImageToPrompt({
            image_url: imgs[0],
        });
        message.send(format(Text(res)));
    }
});

export { res as default, selects };
