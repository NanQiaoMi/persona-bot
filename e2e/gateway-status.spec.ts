import { expect, test } from '@playwright/test';
import { open, watchPage } from './helpers';

watchPage();

test('网关没开时说清楚；开好后回到页面，状态自己更新', async ({ page }) => {
  let on = false;
  await page.route('**/api/settings/test-gateway', (route) =>
    route.fulfill({ json: { success: true, reachable: on, authStatus: on ? 'ok' : 'offline', message: '' } })
  );
  await open(page, 'lu-xi');
  const entry = page.getByRole('button', { name: /配置端口/ });
  await expect(entry).toContainText('连不上');
  on = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(entry).toContainText('已连接');
});
