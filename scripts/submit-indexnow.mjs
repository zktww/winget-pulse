#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

const ENDPOINT = 'https://api.indexnow.org/indexnow';
const LIMIT = 10_000;
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);

function validate(manifest) {
  if (manifest?.schema !== 1 || !Number.isFinite(Date.parse(manifest.catalogLastModified)) ||
      !isRecord(manifest.packages) || !isRecord(manifest.pages) ||
      !manifest.totalPackages || Object.keys(manifest.packages).length !== manifest.totalPackages ||
      !['/', '/queue', '/packages', '/pack', '/guides', '/updates'].every(p => Object.hasOwn(manifest.pages, p))) {
    throw new Error('Invalid or incomplete IndexNow manifest');
  }
  for (const [id, version] of Object.entries(manifest.packages)) {
    if (!/^[^./\\\s]+(?:\.[^./\\\s]+)+$/.test(id) || typeof version !== 'string' || !version) {
      throw new Error('Invalid package entry');
    }
  }
  for (const [route, hash] of Object.entries(manifest.pages)) {
    if (!/^\/(?:queue|updates|guides(?:\/[a-z0-9-]+)?|pack(?:\?preset=[a-z0-9-]+)?|packages(?:\?category=[a-z0-9-]+)?)?$/.test(route) ||
        typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
      throw new Error('Invalid public page entry');
    }
  }
}

function changedKeys(previous, current) {
  return Array.from(new Set([...Object.keys(previous), ...Object.keys(current)]))
    .filter(key => previous[key] !== current[key]);
}

export async function runIndexNow({
  submit = false,
  origin = process.env.SITE_ORIGIN || 'https://winget.zktww.cn',
  key = process.env.INDEXNOW_KEY || 'a4f8b92e1c7d43059e6a8b1f2c3d4e5f',
  baseline = path.resolve('tmp/indexnow-baseline.json'),
  request = fetch
} = {}) {
  const site = new URL(origin);
  if (site.protocol !== 'https:' || site.href !== site.origin + '/') throw new Error('Expected an HTTPS site origin');
  const get = async route => {
    const response = await request(site.origin + route, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`GET ${route}: HTTP ${response.status}`);
    return response;
  };

  const current = await (await get('/api/indexnow/manifest')).json();
  validate(current);
  const routes = [];
  if (fs.existsSync(baseline)) {
    const previous = JSON.parse(fs.readFileSync(baseline, 'utf8'));
    validate(previous);
    if (previous.origin !== site.origin) throw new Error('Baseline belongs to a different site');
    if (Date.parse(previous.catalogLastModified) > Date.parse(current.catalogLastModified)) {
      throw new Error('Deployed catalog predates the last successful run');
    }
    routes.push(...changedKeys(previous.pages, current.pages));
    for (const id of changedKeys(previous.packages, current.packages)) {
      routes.push('/p/' + encodeURIComponent(id));
    }
  } else {
    console.log('[indexnow] No baseline. First run compares nothing and submits no URLs.');
  }
  console.log(`[indexnow] ${site.host} · ${current.totalPackages} packages · ${routes.length} changed URLs`);
  if (!submit) {
    console.log('[indexnow] Dry run. Pass --submit to notify IndexNow and save the baseline.');
    return routes;
  }

  if (routes.length) {
    if (!/^[a-zA-Z0-9-]{8,128}$/.test(key)) throw new Error('Invalid IndexNow key');
    const keyPath = `/${key}.txt`;
    if ((await (await get(keyPath)).text()).trim() !== key) throw new Error('Published IndexNow key mismatch');
    for (let i = 0; i < routes.length; i += LIMIT) {
      const urlList = routes.slice(i, i + LIMIT).map(route => site.origin + route);
      const response = await request(ENDPOINT, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ host: site.host, key, keyLocation: site.origin + keyPath, urlList })
      });
      if (response.status !== 200 && response.status !== 202) {
        throw new Error(`IndexNow rejected batch ${i / LIMIT + 1}: HTTP ${response.status}`);
      }
      console.log(`[indexnow] ${urlList.length} URLs · HTTP ${response.status}${response.status === 202 ? ' (key validation pending)' : ''}`);
    }
  }

  // Only advance once every batch was accepted. Partial failures retry from the original baseline.
  fs.mkdirSync(path.dirname(baseline), { recursive: true });
  const temp = `${baseline}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify({ ...current, origin: site.origin }));
  fs.renameSync(temp, baseline);
  return routes;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !['--submit', '--dry-run'].includes(args[0]))) {
    console.error('Usage: node scripts/submit-indexnow.mjs [--dry-run | --submit]');
    process.exitCode = 1;
  } else {
    runIndexNow({ submit: args[0] === '--submit' }).catch(error => {
      console.error('[indexnow]', error.message);
      process.exitCode = 1;
    });
  }
}
