import { access, copyFile, rename, writeFile } from 'node:fs/promises';
import { renderSeoHtml } from '../src/server/seo.ts';

// Keep the hashed asset references from this Vite build in both the API's
// template and the static entry points. React reads the original URL on load.
await copyFile('dist/index.html', 'data/index-shell.html');
await rename('dist/index.html', 'dist/app-shell.html');
for (const page of ['packages', 'pack']) {
  for (const lang of ['zh', 'en']) {
    const { html } = await renderSeoHtml('/' + page, new URLSearchParams({ lang }), true);
    const entry = html.match(/<script\b[^>]*\bsrc="(\/assets\/app\.[\w-]+\.js)"/)?.[1];
    if (!html.includes(`data-pulse-shell="${page}"`) || !entry) {
      throw new Error(`Incomplete ${page} shell for ${lang}`);
    }
    await access('dist' + entry);
    await writeFile(`dist/${page}-${lang}.html`, html);
  }
}
