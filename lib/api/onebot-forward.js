import { unwrapOneBotData } from './onebot-result.js';

function forwards(message, raw) {
    const segments = Array.isArray(message)
        ? message.filter(item => item?.type === "forward")
        : [];
    if (segments.length)
        return segments;
    return Array.from(String(raw || "").matchAll(/\[CQ:forward,id=([^,\]]+)[^\]]*\]/g), match => ({ data: { id: match[1] } }));
}
// 仅在构造 AI 输入时展开，不将转发里的指令、@ 或文件作为新事件处理。
async function readForwards(e, fetch, images) {
    if (e.Platform !== "onebot")
        return "";
    const active = new Set();
    let requests = 8;
    let nodes = 100;
    let remaining = 12000;
    let pictures = 8;
    let output = "";
    function write(value) {
        const part = value.slice(0, remaining);
        output += part;
        remaining -= part.length;
    }
    async function expand(data, depth) {
        const id = String(data?.id ?? "");
        if (depth > 3 || (id && active.has(id)))
            return write("[嵌套转发已省略]");
        let list = data?.content ?? data?.messages;
        if (!Array.isArray(list) || !list.length) {
            if (!id)
                return write("[转发内容不可用]");
            if (requests-- <= 0)
                return write("[转发请求已达上限]");
            try {
                const result = unwrapOneBotData(await fetch(id));
                list = result?.messages ?? result?.data?.messages;
            }
            catch {
                return write("[转发读取失败]");
            }
        }
        if (!Array.isArray(list) || !list.length)
            return write("[转发内容不可用]");
        if (id)
            active.add(id);
        write("[合并转发]");
        for (const item of list) {
            if (!remaining || nodes-- <= 0)
                break;
            const node = item?.type === "node" ? item.data : item;
            const sender = node?.sender;
            const name = sender?.card || sender?.nickname || node?.nickname || node?.name || sender?.user_id || node?.uin || "未知发送者";
            write("\n" + "  ".repeat(depth) + name + "：");
            let content = node?.message ?? node?.content ?? node?.raw_message;
            if (typeof content === "string") {
                content = content.split(/(\[CQ:(?:forward|image|at),[^\]]+\])/g).map((part, index) => {
                    if (!(index % 2))
                        return { type: "text", data: { text: part } };
                    const [type, ...params] = part.slice(4, -1).split(",");
                    const data = Object.fromEntries(params.map(param => {
                        const i = param.indexOf("=");
                        return [param.slice(0, i), param.slice(i + 1).replaceAll("&#44;", ",").replaceAll("&amp;", "&")];
                    }));
                    return { type, data };
                });
            }
            if (!Array.isArray(content)) {
                write("[无法解析]");
                continue;
            }
            for (const segment of content) {
                if (!remaining || nodes < 0)
                    break;
                const payload = segment?.data;
                switch (segment?.type) {
                    case "text":
                        write(String(payload?.text ?? ""));
                        break;
                    case "at":
                        write("@" + (payload?.qq ?? ""));
                        break;
                    case "image": {
                        const url = payload?.url || payload?.file;
                        if (images && typeof url === "string" && /^https?:\/\//i.test(url) && pictures > 0) {
                            pictures--;
                            images.push(url);
                            write("[图片" + images.length + "]");
                        }
                        else
                            write("[图片已省略]");
                        break;
                    }
                    case "forward":
                        await expand(payload, depth + 1);
                        break;
                    default: write("[" + (segment?.type || "其他消息") + "]");
                }
            }
        }
        write("\n" + "  ".repeat(depth - 1) + "[转发结束]");
        if (id)
            active.delete(id);
    }
    for (const [source, message, raw] of [
        ["引用的", e.reply?.message, e.reply?.raw_message || e.reply?.message],
        ["本条", e.value?.message, e.value?.raw_message || e.raw_message || e.msg],
    ]) {
        for (const segment of forwards(message, raw)) {
            if (!remaining || nodes < 0)
                break;
            write("\n" + source + "聊天记录：");
            await expand(segment.data, 1);
        }
    }
    return output + (!remaining || nodes < 0 ? "\n[转发内容已截断]" : "");
}

export { readForwards };
