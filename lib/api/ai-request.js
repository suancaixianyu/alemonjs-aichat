import { setTimeout as setTimeout$1 } from 'node:timers/promises';

const reasons = {
    auth: "AI 接口认证失败，请检查 API Key。",
    forbidden: "AI 接口拒绝访问，请检查账号权限和模型授权。",
    quota: "AI 接口额度不足，请检查余额或用量上限。",
    endpoint: "AI 接口地址或模型不可用，请检查地址、模型 ID 和接口协议。",
    context: "消息超过模型的上下文上限，请缩短内容或减少附件。",
    size: "请求体过大，请减少图片、文件或消息长度。",
    params: "AI 接口不接受当前参数，请检查模型是否支持所选协议、工具和输入类型。",
    rate: "AI 接口请求过于频繁，请稍后再试。",
    timeout: "AI 接口请求超时，请稍后再试。",
    network: "无法连接 AI 接口，请检查服务地址、网络和代理设置。",
    certificate: "AI 接口的证书校验失败，请检查域名和证书配置。",
    server: "AI 服务暂时不可用，请稍后再试。",
    incomplete: "AI 回复未完整返回，请稍后再试。",
    filtered: "AI 服务拦截了本次回复，请调整请求内容。",
    tool: "AI 返回的工具参数不完整或格式错误，该工具未执行。",
    invalid: "AI 接口返回了无法识别的内容，请检查模型和接口协议。",
    unknown: "AI 接口调用失败，请检查接口配置和服务状态。",
};
/** 错误可能包含请求正文、地址、密钥和响应头，跨层只传递固定文案和状态码。 */
class AIRequestError extends Error {
    kind;
    status;
    retried;
    partial;
    constructor(kind, status, retried = false, partial = false) {
        super([
            status ? reasons[kind].replace(/。$/, "（HTTP " + status + "）。") : reasons[kind],
            retried ? "已自动重试 1 次。" : "",
            partial ? "回复已中断，不再重发请求。" : "",
        ].join(""));
        this.kind = kind;
        this.status = status;
        this.retried = retried;
        this.partial = partial;
        this.name = "AIRequestError";
    }
}
const formatAIError = (error) => error instanceof AIRequestError ? error.message : "处理 AI 回复时出错，请稍后再试。";
/** 解析失败时不能携带空参数继续执行，解析异常也可能包含敏感参数原文。 */
const parseToolArguments = (value) => {
    if (value === undefined || value === "")
        return {};
    let args = value;
    if (typeof value === "string") {
        try {
            args = JSON.parse(value);
        }
        catch {
            throw new AIRequestError("tool");
        }
    }
    if (!args || typeof args !== "object" || Array.isArray(args))
        throw new AIRequestError("tool");
    return args;
};
const classifyAIError = (error) => {
    if (error instanceof AIRequestError)
        return error;
    const parts = [];
    let status;
    // SDK 经常把具体原因放在 cause 下。限制层数也能处理循环引用。
    for (let e = error, depth = 0; e && depth < 6; e = e.cause, depth++) {
        for (const rawCode of [e.status, e.statusCode, e.response?.status, e.error?.code, e.code]) {
            const code = typeof rawCode === "string" ? Number(rawCode) : rawCode;
            if (!status && Number.isInteger(code) && code >= 400 && code < 600)
                status = code;
        }
        parts.push(e.name, e.constructor?.name, e.status, e.code, e.type, e.error?.code, e.error?.type, e.error?.message, e.message, typeof e === "string" ? e : "");
    }
    const detail = parts.filter((value) => typeof value === "string").join(" ");
    const failure = (kind) => new AIRequestError(kind, status);
    if (status === 401 || /invalid_api_key|api_key_invalid/i.test(detail))
        return failure("auth");
    if (status === 403)
        return failure("forbidden");
    if (status === 402 || /insufficient(?:_user)?_quota|billing_hard_limit|insufficient[_ ](?:balance|credits)|余额不足|额度不足/i.test(detail))
        return failure("quota");
    if (status === 404 || /model_not_found|ERR_INVALID_URL|invalid url|host 不是有效|host 仅支持/i.test(detail))
        return failure("endpoint");
    if (/ERR_TLS_CERT_ALTNAME_INVALID|CERT_HAS_EXPIRED|SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE/i.test(detail))
        return failure("certificate");
    if (/context_length_exceeded|maximum context length|context window exceeded/i.test(detail))
        return failure("context");
    if (/content_filter|content_policy_violation/i.test(detail))
        return failure("filtered");
    if (status === 413)
        return failure("size");
    if (status === 429)
        return failure("rate");
    if (status === 408 || status === 504)
        return failure("timeout");
    if (/too many tokens/i.test(detail))
        return failure("context");
    if (status && status < 500)
        return failure("params");
    if (!status && /rate_limit_exceeded|rate_limit_error|resource_exhausted/i.test(detail))
        return failure("rate");
    if (status || /server_error|overloaded_error/i.test(detail))
        return failure("server");
    if (/timeout|timed out|etimedout/i.test(detail))
        return failure("timeout");
    if (/APIConnectionError|ConnectionError|fetch failed|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EPIPE|UND_ERR_SOCKET|networkerror|socket hang up/i.test(detail))
        return failure("network");
    return failure("unknown");
};
const retryDelay = (error, failure) => {
    if (!["timeout", "network", "rate", "server"].includes(failure.kind))
        return null;
    if (failure.kind === "server" && failure.status && ![500, 502, 503].includes(failure.status))
        return null;
    const headers = error?.headers ?? error?.response?.headers;
    const header = (key) => {
        if (typeof headers?.get === "function")
            return headers.get(key);
        const name = Object.keys(headers ?? {}).find((name) => name.toLowerCase() === key);
        return name ? headers[name] : undefined;
    };
    if (String(header("x-should-retry")).toLowerCase() === "false")
        return null;
    const ms = header("retry-after-ms");
    const after = header("retry-after");
    const defaultDelay = failure.kind === "rate" ? 1000 : 500;
    let delay = ms == null ? NaN : Number(ms);
    if ((!Number.isFinite(delay) || delay < 0) && after != null) {
        delay = Number.isFinite(Number(after)) ? Number(after) * 1000 : Date.parse(after) - Date.now();
    }
    // 长时间限流直接反馈，不能提前重发，也不长期占用群会话。
    if (delay > 10_000)
        return null;
    return Number.isFinite(delay) && delay >= 0 ? delay : defaultDelay;
};
/** 一次模型请求最多重试一次。回调只包含接口访问和响应解析，不能包含工具或历史写入。 */
const withAIRequest = async (request, { signal: parent, timeoutMs = 300_000 } = {}) => {
    for (let attempt = 0;; attempt++) {
        parent?.throwIfAborted();
        const controller = new AbortController();
        const signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
        const timer = setTimeout(() => controller.abort(new AIRequestError("timeout")), timeoutMs);
        let partial = false;
        let onAbort;
        const cancelled = new Promise((_, reject) => {
            onAbort = () => reject(signal.reason);
            signal.addEventListener("abort", onAbort, { once: true });
        });
        let delay;
        try {
            return await Promise.race([
                request(signal, () => { signal.throwIfAborted(); partial = true; }),
                cancelled,
            ]);
        }
        catch (error) {
            parent?.throwIfAborted();
            const failure = classifyAIError(signal.aborted ? signal.reason : error);
            delay = attempt === 0 && !partial ? retryDelay(error, failure) : null;
            if (delay === null) {
                throw new AIRequestError(failure.kind, failure.status, attempt > 0, partial);
            }
        }
        finally {
            clearTimeout(timer);
            signal.removeEventListener("abort", onAbort);
        }
        await setTimeout$1(delay, undefined, { signal: parent });
    }
};

export { AIRequestError, classifyAIError, formatAIError, parseToolArguments, withAIRequest };
