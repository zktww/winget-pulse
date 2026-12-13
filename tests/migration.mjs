import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = packages => JSON.stringify({ Sources: [{
  SourceDetails: { Name: 'winget', Identifier: 'Microsoft.Winget.Source_8wekyb3d8bbwe' },
  Packages: packages.map(([PackageIdentifier, Version]) => ({ PackageIdentifier, Version }))
}] });

export async function migrationChecks(page) {
  const oldFile = source([['Test.Editor', '2.1'], ['Test.Shell', '3'], ['Test.Absent', '1'], ['Test.Skip', '42']]);
  const ordinaryPack = () => page.evaluate(() => localStorage.getItem('wp-pack:v2'));
  const saved = await ordinaryPack();
  const requests = [];
  const collect = request => requests.push(request.url());
  page.on('request', collect);
  try {
    await page.getByRole('button', { name: /导入 JSON/ }).click();
    await page.locator('textarea').fill(oldFile);
    await page.getByRole('button', { name: '解析并导入' }).click();
    await page.getByRole('button', { name: '保存到换机助手' }).click();
    const panel = page.locator('section').filter({ has: page.getByRole('button', { name: /换机助手/ }) }).last();
    await panel.getByLabel('Test.Shell').selectOption('latest');
    await panel.getByLabel('Test.Skip').selectOption('skip');
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: /下载还原 JSON/ }).click();
    const result = await download;
    const file = JSON.parse(await readFile(await result.path(), 'utf-8'));
    assert.deepEqual(file.Sources[0].Packages, [
      { PackageIdentifier: 'Test.Editor', Version: '2.1' },
      { PackageIdentifier: 'Test.Shell' },
      { PackageIdentifier: 'Test.Absent', Version: '1' }
    ]);
    await page.reload();
    const toggle = page.getByRole('button', { name: /换机助手/ });
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    assert.equal(await panel.getByLabel('Test.Skip').inputValue(), 'skip');
    const newFile = source([['test.editor', '2.2'], ['Test.Shell', '4']]);
    await panel.getByLabel('新机 JSON', { exact:true }).setInputFiles({
      name: 'new-pc.json', mimeType: 'application/json', buffer: Buffer.from(newFile)
    });
    await panel.getByText('新机清单缺失 1 项，版本不同或未知 1 项。').waitFor();
    await panel.getByLabel('只看差异').check();
    assert.equal(await panel.locator('select').count(), 2);
    assert.equal(await ordinaryPack(), saved);
    assert.ok(!requests.some(url => url.includes('Test.Editor')) && !page.url().includes('Test.Editor'));
    page.once('dialog', dialog => dialog.accept());
    await panel.getByRole('button', { name: '清空换机方案' }).click();
    await panel.locator('select').first().waitFor({ state: 'detached' });
    console.log('Passed local migration, JSON pins, missing and different versions, and isolated storage');
  } finally {
    page.off('request', collect);
  }
}
