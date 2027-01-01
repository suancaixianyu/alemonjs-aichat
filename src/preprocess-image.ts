import Vips from 'wasm-vips';
import type { ImageProcessOptions } from './s3';

let runtime: ReturnType<typeof Vips> | undefined;

/**
 * 预处理图片：转换格式、压缩、处理动图
 * @param buffer 原始图片buffer
 * @param options 处理选项
 * @returns 处理后的buffer和新的contentType
 */
export const preprocessImage = async (
  buffer: Buffer,
  options: ImageProcessOptions = {}
): Promise<{
  buffer: Buffer;
  contentType: string;
  format: string;
  wasAnimated: boolean;
}> => {
  const {
    maxWidth = 1920,
    maxHeight = 1080,
    quality = 80,
    format = 'webp',
    animatedBehavior = 'first-frame' // 默认取第一帧
  } = options;

  runtime ??= Vips().then(vips => {
    vips.concurrency(2);
    return vips;
  });
  const vips = await runtime;
  const first = vips.Image.newFromBuffer(buffer);
  let frames: Vips.Image | undefined;
  let resized: Vips.Image | undefined;
  try {
    const count = first.getTypeof('n-pages') ? first.getInt('n-pages') : 1;
    const animated = count > 1;
    if (animated && animatedBehavior === 'error') throw new Error(`不支持上传动画图片 (共 ${count} 帧)`);
    const keep = animated && animatedBehavior === 'keep';
    if (first.width * first.height * (keep ? count : 1) > 16383 * 16383) throw new Error('图片像素过多');
    if (keep) frames = vips.Image.newFromBuffer(buffer, 'n=-1');
    const scale = Math.min(1, maxWidth / first.width, maxHeight / first.height);
    if (scale < 1) {
      // 动图按整帧高度缩放，避免多帧拼接后出现累积取整误差。
      const height = Math.max(1, Math.round(first.height * scale));
      resized = (frames ?? first).resize(scale, { vscale: height / first.height });
      if (keep) resized.setInt('page-height', height);
    }
    const output = resized ?? frames ?? first;
    const bytes =
      format === 'png'
        ? output.writeToBuffer('.png', { keep: 'none', compression: 9, palette: true, Q: quality })
        : output.writeToBuffer('.' + format, { keep: 'none', Q: quality });
    return { buffer: Buffer.from(bytes), contentType: 'image/' + format, format, wasAnimated: animated };
  } finally {
    resized?.delete();
    frames?.delete();
    first.delete();
  }
};
