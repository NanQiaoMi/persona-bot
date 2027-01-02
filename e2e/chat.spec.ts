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

test('改到一半：TA 发来消息、刷新页面，改的字都还在', async ({ page }) => {
  let sent: unknown[] = [];
  await page.route('**/api/proactive/dates', (route) => route.fulfill({ json: { success: true, sent } }));
  await open(page, 'shen-zhi');
  await chat(page, '明天去爬山');

  const mine = messages(page).filter({ hasText: /^明天去爬山/ });
  const input = page.getByLabel('修改这句话');
  await act(page, mine, '修改后重发');
  await input.fill('明天去爬');
  await input.pressSequentially('香山');

  // TA 到点来提醒：页面重新读一次聊天记录
  sent = [{ slug: 'shen-zhi', name: '沈知意', kind: 'reminder', message: { id: 'r1', role: 'assistant', content: '该出门了', timestamp: new Date().toISOString() } }];
  const reloaded = page.waitForResponse('**/api/conversations?slug=shen-zhi*');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await reloaded;
  sent = [];
  // 光标也留在原处，接着打就行
  await page.waitForTimeout(500);
  await page.keyboard.type('，早点出门');
  await expect(input).toHaveValue('明天去爬香山，早点出门');

  // 刷新后正赶上 TA 在说话：框不收起来，只是先不能发
  let inflight = true;
  await page.route('**/api/chat/inflight*', (route) => route.fulfill({ json: { success: true, inflight, label: '沈知意' } }));
  await page.reload();
  await expect(input).toHaveValue('明天去爬香山，早点出门');
  const resend = page.getByRole('button', { name: '重发', exact: true });
  await expect(page.getByText('沈知意 正在输入')).toBeVisible();
  await expect(resend).toBeDisabled();
  // 打开就停在最底下，看得到这个框
  await expect(resend).toBeInViewport({ ratio: 1 });
  await expect(page.getByText('回到最新消息')).toHaveCount(0);
  inflight = false;
  await expect(resend).toBeEnabled();
  await expect(input).toHaveValue('明天去爬香山，早点出门');

  // 取消就是不改了，不再带出来
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await page.reload();
  await expect(bubble(page, /次回答.*明天去爬山/)).toBeVisible();
  await expect(input).toHaveCount(0);
});
