import redisClient from '../../config.js';
import { Text } from 'alemonjs';
import { useMessage } from '../../utils/command-message.js';
import { fetchProviderModels } from '../../api/fetch-models.js';
import { getAiChatConfigValue } from '../../config/app.js';
import { getLockedAIMessage } from '../../api/ai-lock.js';
import { AI_PROVIDERS } from '../../types.js';
import { DEFAULT_GEMINI_HOST } from '../../api/gemini.js';

const selects = onSelects(["message.create", "private.message.create"]);
const SESSION_TTL_SECONDS = 10 * 60;
const PROVIDER_ORDER = [...AI_PROVIDERS];
const PROVIDERS = {
    deepseek: {
        name: "DeepSeek",
        host: "https://api.deepseek.com",
        modelsPath: "/models",
    },
    openai: {
        name: "OpenAI",
        host: "https://api.openai.com/v1",
        modelsPath: "/models",
    },
    grok: {
        name: "Grok",
        host: "https://api.x.ai/v1",
        modelsPath: "/language-models",
    },
    gemini: {
        name: "Gemini",
        host: DEFAULT_GEMINI_HOST,
        modelsPath: "/v1beta/models",
    },
    other: {
        name: "其他",
        host: "",
        modelsPath: "",
    },
};
const providerMenu = [
    "请选择 AI 厂商：",
    "1. DeepSeek",
    "2. OpenAI",
    "3. Grok",
    "4. Gemini",
    "5. 其他",
    "",
    "请回复厂商前的序号，发送“取消”可终止添加。",
].join("\n");
const getSessionKey = (e) => {
    const platform = String(e.Platform || e.platform || e.name || "unknown");
    const userId = String(e.UserId || e.user_id || "unknown");
    return `ai:add:session:${platform}:${e.guid}:${userId}`;
};
const readSession = async (key) => {
    const value = await redisClient.redis.get(key);
    if (!value)
        return null;
    try {
        return JSON.parse(value);
    }
    catch {
        await redisClient.redis.del(key);
        return null;
    }
};
const writeSession = async (key, session) => {
    await redisClient.redis.set(key, JSON.stringify(session), "EX", SESSION_TTL_SECONDS);
};
const normalizeHttpHost = (value) => {
    const host = new URL(value);
    if (host.protocol !== "http:" && host.protocol !== "https:") {
        throw new Error("invalid protocol");
    }
    return host.toString().replace(/\/+$/, "");
};
const fetchModels = async (provider, key, host) => {
    const config = PROVIDERS[provider];
    const httpProxy = String(getAiChatConfigValue().httpProxy || "").trim();
    return fetchProviderModels({
        host: host || config.host,
        modelsPath: config.modelsPath,
        key,
        provider,
        httpProxy,
        useProxy: provider === "gemini" && Boolean(httpProxy),
    });
};
const formatModelMenu = (provider, models) => {
    return [
        `${PROVIDERS[provider].name} 可用模型：`,
        ...models.map((model, index) => `${index + 1}. ${model}`),
        "",
        "请回复模型前的序号，发送“取消”可终止添加。",
    ].join("\n");
};
const handleAddAIMessage = async (e) => {
    const text = String(e.msg || "").trim();
    const sessionKey = getSessionKey(e);
    let session = await readSession(sessionKey);
    if (/^(#|\/)添加ai$/i.test(text)) {
        await redisClient.redis.del(sessionKey.replace("ai:add:session:", "ai:switch:session:"));
        session = { stage: "provider" };
        await writeSession(sessionKey, session);
        const [message] = useMessage(e);
        await message.send(format(Text(providerMenu)));
        return true;
    }
    if (!session)
        return false;
    const [message] = useMessage(e);
    if (text === "取消") {
        await redisClient.redis.del(sessionKey);
        await message.send(format(Text("已取消添加 AI。")));
        return true;
    }
    if (session.stage === "provider") {
        const provider = PROVIDER_ORDER[Number(text) - 1];
        if (!provider) {
            await writeSession(sessionKey, session);
            await message.send(format(Text(`序号无效，请重新选择。\n\n${providerMenu}`)));
            return true;
        }
        await writeSession(sessionKey, { stage: "key", provider });
        await message.send(format(Text(`已选择 ${PROVIDERS[provider].name}，请输入 API Key。`)));
        return true;
    }
    if (session.stage === "key" && session.provider) {
        if (!text) {
            await writeSession(sessionKey, session);
            await message.send(format(Text("API Key 不能为空，请重新填写。")));
            return true;
        }
        if (session.provider === "gemini") {
            await writeSession(sessionKey, {
                stage: "host",
                provider: "gemini",
                key: text,
            });
            await message.send(format(Text(`请输入 Gemini 服务器地址，直接回复“默认”使用 ${DEFAULT_GEMINI_HOST}。`)));
            return true;
        }
        if (session.provider === "other") {
            await writeSession(sessionKey, {
                stage: "host",
                provider: "other",
                key: text,
            });
            await message.send(format(Text("请输入服务器地址。")));
            return true;
        }
        try {
            const models = await fetchModels(session.provider, text);
            if (models.length === 0) {
                throw new Error("empty model list");
            }
            await writeSession(sessionKey, {
                stage: "model",
                provider: session.provider,
                key: text,
                models,
            });
            await message.send(format(Text(formatModelMenu(session.provider, models))));
        }
        catch {
            await writeSession(sessionKey, {
                stage: "key",
                provider: session.provider,
            });
            await message.send(format(Text(`无法获取 ${PROVIDERS[session.provider].name} 模型列表，请重新填写可用的 API Key。`)));
        }
        return true;
    }
    if (session.stage === "host" &&
        (session.provider === "other" || session.provider === "gemini") &&
        session.key) {
        const hostInput = session.provider === "gemini" && (!text || text === "默认")
            ? DEFAULT_GEMINI_HOST
            : text;
        let host;
        try {
            host = normalizeHttpHost(hostInput);
        }
        catch {
            await writeSession(sessionKey, session);
            await message.send(format(Text("服务器地址无效，请填写以 http:// 或 https:// 开头的地址。")));
            return true;
        }
        if (session.provider === "other") {
            await writeSession(sessionKey, {
                stage: "manual-model",
                provider: "other",
                key: session.key,
                host,
            });
            await message.send(format(Text("请输入模型名称。")));
            return true;
        }
        try {
            const models = await fetchModels("gemini", session.key, host);
            if (models.length === 0)
                throw new Error("empty model list");
            await writeSession(sessionKey, {
                stage: "model",
                provider: "gemini",
                key: session.key,
                host,
                models,
            });
            await message.send(format(Text(formatModelMenu("gemini", models))));
        }
        catch {
            await writeSession(sessionKey, {
                stage: "host",
                provider: "gemini",
                key: session.key,
                host,
            });
            await message.send(format(Text("无法获取 Gemini 模型列表。请检查 API Key 或服务器地址后重新发送地址；回复“默认”使用官方地址。")));
        }
        return true;
    }
    if (session.stage === "manual-model" &&
        session.provider === "other" &&
        session.key &&
        session.host) {
        if (!text) {
            await writeSession(sessionKey, session);
            await message.send(format(Text("模型名称不能为空，请重新填写。")));
            return true;
        }
        await writeSession(sessionKey, {
            stage: "alias",
            provider: "other",
            key: session.key,
            host: session.host,
            model: text,
        });
        await message.send(format(Text("请输入这个 AI 配置的别名，例如：中转站A。")));
        return true;
    }
    if (session.stage === "model" &&
        session.provider &&
        session.key &&
        session.models) {
        const model = session.models[Number(text) - 1];
        if (!model) {
            await writeSession(sessionKey, session);
            await message.send(format(Text(`序号无效，请重新选择。\n\n${formatModelMenu(session.provider, session.models)}`)));
            return true;
        }
        await writeSession(sessionKey, {
            stage: "alias",
            provider: session.provider,
            key: session.key,
            host: session.host || PROVIDERS[session.provider].host,
            model,
        });
        await message.send(format(Text("请输入这个 AI 配置的别名，例如：官方接口。")));
        return true;
    }
    if (session.stage === "alias" &&
        session.provider &&
        session.key &&
        session.host !== undefined &&
        session.model) {
        const alias = text.trim();
        if (!alias || alias.includes("/")) {
            await writeSession(sessionKey, session);
            await message.send(format(Text("别名不能为空且不能包含 /，请重新填写。")));
            return true;
        }
        const identifier = `${session.provider}/${alias}`;
        if ((await redisClient.getAIList()).includes(identifier)) {
            await writeSession(sessionKey, session);
            await message.send(format(Text(`别名「${alias}」已存在，请换一个别名。`)));
            return true;
        }
        if (e.IsMaster !== true && (await redisClient.isAILocked(identifier))) {
            await redisClient.redis.del(sessionKey);
            await message.send(format(Text(getLockedAIMessage(identifier))));
            return true;
        }
        await redisClient.addAI(e.guid, alias, session.host, session.key, session.model, session.provider, "capi", alias);
        await redisClient.redis.del(sessionKey);
        await message.send(format(Text(`AI ${identifier}（${session.model}）添加成功，已切换到该模型。`)));
        return true;
    }
    await redisClient.redis.del(sessionKey);
    await message.send(format(Text("添加 AI 会话状态异常，请重新发送 #添加ai。")));
    return true;
};
var res = onResponse(selects, async (e, next) => {
    if (await handleAddAIMessage(e))
        return;
    return next();
});

export { res as default, handleAddAIMessage };
