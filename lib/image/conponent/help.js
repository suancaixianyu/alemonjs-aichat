import _lvy_styles_d0bf4ff0c0bb1f3dea2cb909_default from "../../_virtual/_lvy-styles_d0bf4ff0c0bb1f3dea2cb909.js";
import help_default from "../../data/help.js";
import _lvy_asset_2_default from "../../_virtual/_lvy-asset_2.js";
import _lvy_asset_1_default from "../../_virtual/_lvy-asset_1.js";
import _lvy_asset_3_default from "../../_virtual/_lvy-asset_3.js";
import { HELP_HOME_HINT, commonHelpItems, helpCategoryCommand, helpGroups } from "../../utils/help-menu.js";
import React from "react";
import { LinkStyleSheet } from "jsxp";

// src/image/conponent/help.tsx
function Help({ view = { kind: "home" } }) {
	const isHome = view.kind === "home";
	return /* @__PURE__ */ React.createElement("html", {
		lang: "zh-CN",
		style: { width: 900 }
	}, /* @__PURE__ */ React.createElement("head", null, /* @__PURE__ */ React.createElement("meta", { charSet: "utf-8" }), /* @__PURE__ */ React.createElement("title", null, isHome ? "帮助首页" : view.group.title), /* @__PURE__ */ React.createElement(LinkStyleSheet, { src: _lvy_styles_d0bf4ff0c0bb1f3dea2cb909_default })), /* @__PURE__ */ React.createElement("body", { style: {
		color: "#f5f0e2",
		fontFamily: "\"Microsoft YaHei\", \"PingFang SC\", sans-serif",
		backgroundColor: "#172441",
		backgroundImage: `linear-gradient(#172441aa, #172441ee), url(${_lvy_asset_2_default})`,
		backgroundSize: "100% auto",
		backgroundRepeat: "repeat-y"
	} }, /* @__PURE__ */ React.createElement("main", { className: "p-6" }, /* @__PURE__ */ React.createElement("header", {
		className: "rounded-2xl border border-white/20 p-8 mb-5",
		style: {
			backgroundImage: `linear-gradient(90deg, #172441f2, #17244188), url(${_lvy_asset_1_default})`,
			backgroundSize: "100% auto",
			backgroundPosition: "left top"
		}
	}, /* @__PURE__ */ React.createElement("div", { className: "flex items-center gap-3 text-sm text-[#bac5f0]" }, /* @__PURE__ */ React.createElement("img", {
		src: _lvy_asset_3_default,
		className: "h-8 w-auto"
	}), /* @__PURE__ */ React.createElement("span", null, help_default.name), /* @__PURE__ */ React.createElement("span", null, help_default.version)), /* @__PURE__ */ React.createElement("h1", { className: "mt-3 text-4xl font-bold" }, isHome ? "AI 聊天 · 帮助首页" : view.group.title), /* @__PURE__ */ React.createElement("p", { className: "mt-3 text-lg text-[#d4dcf7]" }, isHome ? "先选分类，再看指令。" : view.group.desc), /* @__PURE__ */ React.createElement("div", { className: "mt-4 text-base text-[#90cdfd]" }, isHome ? HELP_HOME_HINT : `共 ${view.items.length} 条指令`)), isHome ? /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-2 gap-3" }, helpGroups.map((group, index) => /* @__PURE__ */ React.createElement("a", {
		key: group.id,
		href: `?category=${encodeURIComponent(group.key)}`,
		className: "rounded-xl border border-white/15 p-4 block",
		style: {
			backgroundColor: "#243655e8",
			color: "inherit",
			textDecoration: "none"
		}
	}, /* @__PURE__ */ React.createElement("div", { className: "flex items-center justify-between gap-2" }, /* @__PURE__ */ React.createElement("h2", { className: "text-xl font-bold" }, /* @__PURE__ */ React.createElement("span", { className: "text-[#90cdfd] mr-2" }, String(index + 1).padStart(2, "0")), group.title), /* @__PURE__ */ React.createElement("span", { className: "text-sm text-[#bac5f0]" }, group.items.length, " 条")), /* @__PURE__ */ React.createElement("p", { className: "mt-2 text-base text-[#d4dcf7]" }, group.desc), /* @__PURE__ */ React.createElement("div", { className: "mt-3 text-lg text-[#90cdfd] font-bold" }, helpCategoryCommand(group))))), /* @__PURE__ */ React.createElement("section", {
		className: "mt-5 rounded-xl border border-white/15 p-4",
		style: { backgroundColor: "#243655e8" }
	}, /* @__PURE__ */ React.createElement("h2", { className: "text-xl font-bold mb-3" }, "常用指令"), /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-2 gap-3" }, commonHelpItems.map((item) => /* @__PURE__ */ React.createElement("div", { key: item.cmd }, /* @__PURE__ */ React.createElement("div", { className: "text-lg text-[#90cdfd] font-bold" }, item.cmd), /* @__PURE__ */ React.createElement("div", { className: "mt-1 text-sm text-[#d4dcf7]" }, item.desc)))))) : /* @__PURE__ */ React.createElement(React.Fragment, null, /* @__PURE__ */ React.createElement("section", { className: "flex flex-col gap-3" }, view.items.map((item, index) => /* @__PURE__ */ React.createElement("div", {
		key: item.cmd,
		className: "rounded-xl border border-white/15 p-4",
		style: { backgroundColor: "#243655e8" }
	}, /* @__PURE__ */ React.createElement("div", { className: "flex gap-3 items-start" }, /* @__PURE__ */ React.createElement("span", { className: "text-sm text-[#bac5f0] pt-1" }, String(index + 1).padStart(2, "0")), /* @__PURE__ */ React.createElement("div", { className: "min-w-0" }, /* @__PURE__ */ React.createElement("div", { className: "text-[22px] leading-8 font-bold text-[#90cdfd] break-words" }, item.cmd), /* @__PURE__ */ React.createElement("p", { className: "mt-2 text-lg leading-7 text-[#d4dcf7] break-words" }, item.desc)))))), /* @__PURE__ */ React.createElement("nav", { className: "mt-5 flex flex-wrap gap-3" }, /* @__PURE__ */ React.createElement("a", {
		href: "?",
		className: "rounded-xl bg-white/10 px-4 py-3 text-lg text-[#90cdfd]"
	}, "返回首页：/帮助"))), /* @__PURE__ */ React.createElement("footer", { className: "mt-5 text-center text-sm text-[#bac5f0]" }, "/ 和 # 均可使用 · 开启|关闭 表示二选一 · 权限要求见各指令说明"))));
}

export { Help as default };