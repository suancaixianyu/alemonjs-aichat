// src/api/format.ts
const getTimeString = () => {
	return getMessageTimeString();
};
const getGroupTimeString = () => {
	const now = /* @__PURE__ */ new Date();
	return `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}`;
};
/** 只有年月日，用于系统提示词，避免分钟变化打断 prompt 缓存 */
const getDateString = () => {
	const now = /* @__PURE__ */ new Date();
	return `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")}`;
};
const getMessageTimeString = () => {
	const now = /* @__PURE__ */ new Date();
	return `${now.getFullYear()}/${String(now.getMonth() + 1).padStart(2, "0")}/${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
};

export { getDateString, getGroupTimeString, getMessageTimeString, getTimeString };