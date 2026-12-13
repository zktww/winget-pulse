#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const SITE_ORIGIN = (process.env.SITE_ORIGIN || 'https://winget.zktww.cn').replace(/\/+$/, '');
const SITE_HOST = new URL(SITE_ORIGIN).host;
const INDEXNOW_KEY = process.env.INDEXNOW_KEY || 'a4f8b92e1c7d43059e6a8b1f2c3d4e5f';
const KEY_LOCATION = `${SITE_ORIGIN}/${INDEXNOW_KEY}.txt`;
const BATCH_SIZE = 9500; // IndexNow max is 10,000 URLs per POST
const ENDPOINTS = ['https://api.indexnow.org/IndexNow', 'https://yandex.com/indexnow'];

async function postBatch(urlList) {
  const payload = JSON.stringify({
    host: SITE_HOST,
    key: INDEXNOW_KEY,
    keyLocation: KEY_LOCATION,
    urlList
  });

  for (const endpoint of ENDPOINTS) {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'User-Agent': 'WinGet-Pulse-IndexNow/2.1 (+https://winget.zktww.cn)'
      },
      body: payload
    });
    const text = await res.text().catch(() => '');
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, endpoint, status: res.status, text };
    }
    if (endpoint === ENDPOINTS[ENDPOINTS.length - 1]) {
      return { ok: false, endpoint, status: res.status, text };
    }
  }
}

async function main() {
  const candidates = [
    path.resolve(process.cwd(), 'tmp/indexnow-urls.txt'),
    path.resolve(process.cwd(), 'dist/sitemap.txt'),
    path.resolve(process.cwd(), 'public/sitemap.txt')
  ];
  const sitemapFile = candidates.find((f) => fs.existsSync(f));
  if (!sitemapFile) {
    throw new Error('sitemap.txt not found. Run pnpm run prepare:catalog first.');
  }

  const allUrls = fs
    .readFileSync(sitemapFile, 'utf8')
    .split(/\r?\n/)
    .map((u) => u.trim())
    .filter((u) => u.startsWith(SITE_ORIGIN));

  console.log(`[indexnow] Submitting ${allUrls.length} URLs for ${SITE_HOST}...`);

  for (let i = 0; i < allUrls.length; i += BATCH_SIZE) {
    const chunk = allUrls.slice(i, i + BATCH_SIZE);
    const result = await postBatch(chunk);
    console.log(
      `[indexnow] Batch ${Math.floor(i / BATCH_SIZE) + 1} (${chunk.length} URLs via ${result.endpoint}) -> HTTP ${result.status} ${result.text.trim()}`
    );
    if (!result.ok) {
      process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error('[indexnow] Submission failed:', err);
  process.exit(1);
});
