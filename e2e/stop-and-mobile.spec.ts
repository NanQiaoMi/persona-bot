import { expect, test } from '@playwright/test';
import { box, bubble, chat, open, say, sendButton, stats, watchPage } from './helpers';

watchPage();

test('停止回复：模型真的停下，之后还能接着聊', async ({ page }) => {
  await open(page, 'chen-ye');
  const before = (await stats()).aborted;
  await say(page, '慢慢说个故事');
  // 等模型已经开始回答再停
  await expect(page.getByRole('button', { name: '停止回复' })).toBeVisible();
  await page.waitForTimeout(1000);
  expect((await stats()).aborted).toBe(before);
  await page.getByRole('button', { name: '停止回复' }).click();
  await expect.poll(async () => (await stats()).aborted).toBe(before + 1);
  await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
  await expect(bubble(page, '慢慢说个故事')).toHaveCount(1);
  await chat(page, '那说点别的');
});

test.describe('手机宽度', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('能发消息、换聊天，页面不会左右晃', async ({ page }) => {
    const fits = async () => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), '页面超出屏幕宽度').toBeLessThanOrEqual(0);
      const at = (await box(page).boundingBox())!;
      expect(at.x).toBeGreaterThanOrEqual(0);
      expect(at.x + at.width).toBeLessThanOrEqual(390);
      expect(at.y + at.height).toBeLessThanOrEqual(844);
    };
    await open(page, 'chen-ye');
    await expect(page.getByRole('button', { name: '展开侧边栏' })).toBeVisible();
    await box(page).fill('手机上发的');
    await sendButton(page).tap();
    await expect(bubble(page, /次回答.*手机上发的/)).toBeVisible();
    await fits();

    await page.getByRole('button', { name: '展开侧边栏' }).tap();
    await page.getByRole('button', { name: /^沈知意/ }).first().tap();
    await expect(page.getByPlaceholder('给 沈知意 发消息')).toBeVisible();
    // 选好聊天后侧栏自己收起，不挡着
    await expect(page.getByRole('button', { name: '展开侧边栏' })).toBeVisible();
    await fits();
  });
});
