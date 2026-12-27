import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { act, box, bubble, chat, open, ready, sendButton, watchPage } from './helpers';

watchPage();

test('收藏：列表里看得到，点一下回到原处，也能取消', async ({ page }) => {
  await open(page, 'xia-you');
  await chat(page, '这句要收藏');
  await act(page, bubble(page, /次回答.*这句要收藏/), '收藏');
  await expect(page.getByRole('img', { name: '已收藏' })).toHaveCount(1);

  await page.getByRole('button', { name: /^鹿汐/ }).first().click();
  await expect(page.getByPlaceholder('给 鹿汐 发消息')).toBeVisible();
  const openFavorites = async () => {
    await page.getByTitle('个人菜单', { exact: false }).click();
    await page.getByRole('button', { name: '收藏的消息' }).click();
  };
  const list = page.getByRole('dialog', { name: '收藏的消息' });
  await openFavorites();
  await list.getByRole('button', { name: /次回答.*这句要收藏/ }).click();
  await expect(list).toHaveCount(0);
  await expect(page.getByPlaceholder('给 夏柚 发消息')).toBeVisible();

  await page.reload();
  await ready(page);
  await openFavorites();
  await list.getByRole('button', { name: '取消收藏' }).click();
  await expect(list.getByText('还没有收藏')).toBeVisible();
});

test('发照片：TA 看得到图，刷新后照片还在', async ({ page }) => {
  await open(page, 'xia-you');
  const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#c33' } }).jpeg().toBuffer();
  await page.locator('input[type=file][accept="image/*"]').first().setInputFiles({ name: 'a.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(page.getByText('已附带图片')).toBeVisible();
  await box(page).fill('看我拍的');
  await sendButton(page).click();
  await expect(bubble(page, /看到图了.*看我拍的/)).toBeVisible();
  await page.reload();
  const img = page.getByAltText('用户上传图片');
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
});

test('记忆看得到出处，点一下回到那句聊天', async ({ page }) => {
  const said = '我下个月搬去成都，工作都谈好了';
  await open(page, 'xia-you');
  await chat(page, said);
  await page.reload();
  await ready(page);
  await page.getByTitle('点击滑出/收起角色灵魂状态舱').click();
  await page.getByRole('button', { name: '资料库', exact: true }).click();
  await page.getByRole('tab', { name: '记忆' }).click();
  const item = page.getByRole('listitem').filter({ hasText: `你说过：「${said}」` });
  await item.getByRole('button', { name: '看原话' }).click();
  const history = page.getByRole('dialog', { name: '聊天记录' });
  await expect(history.getByText(said, { exact: true })).toBeInViewport();
});

test('相处回顾：看得到这个月的统计，TA 能写一句，点收藏回到原处', async ({ page }) => {
  await open(page, 'xia-you');
  await chat(page, '回顾里要有这句');
  await act(page, bubble(page, /次回答.*回顾里要有这句/), '收藏');
  await expect(page.getByRole('img', { name: '已收藏' }).first()).toBeVisible();
  const panel = page.getByRole('dialog', { name: '相处回顾' });
  const show = async () => {
    await page.getByTitle('个人菜单', { exact: false }).click();
    await page.getByRole('button', { name: '相处回顾' }).click();
  };
  await show();
  await expect(panel.getByLabel('和谁的回顾')).toHaveValue('xia-you');
  await expect(panel.getByText(/聊了 \d+ 天/)).toBeVisible();
  await panel.getByRole('button', { name: '让 TA 写一句' }).click();
  await expect(panel.getByText('这个月你来得挺勤')).toBeVisible();

  await page.reload();
  await ready(page);
  await show();
  await expect(panel.getByText('这个月你来得挺勤')).toBeVisible();
  await panel.getByRole('button', { name: /次回答.*回顾里要有这句/ }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: '聊天记录' }).getByText(/次回答.*回顾里要有这句/)).toBeInViewport();
});
