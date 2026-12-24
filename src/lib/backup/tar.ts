/**
 * 备份用的最小 tar 读写：只支持普通文件，系统自带的解压工具也能打开。
 * 读取时遇到软链接、目录、设备等其他类型一律拒绝，不会按它们去动磁盘。
 */
const BLOCK = 512;

export class BackupFormatError extends Error {
  constructor(message = '备份文件损坏或不完整') {
    super(message);
    this.name = 'BackupFormatError';
  }
}

function header(name: string, size: number, type: '0' | 'x'): Buffer {
  const h = Buffer.alloc(BLOCK);
  h.write(name, 0, 100, 'utf-8');
  h.write('0000644\0', 100);
  h.write('0000000\0', 108);
  h.write('0000000\0', 116);
  h.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  h.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136);
  h.write('        ', 148);
  h.write(type, 156);
  h.write('ustar\0', 257);
  h.write('00', 263);
  h.write(`${h.reduce((a, b) => a + b, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return h;
}

const padding = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK);

export function tarEntry(name: string, data: Buffer): Buffer {
  const parts: Buffer[] = [];
  if (Buffer.byteLength(name) > 100) {
    // 名字太长（中文角色名很容易超）：按 pax 标准另写一条长文件名
    const field = ` path=${name}\n`;
    let length = Buffer.byteLength(field);
    length += String(length + String(length).length).length;
    const record = Buffer.from(`${length}${field}`);
    parts.push(header('pax-header', record.length, 'x'), record, padding(record.length));
    name = 'long-name';
  }
  parts.push(header(name, data.length, '0'), data, padding(data.length));
  return Buffer.concat(parts);
}

export const TAR_END = Buffer.alloc(BLOCK * 2);

export interface TarLimits {
  maxFileBytes: number;
  maxTotalBytes: number;
  maxFiles: number;
}

/** 逐个读出文件。每个文件整个放进内存，所以有大小上限；总量上限防解压炸弹 */
export async function* readTar(
  source: AsyncIterable<Buffer>,
  limits: TarLimits
): AsyncGenerator<{ name: string; data: Buffer }> {
  const it = source[Symbol.asyncIterator]();
  let chunks: Buffer[] = [];
  let buffered = 0;
  let total = 0;
  const read = async (n: number): Promise<Buffer> => {
    while (buffered < n) {
      const next = await it.next();
      if (next.done) throw new BackupFormatError();
      total += next.value.length;
      if (total > limits.maxTotalBytes) throw new BackupFormatError('备份内容过大，超出可恢复的上限');
      chunks.push(next.value);
      buffered += next.value.length;
    }
    const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    chunks = [all.subarray(n)];
    buffered = all.length - n;
    return all.subarray(0, n);
  };
  const octal = (b: Buffer): number => {
    const text = b.toString('latin1').replace(/[\0 ]+$/, '').trim();
    if (!/^[0-7]+$/.test(text)) throw new BackupFormatError();
    return parseInt(text, 8);
  };

  try {
    let files = 0;
    let longName: string | null = null;
    for (;;) {
      const h = Buffer.from(await read(BLOCK));
      if (h.every((b) => b === 0)) return;
      const expected = octal(h.subarray(148, 156));
      h.fill(0x20, 148, 156);
      if (h.reduce((a, b) => a + b, 0) !== expected) throw new BackupFormatError();
      const size = octal(h.subarray(124, 136));
      if (size > limits.maxFileBytes) throw new BackupFormatError('备份里有过大的文件');
      const type = String.fromCharCode(h[156]);
      if (type !== '0' && type !== 'x') throw new BackupFormatError('备份里有不支持的文件类型');
      const data = Buffer.from(await read(size));
      await read((BLOCK - (size % BLOCK)) % BLOCK);
      if (type === 'x') {
        const match = /^\d+ path=([^\n]+)\n$/.exec(data.toString('utf-8'));
        if (!match) throw new BackupFormatError();
        longName = match[1];
        continue;
      }
      files += 1;
      if (files > limits.maxFiles) throw new BackupFormatError('备份里的文件过多');
      yield { name: longName ?? h.subarray(0, 100).toString('utf-8').replace(/\0.*$/s, ''), data };
      longName = null;
    }
  } finally {
    await it.return?.();
  }
}
