import { chromium } from 'playwright-core';

async function grade() {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(2000);
    const input = page.getByLabel('Name');
    const submit = page.getByRole('button', { name: 'Join' });
    async function check(id, name, expected) {
      try {
        await input.fill(name);
        await submit.click();
        await page.getByText(expected, { exact: true }).waitFor();
        if (
          (await submit.isDisabled()) ||
          (name === 'Offline' && (await input.inputValue()) !== name)
        ) {
          throw new Error();
        }
        console.log('ok', id);
      } catch {
        console.log('not ok', id);
      }
    }
    await page.goto('http://127.0.0.1:4173/');
    await check('success', 'Riya', 'Welcome, Riya');
    await check('failure', 'Offline', 'Save failed');
    await check('retry', 'Asha', 'Welcome, Asha');
  } finally {
    await browser.close();
  }
}
await grade();
