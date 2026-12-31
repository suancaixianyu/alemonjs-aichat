// src/api/onebot-result.ts
/**
* Normalize raw results from @alemonjs/onebot Client API / useClient.
*
* Current SDK (`@alemonjs/onebot` ≥2.1.x) resolves `send()` with
* `parsedMessage.data` directly (e.g. `{ user_id, nickname }` for get_login_info).
* Older alemonjs wrappers returned `[{ code, data }]`. This helper accepts both.
*/
const FAIL_CODE = 4e3;
const isFailCode = (code) => code === FAIL_CODE || code === String(FAIL_CODE);
/** True when the object looks like a payload rather than a Result wrapper. */
const looksLikePayload = (obj) => "user_id" in obj || "nickname" in obj || "message_id" in obj || "sender" in obj || "message" in obj || "user_name" in obj;
/**
* Unwrap onebot API / useClient result to the payload object, or null on
* missing / timeout / Fail(4000) / empty array.
*/
function unwrapOneBotData(raw) {
	if (raw == null) return null;
	if (Array.isArray(raw)) {
		const first = raw[0];
		if (first == null || typeof first !== "object") return null;
		const item = first;
		if (isFailCode(item.code)) return null;
		if ("data" in item && item.data != null && typeof item.data === "object") return item.data;
		if (looksLikePayload(item)) return first;
		return null;
	}
	if (typeof raw !== "object") return null;
	const obj = raw;
	if ("code" in obj && "data" in obj) {
		if (isFailCode(obj.code)) return null;
		if (obj.data != null && typeof obj.data === "object") return obj.data;
		return null;
	}
	return raw;
}
/**
* Normalize getLoginInfo result.
* - ok + !emptyNickname: use loginInfo as event.bot
* - ok + emptyNickname: soft-fallback nickname, set botInfoFault
* - !ok: missing/invalid/timeout → fallback + botInfoFault (no ClientError)
*/
function normalizeLoginInfo(raw) {
	const data = unwrapOneBotData(raw);
	if (!data || typeof data !== "object") return {
		ok: false,
		loginInfo: null,
		emptyNickname: true
	};
	return {
		ok: true,
		loginInfo: data,
		emptyNickname: String(data.nickname ?? "").trim().length === 0
	};
}

export { normalizeLoginInfo, unwrapOneBotData };