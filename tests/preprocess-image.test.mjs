import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { preprocessImage } from '../lib/preprocess-image.js';

test('图片上传支持保留动图、只取首帧、拒绝动图', async () => {
  const gif = await sharp(Buffer.concat([Buffer.alloc(300), Buffer.alloc(300, 255)]), {
    raw: { width: 10, height: 20, channels: 3, pageHeight: 10 }
  }).gif().toBuffer();
  await assert.rejects(preprocessImage(gif, { animatedBehavior: 'error' }), /共 2 帧/);
  const result = await preprocessImage(gif, { animatedBehavior: 'keep', maxWidth: 5 });
  const meta = await sharp(result.buffer, { animated: true }).metadata();
  assert.deepEqual([meta.format, meta.width, meta.pageHeight, meta.pages], ['webp', 5, 5, 2]);
  for (const format of ['webp', 'png', 'jpeg']) {
    const frame = await preprocessImage(gif, { format });
    const image = await sharp(frame.buffer, { animated: true }).metadata();
    assert.deepEqual([image.format, image.width, image.height, frame.wasAnimated], [format, 10, 10, true]);
  }
});
