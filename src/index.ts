import { reviewMemory } from './api/review-memory';
import { startMemory } from './local-memory';
import { redis } from './redis';
import commands from './routes/commands';
import middleware from './routes/middleware';
import { createPanelRouter } from './panel/server';
import { startScheduledAITaskScheduler } from './scheduler';
import { getRuntimeConfig } from './config/runtime';
import { xianyuGameAgentExpose } from './api/xianyu-game-agent';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export default defineChildren({
  register() {
    return {
      middlewareRouter: middleware,
      responseRouter: commands,
      koaRouter: createPanelRouter(),
      panelTitle: 'AI 聊天',
      expose: xianyuGameAgentExpose
    };
  },
  onCreated() {
    const runtimeConfig = getRuntimeConfig();
    mkdirSync(path.resolve(process.cwd(), 'public', 'knowledge'), {
      recursive: true
    });

    logger.info({
      message: '本地测试启动'
    });

    logger.info({
      message: '运行时模式',
      runtime_mode: runtimeConfig.runtime_mode,
      transport: runtimeConfig.transport,
      gscore_url: runtimeConfig.gscore_url ? '已配置' : '未配置'
    });
    redis.get('ai:list').catch(error => {
      logger.error({
        message: 'Redis连接失败, 大部分功能将无法使用',
        error: error.message
      });
    });
    void startMemory(redis, undefined, reviewMemory)
      .then(({ checked, failed }) => {
        logger.info({ message: 'Mem0 本地记忆同步完成', checked, failed });
      })
      .catch(error => {
        logger.error({ message: 'Mem0 初始化或迁移失败，保留 Redis 检索', error: error.message });
      });
    startScheduledAITaskScheduler();
  }
});
