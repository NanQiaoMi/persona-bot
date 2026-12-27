import { expect, test } from '@playwright/test';
import { act, box, bubble, messages, ready, say, watchPage } from './helpers';

watchPage();

test('群聊：重新生成、改了重发，只留下最新的一轮', async ({ page, request }) => {
  // 每次用不同的名字：重复跑时才不会点进另一次建的同名群
  const name = `重来群${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const { group } = await (
    await request.post('/api/groups', { data: { name, memberSlugs: ['chen-ye', 'shen-zhi'] } })
  ).json();
  // 群友自己聊起来会插进这一轮后面，这里关掉
  await page.route('**/api/groups/*/ambient', (route) => route.fulfill({ json: { success: true, ok: false } }));
  // 新群的开场白与这里无关，跳过
  await page.route('**/api/chat/stream', (route) =>
    route.request().postDataJSON().kickoff ? route.fulfill({ contentType: 'text/event-stream', body: '' }) : route.continue()
  );
  await page.goto('/');
  await ready(page);
  // 开场还没结束时应用不发送，等它过去
  const opened = page.waitForResponse('**/api/chat/stream');
  await page.getByText(group.name, { exact: true }).first().click();
  await opened;
  await expect(box(page)).toBeEnabled();
  const idle = () => expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0, { timeout: 20_000 });

  await idle();

  const mine = messages(page).filter({ hasText: /^周末去哪/ });
  await say(page, '周末去哪');
  await expect(bubble(page, /第\d+次回答/).first()).toBeVisible();
  await idle();
  const old = (await bubble(page, /第\d+次回答/).allInnerTexts()).map((t) => t.match(/第\d+次回答/)![0]);

  const last = page.locator('.group\\/msg').filter({ has: page.getByRole('button', { name: '重新生成', exact: true, includeHidden: true }) });
  await act(page, last, '重新生成');
  await page.getByRole('button', { name: '重新生成这一轮' }).click();
  for (const text of old) await expect(bubble(page, new RegExp(`${text}(?!\\d)`))).toHaveCount(0);
  await expect(bubble(page, /第\d+次回答/).first()).toBeVisible();
  await idle();
  await expect(mine).toHaveCount(1);

  await act(page, mine, '修改后重发');
  await page.getByLabel('修改这句话').fill('下周去哪');
  await page.getByRole('button', { name: '重发', exact: true }).click();
  await expect(bubble(page, /第\d+次回答/).first()).toBeVisible();
  await idle();
  await expect(mine).toHaveCount(0);

  const { messages: saved } = await (await request.get(`/api/groups/${group.id}`)).json();
  const users = saved.filter((m: { role: string }) => m.role === 'user').map((m: { content: string }) => m.content);
  expect(users).toEqual(['下周去哪']);
  expect(JSON.stringify(saved)).not.toContain('周末去哪');
});
