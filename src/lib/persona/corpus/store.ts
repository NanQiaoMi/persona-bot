import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { storageRepo } from '@/lib/storage/repository';
import type { PersonaCorpus } from './types';

/**
 * 语料包读写：exes/{slug}/corpus.json，只存本机。
 * 注意：这里的内容是用户的原始聊天，绝不能打进日志或发往任何外部服务（蒸馏时发给用户自己配置的模型除外）。
 */

export async function saveCorpus(slug: string, corpus: PersonaCorpus): Promise<void> {
  const file = storageRepo.getCorpusPath(slug);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(corpus), 'utf-8');
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function loadCorpus(slug: string): Promise<PersonaCorpus | null> {
  try {
    const raw = await fs.readFile(storageRepo.getCorpusPath(slug), 'utf-8');
    const parsed = JSON.parse(raw) as PersonaCorpus;
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.targetLines)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** 删除本地原始语料（不影响已蒸馏出的人设）；返回是否确实删掉了文件 */
export async function deleteCorpus(slug: string): Promise<boolean> {
  try {
    await fs.unlink(storageRepo.getCorpusPath(slug));
    return true;
  } catch {
    return false;
  }
}
