import { randomUUID } from 'crypto';
import path from 'path';

// 每个测试文件用自己的数据目录：测试文件并行运行，共用目录时一个文件写入的设置或聊天记录会让别的文件随机失败。
// 目录建在本次运行的总目录下，由 isolated-data-root.ts 在全部跑完后统一删除。
const runRoot = process.env.PERSONABOT_DATA_ROOT;
if (!runRoot) throw new Error('PERSONABOT_DATA_ROOT 未设置，拒绝在真实数据上运行测试');
process.env.PERSONABOT_DATA_ROOT = path.join(runRoot, randomUUID());
