import assert from 'node:assert/strict';
import test from 'node:test';
import { Picture } from 'jsxp';
import React from 'react';
import sharp from 'sharp';
import Help from '../lib/image/conponent/help.js';
import AiConfig from '../lib/image/conponent/AiConfig.js';
import SystemStatus from '../lib/image/conponent/SystemStatus.js';
import { getHelpView, helpGroups, HELP_PAGE_SIZE } from '../lib/utils/help-menu.js';

test('帮助、配置和系统状态卡片使用 Shotium 输出可解码的 WebP', async t => {
  const picture = new Picture();
  t.after(() => picture.dispose());
  async function render(Component, props, width, scale = 1) {
    const component = React.createElement(Component, props);
    const bytes = await picture.screenshot({ component }, { shotium: { viewport: { width }, scale } });
    assert.equal(picture.getEngine(), 'shotium');
    const image = sharp(bytes);
    const info = await image.metadata();
    assert.equal(info.format, 'webp');
    assert.equal(info.width, Math.round(width * scale));
    assert.ok(info.height > 100);
    const { channels } = await image.resize(80).greyscale().stats();
    assert.ok(channels[0].max - channels[0].min > 20);
  }

  for (const scale of [0.8, 1, 1.2]) await render(Help, { view: getHelpView() }, 900, scale);
  for (const group of helpGroups) {
    for (let page = 1; page <= Math.ceil(group.items.length / HELP_PAGE_SIZE); page++) {
      const view = getHelpView(group.key + ' ' + page);
      assert.equal(view.kind, 'category');
      await render(Help, { view }, 900);
    }
  }
  await render(AiConfig, {
    switch: true, tools: true, model: 'test', currentAI: '本地测试', prompt: '测试提示词',
    aiList: ['本地测试'], skillList: [], toolList: {}, capiContextLimit: '128k'
  }, 800);
  await render(SystemStatus, {
    bot: { nickname: 'AIChat' },
    status: {
      botUptime: 3600, systemUptime: 7200, memory: { used: 1024, total: 2048, use: 50 },
      disks: [], gpus: [], network: { received: 1024, sent: 512 },
      system: { os: 'Linux', host: 'local', cpu: 'CPU', device: 'test', arch: 'arm64' }
    }
  }, 900);
});
