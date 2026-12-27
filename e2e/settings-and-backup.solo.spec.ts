import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { bubble, chat, messages, open, ready, stats, watchPage } from './helpers';

/**
 * 会动到所有角色共用的数据（设置、整体恢复），所以等其他检查都跑完再单独跑：
 * 有别的聊天正在回复时，应用不允许恢复备份。
 */
watchPage();

async function openSettings(page: Page) {
  await page.getByTitle('个人菜单', { exact: false }).click();
  await page.getByRole('button', { name: '设置与模型密钥舱' }).click();
  await expect(page.getByRole('button', { name: '保存配置' })).toBeVisible();
}

/** 恢复和撤回之后整页会重新加载 */
async function reloaded(page: Page, act: () => Promise<void>) {
  await Promise.all([page.waitForEvent('load'), act()]);
  await ready(page);
}

test('设置：改模型、填密钥，保存后生效，密钥不会再显示出来', async ({ page, request }) => {
  const secret = 'sk-e2e-not-a-real-key-123456';
  await open(page, 'chen-ye');
  await openSettings(page);
  const model = page.getByPlaceholder('gpt-5.6 / gpt-6 / auto');
  await expect(model).toHaveValue('mock');
  await model.fill('mock-2');
  await page.getByPlaceholder(/调用密钥（可留空/).fill(secret);
  await page.getByRole('button', { name: '保存配置' }).click();
  await expect(page.getByText('✓ 配置已保存并实时生效')).toBeVisible();

  await page.reload();
  await ready(page);
  await chat(page, '换了模型');
  expect((await stats()).last).toEqual({ model: 'mock-2', key: `Bearer ${secret}` });

  await openSettings(page);
  await expect(model).toHaveValue('mock-2');
  await expect(page.getByPlaceholder(/留空保存将保留现有密钥/).first()).toHaveValue('');
  expect(await (await request.get('/api/settings')).text()).not.toContain(secret);
  // 密钥留空再保存：原来的还在用
  await model.fill('mock');
  await page.getByRole('button', { name: '保存配置' }).click();
  await expect(page.getByText('✓ 配置已保存并实时生效')).toBeVisible();
  await page.reload();
  await ready(page);
  await chat(page, '又换回来');
  expect((await stats()).last).toEqual({ model: 'mock', key: `Bearer ${secret}` });
});

test('备份：下载、恢复到当时、再撤回，聊天都对得上', async ({ page }) => {
  await open(page, 'lu-xi');
  await chat(page, '备份之前说的');
  await openSettings(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: '下载备份' }).click()]);
  const file = await download.path();
  await page.reload();
  await ready(page);
  await chat(page, '备份之后说的');

  const before = messages(page).filter({ hasText: /^备份之前说的/ });
  const after = messages(page).filter({ hasText: /^备份之后说的/ });
  const confirm = page.getByRole('alertdialog');
  await openSettings(page);
  await page.getByLabel('选择备份文件').setInputFiles({ name: 'backup.tar.gz', mimeType: 'application/gzip', buffer: await readFile(file) });
  await expect(page.getByText(/替换：\d+ 条 → \d+ 条/).first()).toBeVisible();
  await page.getByRole('button', { name: '恢复', exact: true }).click();
  await reloaded(page, () => confirm.getByRole('button', { name: '恢复', exact: true }).click());
  await expect(before).toHaveCount(1);
  await expect(bubble(page, '备份之后说的')).toHaveCount(0);

  await openSettings(page);
  await page.getByRole('button', { name: '换回', exact: true }).first().click();
  await reloaded(page, () => confirm.getByRole('button', { name: '换回', exact: true }).click());
  await expect(before).toHaveCount(1);
  await expect(after).toHaveCount(1);
});
