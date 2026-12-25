import { path } from '@/lib/node-io';

// 与存储层一致：PERSONABOT_DATA_ROOT 可把数据目录指到别处（测试时为临时目录）
export const GENERATED_MEDIA_DIR = path.join(
  process.env.PERSONABOT_DATA_ROOT?.trim() || process.cwd(),
  '.data',
  'generated-media'
);
