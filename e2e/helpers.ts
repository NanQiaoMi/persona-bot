import { expect, test, type Locator, type Page } from '@playwright/test';
import { GATEWAY_URL } from './ports.mjs';

/** 各个检查共用的操作。每个文件开头调用 watchPage()，检查页面不报错、应用不访问外网 */
const pageErrors: string[] = [];
export const stats = async () => (await fetch(`${GATEWAY_URL}/stats`)).json() as Promise<{
  blocked: string[];
  aborted: number;
  last: { model: string; key: string } | null;
}>;

export const box = (page: Page) => page.getByPlaceholder(/^给 .+ 发消息/);
export const messages = (page: Page) => page.locator('.group\\/msg');
/** 一条消息气泡（不含左侧列表里的预览） */
export const bubble = (page: Page, text: string | RegExp) => messages(page).filter({ hasText: text });
export const sendButton = (page: Page) => page.getByRole('button', { name: '发送消息' });

/** 启动画面退场后才算能用：在那之前聊天记录还没载入，应用有意不发送 */
export async function ready(page: Page) {
  await expect(page.locator('html[data-splash-phase]')).toHaveCount(0);
  await expect(box(page)).toBeEnabled();
}

export async function open(page: Page, slug: string) {
  await page.goto(`/chat/${slug}`);
  await ready(page);
}

export async function say(page: Page, text: string) {
  await box(page).fill(text);
  await box(page).press('Enter');
}

/** 发一句，等 TA 答完（输入框可以再用） */
export async function chat(page: Page, text: string) {
  await say(page, text);
  await expect(bubble(page, new RegExp(`次回答.*${text}`))).toBeVisible();
  await expect(page.getByRole('button', { name: '停止回复' })).toHaveCount(0);
}

export async function act(page: Page, target: Locator, name: string) {
  await target.hover();
  await target.getByRole('button', { name, exact: true }).click();
}

export function watchPage() {
  test.beforeEach(async ({ page }) => {
    pageErrors.length = 0;
    page.on('pageerror', (err) => pageErrors.push(err.message));
    // TA 随机来找你会插进聊天里，这里关掉
    await page.route('**/api/proactive/**', (route) => route.fulfill({ json: { success: true, sent: [] } }));
  });

  test.afterEach(async () => {
    expect(pageErrors, '页面脚本报错').toEqual([]);
    expect((await stats()).blocked, '应用访问了模拟网关以外的地址').toEqual([]);
  });
}
