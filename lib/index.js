import { reviewMemory } from "./api/review-memory.js";
import { startMemory } from "./local-memory.js";
import { redis } from "./redis.js";
import commands_default from "./routes/commands.js";
import middleware_default from "./routes/middleware.js";
import { createPanelRouter } from "./panel/server.js";
import { startScheduledAITaskScheduler } from "./scheduler.js";
import { getRuntimeConfig } from "./config/runtime.js";
import { xianyuGameAgentExpose } from "./api/xianyu-game-agent.js";
import path from "node:path";
import { mkdirSync } from "node:fs";

// src/index.ts
var src_default = defineChildren({
	register() {
		return {
			middlewareRouter: middleware_default,
			responseRouter: commands_default,
			koaRouter: createPanelRouter(),
			panelTitle: "AI 聊天",
			expose: xianyuGameAgentExpose
		};
	},
	onCreated() {
		const runtimeConfig = getRuntimeConfig();
		mkdirSync(path.resolve(process.cwd(), "public", "knowledge"), { recursive: true });
		logger.info({ message: "本地测试启动" });
		logger.info({
			message: "运行时模式",
			runtime_mode: runtimeConfig.runtime_mode,
			transport: runtimeConfig.transport,
			gscore_url: runtimeConfig.gscore_url ? "已配置" : "未配置"
		});
		redis.get("ai:list").catch((error) => {
			logger.error({
				message: "Redis连接失败, 大部分功能将无法使用",
				error: error.message
			});
		});
		startMemory(redis, void 0, reviewMemory).then(({ checked, failed }) => {
			logger.info({
				message: "Mem0 本地记忆同步完成",
				checked,
				failed
			});
		}).catch((error) => {
			logger.error({
				message: "Mem0 初始化或迁移失败，保留 Redis 检索",
				error: error.message
			});
		});
		startScheduledAITaskScheduler();
	}
});

export { src_default as default };