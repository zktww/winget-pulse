import assert from 'node:assert/strict';

export async function searchChecks(page) {
  const original = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 760 });
  await page.getByRole('button', { name: /搜软件名/ }).click();
  const dialog = page.getByRole('dialog');
  const input = dialog.locator('input');
  await input.fill('python 3.12');
  await dialog.getByText('Python.Python.3.12', { exact: true }).waitFor();
  const copy = dialog.getByRole('button', { name: '复制命令', exact: true }).first();
  const preview = await copy.getAttribute('title');
  assert.match(preview, /^winget install -e --id Python\.Python\.3\.12 --source winget -v 3\.12\./);
  await copy.click();
  await page.waitForFunction(command => window.copied === command, preview);
  await dialog.getByRole('button', { name: '+ 装机单' }).first().click();
  await dialog.getByRole('button', { name: '✓ 已选' }).first().waitFor();
  assert.equal(await input.evaluate(el => document.activeElement === el && el.selectionEnd === el.value.length && el.selectionStart === 0), true);
  await page.keyboard.type('node lts');
  await dialog.getByText('OpenJS.NodeJS.LTS', { exact: true }).waitFor();
  assert.ok(await dialog.evaluate(el => [...el.querySelectorAll('button')].every(btn =>
    btn.getBoundingClientRect().left >= 0 && btn.getBoundingClientRect().right <= innerWidth
  )), 'Search controls overflow the viewport');
  await dialog.getByRole('button', { name: '+ 装机单' }).first().click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('wp-pack:v2')));
  assert.ok(saved.includes('Git.Git'));
  assert.deepEqual(saved.slice(-2), ['Python.Python.3.12', 'OpenJS.NodeJS.LTS']);

  await input.fill('firefox');
  await dialog.getByText('Mozilla.Firefox.zh-CN', { exact: true }).waitFor();
  await input.press('ArrowDown');
  await input.press('Enter');
  await page.waitForURL(url => url.pathname === '/p/Mozilla.Firefox');
  await dialog.waitFor({ state: 'hidden' });
  if (original) await page.setViewportSize(original);
}
