import fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renameFile } from '@/lib/node-io';

const busy = (code: string) => Object.assign(new Error(code), { code });
const platform = (value: string) => vi.spyOn(process, 'platform', 'get').mockReturnValue(value as NodeJS.Platform);

afterEach(() => vi.restoreAllMocks());

describe('改名时文件被占用', () => {
  it('Windows 上稍等再试，放开后成功', async () => {
    platform('win32');
    const rename = vi.spyOn(fs, 'rename').mockRejectedValueOnce(busy('EPERM')).mockRejectedValueOnce(busy('EBUSY')).mockResolvedValue();
    await renameFile('a', 'b');
    expect(rename).toHaveBeenCalledTimes(3);
  });

  it('一直被占着时最后照实报错，不会无限等', async () => {
    platform('win32');
    const rename = vi.spyOn(fs, 'rename').mockRejectedValue(busy('EPERM'));
    await expect(renameFile('a', 'b')).rejects.toThrow('EPERM');
    expect(rename.mock.calls.length).toBeLessThan(20);
  });

  it('其他错误、其他系统都立即报错', async () => {
    const rename = vi.spyOn(fs, 'rename').mockRejectedValue(busy('ENOSPC'));
    platform('win32');
    await expect(renameFile('a', 'b')).rejects.toThrow('ENOSPC');
    rename.mockRejectedValue(busy('EPERM'));
    platform('linux');
    await expect(renameFile('a', 'b')).rejects.toThrow('EPERM');
    expect(rename).toHaveBeenCalledTimes(2);
  });
});
