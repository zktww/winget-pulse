import assert from 'node:assert/strict';

export async function catalogChecks(page) {
  const cards = async (number, category = 'all') => {
    const grid = page.locator(`[aria-busy="false"][data-catalog-page="${number}"][data-catalog-category="${category}"]`);
    await grid.locator('h3').first().waitFor();
    return grid.locator('h3').allTextContents();
  };
  await page.goto('http://localhost/packages?lang=en');
  const firstPage = await cards(1);
  assert.equal(firstPage.length, 24);
  const next = page.locator('a[rel=next]');
  assert.equal(await next.getAttribute('href'), '/packages?page=2&lang=en');
  await next.click();
  const secondPage = await cards(2);
  assert.notDeepEqual(secondPage, firstPage);
  const prev = page.locator('a[rel=prev]');
  assert.equal(await prev.getAttribute('href'), '/packages?lang=en');
  await page.getByRole('link', {name: 'Other apps', exact: true}).click();
  await page.waitForURL('http://localhost/packages?category=other&lang=en');
  await cards(1, 'other');
  assert.equal(await next.getAttribute('href'), '/packages?category=other&page=2&lang=en');
  await page.goBack();
  await page.waitForURL('http://localhost/packages?page=2&lang=en');
  assert.deepEqual(await cards(2), secondPage);
  await prev.click();
  await page.waitForURL('http://localhost/packages?lang=en');
  assert.deepEqual(await cards(1), firstPage);
}
