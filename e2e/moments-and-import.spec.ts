import { expect, test } from '@playwright/test';
import { bubble, chat, open, ready, watchPage } from './helpers';

watchPage();

test('我的朋友圈：选谁能看，刷新后还在，能删掉', async ({ page }) => {
  await open(page, 'shen-zhi');
  const panel = page.getByRole('dialog', { name: '我的朋友圈' });
  const show = async () => {
    await page.getByTitle('个人菜单', { exact: false }).click();
    await page.getByRole('button', { name: '我的朋友圈' }).click();
  };
  await show();
  await panel.getByLabel('朋友圈内容').fill('傍晚的云很好看');
  await panel.getByLabel('只给选中的人看').check();
  // 还没选人时不能发，免得发成所有人可见
  await expect(panel.getByRole('button', { name: '发表' })).toBeDisabled();
  await panel.getByLabel('沈知意').check();
  await panel.getByRole('button', { name: '发表' }).click();
  await expect(panel.getByText('傍晚的云很好看')).toBeVisible();

  await page.reload();
  await ready(page);
  await show();
  const post = panel.getByRole('listitem').filter({ hasText: '傍晚的云很好看' });
  await expect(post.getByText('仅 沈知意 可见')).toBeVisible();
  await post.getByRole('button', { name: '删除' }).click();
  await post.getByRole('button', { name: '确认删除' }).click();
  await expect(post).toHaveCount(0);
  await page.reload();
  await ready(page);
  await show();
  await expect(panel.getByText('还没发过')).toBeVisible();
});

test('导入聊天记录：认出双方，做成角色后能直接聊', async ({ page }) => {
  const lines = Array.from({ length: 24 }, (_, i) => {
    const at = `2024-03-01 10:${String(i).padStart(2, '0')}:00`;
    return i % 2 ? `${at} 小明\n第${i}句，周末去看展吗` : `${at} 阿紫\n第${i}句，去呀，记得带伞`;
  });
  await page.goto('/create');
  await page.getByRole('button', { name: '导入微信 / 聊天记录深度蒸馏' }).click();
  await page.locator('input[type=file]').setInputFiles({ name: '聊天.txt', mimeType: 'text/plain', buffer: Buffer.from(lines.join('\n\n')) });
  await page.getByRole('button', { name: /下一步/ }).click();
  await expect(page.getByText(/共解析\s*24\s*条消息/)).toBeVisible();

  const row = (name: string) => page.getByText(name, { exact: true }).locator('xpath=../..');
  await row('阿紫').getByRole('button', { name: /TA$/ }).click();
  await row('小明').getByRole('button', { name: /我$/ }).click();
  await page.getByRole('button', { name: '开始蒸馏人物灵魂' }).click();
  await expect(page.getByText('共读取 24 条消息，提取了 12 条 TA 的发言')).toBeVisible();
  await page.getByRole('button', { name: '开始与「阿紫」聊天' }).click();
  await expect(page.getByPlaceholder('给 阿紫 发消息')).toBeVisible();
  // 名字是中文的角色，网址里会被编码：直接打开、刷新也要认得
  await page.reload();
  await ready(page);
  await expect(page.getByPlaceholder('给 阿紫 发消息')).toBeVisible();
  await chat(page, '还记得看展吗');
  await page.reload();
  await expect(bubble(page, /次回答.*还记得看展吗/)).toBeVisible();
});
