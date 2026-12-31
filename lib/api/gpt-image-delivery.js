import { uploadImageToR2 } from "../s3.js";
import { imageReview } from "./review.js";
import { COMMAND_OUTPUT_CAPTURE } from "../utils/command-message.js";
import { useClient } from "alemonjs";
import path from "node:path";
import { API } from "@alemonjs/onebot";

// src/api/gpt-image-delivery.ts
const prepareGPTImage = async (source, event, r18Switch, maxEdge) => {
	const remote = /^https?:\/\//i;
	const local = /^public\/image_out\/\d+-[a-f0-9-]+\.(png|jpg|webp|gif)$/i.test(source.replaceAll("\\", "/"));
	if (!local && !remote.test(source)) return { status: "生成图片地址无效" };
	try {
		const url = await uploadImageToR2(source, void 0, maxEdge ? {
			maxWidth: maxEdge,
			maxHeight: maxEdge
		} : void 0);
		if (remote.test(url)) return { url };
	} catch {
		console.warn("GPT 画图上传 R2 失败，尝试发送原图");
	}
	if (event.Platform !== "onebot" || event["__alemonCommandOutputCapture"]?.sendToUser === false) return { url: source };
	if (r18Switch !== "1" && (await imageReview(source))?.conclusion === "不合规") return { status: "图片未通过审核，未发送" };
	try {
		const [client] = useClient(event, API);
		const file = local ? path.resolve(source) : source;
		const name = local ? path.basename(file) : "gpt-image.png";
		const result = event.IsPrivate || event.name === "private.message.create" || event.Name === "private.message.create" || !event.ChannelId ? await client.uploadPrivateFile({
			user_id: event.UserId,
			file,
			name
		}) : await client.uploadGroupFile({
			group_id: event.ChannelId,
			file,
			name
		});
		const reply = Array.isArray(result) ? result[0] : result;
		if (reply === void 0 || Number(reply?.code) === 4e3 || reply?.status === "failed") return { status: "图片上传和文件发送均失败" };
		return { status: "已请求发送原图文件，无需再次发送或转换" };
	} catch {
		return { status: "图片上传和文件发送均失败" };
	}
};

export { prepareGPTImage };