import _lvy_styles_c93230828a0aa5c8d1847f86_default from "../../_virtual/_lvy-styles_c93230828a0aa5c8d1847f86.js";
import help_default from "../../data/help.js";
import _lvy_asset_3_default from "../../_virtual/_lvy-asset_3.js";
import React from "react";
import { LinkStyleSheet } from "jsxp";

// src/image/conponent/AiConfig.tsx
const cmds = [
	{
		cmd: "#切换AI [厂商/模型]",
		desc: "按厂商选择或直接切换AI模型"
	},
	{
		cmd: "/切换模型 <模型名称>",
		desc: "切换当前使用的AI模型"
	},
	{
		cmd: "/<开启|关闭>代理",
		desc: "为当前AI配置单独开启代理或直连"
	},
	{
		cmd: "#<开启|关闭>工具代理",
		desc: "工具请求单独走代理，不影响对话"
	},
	{
		cmd: "/<开启|关闭>仅艾特触发",
		desc: "开启或关闭仅艾特触发功能"
	},
	{
		cmd: "/<开启|关闭>工具",
		desc: "开启或关闭AI工具"
	},
	{
		cmd: "/<开启|关闭>图床",
		desc: "按管理员权限开启或关闭全局 WebUI 图片链接访问"
	},
	{
		cmd: "/<开启|关闭>工具调用内容",
		desc: "开启或关闭工具调用前内容发送"
	},
	{
		cmd: "/设置AI上下文长度 512k",
		desc: "设置CAPI自动压缩上下文长度"
	},
	{
		cmd: "/设置识图ai 名称",
		desc: "配置无法看图的主模型用的识图AI"
	},
	{
		cmd: "/<开启|关闭>复杂输出",
		desc: "开启或关闭复杂输出"
	},
	{
		cmd: "/<开启|关闭>好感度",
		desc: "开启或关闭好感度系统"
	},
	{
		cmd: "/清空对话",
		desc: "清空当前对话历史"
	},
	{
		cmd: "/删除对话",
		desc: "直接删除当前对话历史，不做归档"
	}
];
const SkillItem = ({ name, description }) => {
	return /* @__PURE__ */ React.createElement("div", { className: "rounded-lg bg-white/5 border border-white/10 px-3 py-2" }, /* @__PURE__ */ React.createElement("div", { className: "font-mono text-sm font-semibold text-cyan-200" }, name), /* @__PURE__ */ React.createElement("div", { className: "mt-1 text-xs leading-relaxed text-white/70" }, description || "暂无描述"));
};
const StatusItem = ({ label, value, isDeep }) => {
	let displayText;
	let isOn;
	if (isDeep) {
		displayText = typeof value === "string" ? value : value ? "开启" : "关闭";
		isOn = displayText !== "关闭" && displayText !== "none";
	} else {
		displayText = value ? "开启" : "关闭";
		isOn = Boolean(value);
	}
	const getStatusStyle = () => {
		if (isDeep && isOn) return "bg-green-500/20 text-green-300 border-green-500/30";
		if (!isDeep && value) return "bg-green-500/20 text-green-300 border-green-500/30";
		return "bg-red-500/10 text-red-300 border-red-500/20";
	};
	return /* @__PURE__ */ React.createElement("div", { className: "flex items-center justify-between py-2 px-2 rounded-lg bg-white/5" }, /* @__PURE__ */ React.createElement("span", { className: " text-white/70" }, label), /* @__PURE__ */ React.createElement("span", { className: `px-3 py-0.5 rounded-full text-xs font-mono font-medium border ${getStatusStyle()}` }, displayText));
};
/**
* @param param0
* @returns
*/
function App(data) {
	return /* @__PURE__ */ React.createElement("html", null, /* @__PURE__ */ React.createElement("head", null, /* @__PURE__ */ React.createElement(LinkStyleSheet, { src: _lvy_styles_c93230828a0aa5c8d1847f86_default })), /* @__PURE__ */ React.createElement("body", {
		className: "bg-cover p-4",
		style: {
			backgroundImage: `url(${_lvy_asset_3_default})`,
			width: "800px"
		}
	}, /* @__PURE__ */ React.createElement("div", { className: "relative mb-6" }, /* @__PURE__ */ React.createElement("div", { className: "absolute -left-4 -top-4 w-24 h-24 bg-purple-400/20 rounded-full blur-2xl -z-0" }), /* @__PURE__ */ React.createElement("h2", { className: "relative text-3xl font-bold bg-gradient-to-r from-amber-300 via-yellow-200 to-amber-300 bg-clip-text text-transparent drop-shadow-lg tracking-wide" }, "AI配置详情"), /* @__PURE__ */ React.createElement("div", { className: "mt-2 flex items-center gap-2" }, /* @__PURE__ */ React.createElement("div", { className: "h-0.5 w-12 bg-gradient-to-r from-amber-400 to-purple-400 rounded-full" }), /* @__PURE__ */ React.createElement("div", { className: "h-0.5 w-20 bg-white/30 rounded-full" })), /* @__PURE__ */ React.createElement("div", { className: "flex items-center gap-2 mt-3 " }, /* @__PURE__ */ React.createElement("span", { className: "px-2 py-0.5 bg-amber-500/20 rounded-md text-amber-200 font-mono text-xs border border-amber-400/30" }, help_default.name), /* @__PURE__ */ React.createElement("span", { className: "text-amber-300 text-xs font-mono font-medium" }, help_default.version), /* @__PURE__ */ React.createElement("span", { className: "text-white/50 text-xs" }, "•"), /* @__PURE__ */ React.createElement("span", { className: "text-white/60 text-xs" }, "by"), /* @__PURE__ */ React.createElement("span", { className: "text-amber-200 text-xs font-medium tracking-wide" }, help_default.by))), /* @__PURE__ */ React.createElement("div", { className: "bg-gradient-to-br from-gray-900/90 to-black/80 backdrop-blur-md rounded-2xl border border-white/20 shadow-xl overflow-hidden mb-4 text-white" }, /* @__PURE__ */ React.createElement("div", { className: "px-5 py-3 bg-white/5 border-b border-white/10 backdrop-blur-sm" }, /* @__PURE__ */ React.createElement("p", { className: "text-base font-medium tracking-wide flex items-center gap-2" }, /* @__PURE__ */ React.createElement("span", { className: "w-1.5 h-1.5 bg-cyan-400 rounded-full" }), "技能列表")), /* @__PURE__ */ React.createElement("div", { className: "p-5" }, data.skillList.length ? /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 gap-3" }, data.skillList.map((skill) => /* @__PURE__ */ React.createElement(SkillItem, {
		key: `skill-${skill.name}`,
		name: skill.name,
		description: skill.description
	}))) : /* @__PURE__ */ React.createElement("span", { className: " text-white/40 italic" }, "暂无技能配置"))), /* @__PURE__ */ React.createElement("div", { className: "bg-gradient-to-br from-gray-900/90 to-black/80 backdrop-blur-md rounded-2xl border border-white/20 shadow-xl overflow-hidden mb-4 text-white" }, /* @__PURE__ */ React.createElement("div", { className: "px-5 py-3 bg-white/5 border-b border-white/10 backdrop-blur-sm" }, /* @__PURE__ */ React.createElement("p", { className: "text-base font-medium tracking-wide flex items-center gap-2" }, /* @__PURE__ */ React.createElement("span", { className: "w-1.5 h-1.5 bg-blue-400 rounded-full" }), "当前AI配置")), /* @__PURE__ */ React.createElement("div", { className: "p-5 space-y-3" }, /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 gap-3" }, /* @__PURE__ */ React.createElement(StatusItem, {
		label: "总开关",
		value: data.switch
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "复杂输出",
		value: data.complex
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "好感度开关",
		value: data.affection
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "深度思考",
		value: data.deep,
		isDeep: true
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "仅艾特触发",
		value: data.atTrigger
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "全局图床开关",
		value: data.imageBedSwitch
	})), /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-white/10 pt-2" }, /* @__PURE__ */ React.createElement(StatusItem, {
		label: "工具总开关",
		value: data.tools
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "工具提示",
		value: data.toolPromptSwitch
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "工具提示撤回",
		value: data.toolPromptRevokeSwitch
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "工具提示传参",
		value: data.toolPromptArgsSwitch
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "工具调用内容",
		value: data.toolCallContentSwitch
	}), /* @__PURE__ */ React.createElement(StatusItem, {
		label: "工具代理",
		value: data.toolProxy
	}), /* @__PURE__ */ React.createElement("div", { className: "flex items-center justify-between py-2 px-2 rounded-lg bg-white/5" }, /* @__PURE__ */ React.createElement("span", { className: " text-white/70" }, "CAPI上下文长度"), /* @__PURE__ */ React.createElement("span", { className: "px-3 py-0.5 rounded-full text-xs font-mono font-medium border bg-cyan-500/20 text-cyan-300 border-cyan-500/30" }, data.capiContextLimit))), /* @__PURE__ */ React.createElement("div", { className: "pt-2 border-t border-white/10" }, /* @__PURE__ */ React.createElement("div", { className: "flex items-center justify-between py-2" }, /* @__PURE__ */ React.createElement("span", { className: " text-white/60" }, "当前使用模型"), /* @__PURE__ */ React.createElement("span", { className: "px-3 py-1 bg-blue-500/20 rounded-full  font-mono text-blue-300 border border-blue-500/30" }, data.currentAI || "无法获取", " / ", data.model || "未设置")), /* @__PURE__ */ React.createElement("div", { className: "py-2" }, /* @__PURE__ */ React.createElement("div", { className: " text-white/60 mb-1" }, "提示词"), /* @__PURE__ */ React.createElement("div", { className: "px-3 py-2 bg-white/5 rounded-lg  text-white/80 border border-white/10" }, data.prompt || "未设置")), /* @__PURE__ */ React.createElement("div", { className: "py-2" }, /* @__PURE__ */ React.createElement("div", { className: " text-white/60 mb-2" }, "AI列表"), /* @__PURE__ */ React.createElement("div", { className: "flex flex-wrap gap-2" }, data.aiList.length ? data.aiList.map((ai, idx) => /* @__PURE__ */ React.createElement("span", {
		key: idx,
		className: "px-2.5 py-1 text-xs rounded-full bg-gradient-to-r from-purple-500/20 to-pink-500/20 text-purple-200 border border-purple-400/30 backdrop-blur-sm font-medium"
	}, ai)) : /* @__PURE__ */ React.createElement("span", { className: " text-white/40 italic" }, "暂无AI配置")))))), /* @__PURE__ */ React.createElement("div", { className: "bg-gradient-to-br from-gray-900/90 to-black/80 backdrop-blur-md rounded-2xl border border-white/20 shadow-xl overflow-hidden mb-4 text-white" }, /* @__PURE__ */ React.createElement("div", { className: "px-5 py-3 bg-white/5 border-b border-white/10 backdrop-blur-sm" }, /* @__PURE__ */ React.createElement("p", { className: "text-base font-medium tracking-wide flex items-center gap-2" }, /* @__PURE__ */ React.createElement("span", { className: "w-1.5 h-1.5 bg-green-400 rounded-full" }), "工具列表")), /* @__PURE__ */ React.createElement("div", { className: "p-5 space-y-3" }, /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-1 sm:grid-cols-2 gap-3" }, Object.entries(data.toolList).length ? Object.entries(data.toolList).map(([tool, status]) => /* @__PURE__ */ React.createElement(StatusItem, {
		key: `tool-${tool}`,
		label: tool,
		value: status === "0"
	})) : /* @__PURE__ */ React.createElement("span", { className: " text-white/40 italic" }, "暂无工具配置")))), /* @__PURE__ */ React.createElement("div", { className: "bg-gradient-to-br from-gray-900/90 to-black/80 backdrop-blur-md rounded-2xl border border-white/20 shadow-xl overflow-hidden mb-4" }, /* @__PURE__ */ React.createElement("div", { className: "px-5 py-3 bg-white/5 border-b border-white/10 backdrop-blur-sm" }, /* @__PURE__ */ React.createElement("p", { className: "text-base font-semibold tracking-wide flex items-center gap-2" }, /* @__PURE__ */ React.createElement("span", { className: "w-1.5 h-1.5 bg-amber-400 rounded-full shadow-glow" }), /* @__PURE__ */ React.createElement("span", { className: "text-amber-100" }, "推荐指令"))), /* @__PURE__ */ React.createElement("div", { className: "p-5" }, /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-1 md:grid-cols-2 auto-rows-auto" }, cmds.map((item, idx) => {
		const isLastInRow = (idx + 1) % 2 === 0 || idx === cmds.length - 1;
		const isSecondCol = idx % 2 === 1;
		return /* @__PURE__ */ React.createElement("div", {
			key: idx,
			className: `relative flex flex-col gap-1.5 p-4 transition-colors hover:bg-white/5
              ${isSecondCol ? "md:border-l border-white/10" : ""}
              ${idx >= 2 ? "border-t border-white/10" : ""}
              ${isLastInRow && idx < cmds.length - 1 ? "md:border-r-0" : ""}
            `
		}, /* @__PURE__ */ React.createElement("code", { className: "text-amber-300 font-mono  font-semibold tracking-wide bg-amber-500/10 px-2 py-0.5 rounded-md self-start border border-amber-400/20" }, item.cmd), /* @__PURE__ */ React.createElement("span", { className: "text-white/80 leading-relaxed pl-1" }, item.desc));
	}), cmds.length % 2 !== 0 && /* @__PURE__ */ React.createElement("div", { className: "hidden md:block relative min-h-[120px] p-4 border-t border-white/10" }))))));
}

export { App as default };