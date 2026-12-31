import _lvy_styles_29267c3827ca7262e2fc25a5_default from "../../_virtual/_lvy-styles_29267c3827ca7262e2fc25a5.js";
import _lvy_asset_1_default from "../../_virtual/_lvy-asset_1.js";
import _lvy_asset_3_default from "../../_virtual/_lvy-asset_3.js";
import _lvy_asset_2_default from "../../_virtual/_lvy-asset_2.js";
import React from "react";
import { LinkStyleSheet } from "jsxp";

// src/image/conponent/SystemStatus.tsx
const formatBytes = (bytes) => {
	if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
	const units = [
		"B",
		"KB",
		"MB",
		"GB",
		"TB",
		"PB"
	];
	const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
	return `${(bytes / 1024 ** index).toFixed(index >= 3 ? 1 : 0)} ${units[index]}`;
};
const formatDuration = (seconds) => {
	const value = Math.max(0, Math.floor(seconds));
	const days = Math.floor(value / 86400);
	const hours = Math.floor(value % 86400 / 3600);
	const minutes = Math.floor(value % 3600 / 60);
	const parts = [];
	if (days > 0) parts.push(`${days}天`);
	if (hours > 0 || days > 0) parts.push(`${hours}小时`);
	parts.push(`${minutes}分钟`);
	return parts.join(" ");
};
const clampPercent = (value) => Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
function ProgressBar({ value }) {
	const percent = clampPercent(value);
	return /* @__PURE__ */ React.createElement("div", { className: "h-2.5 overflow-hidden rounded-full bg-[#3d477c99]" }, /* @__PURE__ */ React.createElement("div", {
		className: "h-full rounded-full bg-gradient-to-r from-[#90CDFD] to-[#E7C8BF]",
		style: { width: `${percent}%` }
	}));
}
function Section({ title, children }) {
	return /* @__PURE__ */ React.createElement("section", { className: "rounded-xl border border-white/10 bg-[#7081d469] p-4 backdrop-blur-[2px]" }, /* @__PURE__ */ React.createElement("h2", { className: "mb-3 text-xl font-bold text-white" }, title), children);
}
function SystemStatus({ bot, status }) {
	return /* @__PURE__ */ React.createElement("html", null, /* @__PURE__ */ React.createElement("head", null, /* @__PURE__ */ React.createElement(LinkStyleSheet, { src: _lvy_styles_29267c3827ca7262e2fc25a5_default })), /* @__PURE__ */ React.createElement("body", {
		className: "m-0 min-h-screen text-[#e2e6f7]",
		style: {
			width: "900px",
			backgroundImage: `url(${_lvy_asset_1_default})`,
			backgroundSize: "100% auto",
			backgroundRepeat: "repeat-y"
		}
	}, /* @__PURE__ */ React.createElement("img", {
		src: _lvy_asset_3_default,
		className: "h-auto w-full",
		style: {
			maskImage: "linear-gradient(to bottom, black 0%, black 70%, transparent 100%)",
			WebkitMaskImage: "linear-gradient(to bottom, black 0%, black 70%, transparent 100%)"
		}
	}), /* @__PURE__ */ React.createElement("main", { className: "relative -mt-[63%] px-7 pb-8" }, /* @__PURE__ */ React.createElement("header", { className: "mb-7 flex min-h-[250px] items-center justify-end gap-5 pr-5 pt-5" }, /* @__PURE__ */ React.createElement("img", {
		src: bot.avatar || _lvy_asset_2_default,
		className: "h-24 w-24 rounded-full border-4 border-[#bac5f0] bg-[#7081d4] object-cover shadow-xl"
	}), /* @__PURE__ */ React.createElement("div", { className: "w-[390px]" }, /* @__PURE__ */ React.createElement("div", { className: "text-sm tracking-[0.35em] text-[#bac5f0]" }, "SYSTEM STATUS"), /* @__PURE__ */ React.createElement("h1", { className: "mt-1 text-4xl font-bold text-[#F5F0E2]" }, bot.nickname), /* @__PURE__ */ React.createElement("div", { className: "mt-3 inline-flex rounded-md border border-[#bac5f0] bg-[#b8c3f886] px-3 py-1 text-white" }, "当前设备运行状态"))), /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-2 gap-4" }, /* @__PURE__ */ React.createElement(Section, { title: "运行时间" }, /* @__PURE__ */ React.createElement("div", { className: "space-y-3" }, /* @__PURE__ */ React.createElement("div", { className: "rounded-xl bg-[#b8c3f869] p-3" }, /* @__PURE__ */ React.createElement("div", { className: "text-sm text-[#d5dcf4]" }, "机器人运行时间"), /* @__PURE__ */ React.createElement("div", { className: "mt-1 text-2xl font-bold text-white" }, formatDuration(status.botUptime))), /* @__PURE__ */ React.createElement("div", { className: "rounded-xl bg-[#b8c3f869] p-3" }, /* @__PURE__ */ React.createElement("div", { className: "text-sm text-[#d5dcf4]" }, "系统运行时间"), /* @__PURE__ */ React.createElement("div", { className: "mt-1 text-2xl font-bold text-white" }, formatDuration(status.systemUptime))))), /* @__PURE__ */ React.createElement(Section, { title: "内存使用情况" }, /* @__PURE__ */ React.createElement("div", { className: "rounded-xl bg-[#b8c3f869] p-3" }, /* @__PURE__ */ React.createElement("div", { className: "flex items-end justify-between" }, /* @__PURE__ */ React.createElement("span", { className: "text-3xl font-bold text-white" }, clampPercent(status.memory.use).toFixed(1), "%"), /* @__PURE__ */ React.createElement("span", { className: "text-sm text-[#d5dcf4]" }, formatBytes(status.memory.used), " /", " ", formatBytes(status.memory.total))), /* @__PURE__ */ React.createElement("div", { className: "mt-4" }, /* @__PURE__ */ React.createElement(ProgressBar, { value: status.memory.use })))), /* @__PURE__ */ React.createElement(Section, { title: "挂载盘符容量" }, /* @__PURE__ */ React.createElement("div", { className: "space-y-3" }, status.disks.length > 0 ? status.disks.map((disk) => /* @__PURE__ */ React.createElement("div", {
		key: `${disk.mount}-${disk.size}`,
		className: "rounded-xl bg-[#b8c3f869] p-3"
	}, /* @__PURE__ */ React.createElement("div", { className: "mb-2 flex justify-between gap-4" }, /* @__PURE__ */ React.createElement("span", { className: "font-bold text-white" }, disk.mount), /* @__PURE__ */ React.createElement("span", { className: "text-sm text-[#d5dcf4]" }, formatBytes(disk.used), " / ", formatBytes(disk.size), " ·", " ", clampPercent(disk.use).toFixed(1), "%")), /* @__PURE__ */ React.createElement(ProgressBar, { value: disk.use }))) : /* @__PURE__ */ React.createElement("div", { className: "rounded-xl bg-[#b8c3f869] p-3" }, "暂无可用数据"))), /* @__PURE__ */ React.createElement("div", { className: "space-y-4" }, /* @__PURE__ */ React.createElement(Section, { title: "累计流量" }, /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-2 gap-3" }, /* @__PURE__ */ React.createElement("div", { className: "rounded-xl bg-[#b8c3f869] p-3" }, /* @__PURE__ */ React.createElement("div", { className: "text-sm text-[#d5dcf4]" }, "接收"), /* @__PURE__ */ React.createElement("div", { className: "mt-1 text-2xl font-bold text-white" }, formatBytes(status.network.received))), /* @__PURE__ */ React.createElement("div", { className: "rounded-xl bg-[#b8c3f869] p-3" }, /* @__PURE__ */ React.createElement("div", { className: "text-sm text-[#d5dcf4]" }, "发送"), /* @__PURE__ */ React.createElement("div", { className: "mt-1 text-2xl font-bold text-white" }, formatBytes(status.network.sent)))), /* @__PURE__ */ React.createElement("div", { className: "mt-2 text-xs text-[#cbd3ef]" }, "当前活动网卡自系统启动以来的累计值")), status.gpus.length > 0 && /* @__PURE__ */ React.createElement(Section, { title: "GPU 使用情况" }, /* @__PURE__ */ React.createElement("div", { className: "space-y-3" }, status.gpus.map((gpu, index) => /* @__PURE__ */ React.createElement("div", {
		key: `${gpu.name}-${index}`,
		className: "rounded-xl bg-[#b8c3f869] p-3"
	}, /* @__PURE__ */ React.createElement("div", { className: "font-bold text-white" }, gpu.name), /* @__PURE__ */ React.createElement("div", { className: "mt-2 flex justify-between text-sm" }, /* @__PURE__ */ React.createElement("span", null, "使用率", " ", gpu.utilization === null ? "暂不可读" : `${gpu.utilization.toFixed(1)}%`), gpu.memoryTotal !== null && gpu.memoryTotal > 0 && /* @__PURE__ */ React.createElement("span", null, "显存", " ", formatBytes((gpu.memoryUsed ?? 0) * 1024 * 1024), " ", "/ ", formatBytes(gpu.memoryTotal * 1024 * 1024))), gpu.utilization !== null && /* @__PURE__ */ React.createElement("div", { className: "mt-2" }, /* @__PURE__ */ React.createElement(ProgressBar, { value: gpu.utilization }))))))), /* @__PURE__ */ React.createElement("div", { className: "col-span-2" }, /* @__PURE__ */ React.createElement(Section, { title: "系统信息" }, /* @__PURE__ */ React.createElement("div", { className: "grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl bg-[#b8c3f869] p-4" }, /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("span", { className: "text-[#cbd3ef]" }, "操作系统："), /* @__PURE__ */ React.createElement("span", { className: "text-white" }, status.system.os)), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("span", { className: "text-[#cbd3ef]" }, "主机名："), /* @__PURE__ */ React.createElement("span", { className: "text-white" }, status.system.host)), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("span", { className: "text-[#cbd3ef]" }, "设备："), /* @__PURE__ */ React.createElement("span", { className: "text-white" }, status.system.device)), /* @__PURE__ */ React.createElement("div", null, /* @__PURE__ */ React.createElement("span", { className: "text-[#cbd3ef]" }, "架构："), /* @__PURE__ */ React.createElement("span", { className: "text-white" }, status.system.arch)), /* @__PURE__ */ React.createElement("div", { className: "col-span-2" }, /* @__PURE__ */ React.createElement("span", { className: "text-[#cbd3ef]" }, "处理器："), /* @__PURE__ */ React.createElement("span", { className: "text-white" }, status.system.cpu)))))))));
}

export { SystemStatus as default };