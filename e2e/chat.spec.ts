import { expect, test } from '@playwright/test';
import { act, bubble, chat, messages, open, watchPage } from './helpers';

watchPage();

test('发消息，刷新后还在；切换聊天不串', async ({ page }) => {
  await open(page, 'lu-xi');
  await chat(page, '今天吃了面');
  await page.reload();
  await expect(bubble(page, /次回答.*今天吃了面/)).toBeVisible();

  await page.getByRole('button', { name: /^夏柚/ }).first().click();
  await expect(page.getByPlaceholder('给 夏柚 发消息')).toBeVisible();
  await expect(bubble(page, '今天吃了面')).toHaveCount(0);
  await page.getByRole('button', { name: /^鹿汐/ }).first().click();
  await expect(bubble(page, /次回答.*今天吃了面/)).toBeVisible();
});

test('重新生成、改了重发：只留下最新的一份', async ({ page }) => {
  await open(page, 'shen-zhi');
  await chat(page, '周末去哪');
  const reply = bubble(page, /次回答.*周末去哪/);
  const first = (await reply.innerText()).match(/第\d+次回答/)![0];

  await act(page, reply, '重新生成');
  await page.getByRole('button', { name: '还用现在的语气' }).click();
  await expect(bubble(page, first)).toHaveCount(0);
  await expect(reply).toHaveCount(1);

  await act(page, messages(page).filter({ hasText: '周末去哪' }).first(), '修改后重发');
  await page.getByLabel('修改这句话').fill('下周去哪');
  await page.getByRole('button', { name: '重发', exact: true }).click();
  await expect(bubble(page, /次回答.*下周去哪/)).toBeVisible();
  await expect(bubble(page, '周末去哪')).toHaveCount(0);
  await page.reload();
  await expect(bubble(page, /次回答.*下周去哪/)).toBeVisible();
  await expect(bubble(page, '周末去哪')).toHaveCount(0);
});
