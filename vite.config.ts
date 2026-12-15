import fs from 'node:fs';
import { renderCoreSitemapXml, renderSitemapIndexXml, renderRobotsTxt } from './src/server/sitemap';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    name: 'catalog-sitemaps',
    apply: 'build',
    writeBundle({ dir }) {
      if (!dir) return;
      for (const file of ['sitemap.xml', 'sitemap.txt', 'sitemaps']) {
        fs.rmSync(`${dir}/${file}`, { recursive: true, force: true });
      }
      fs.mkdirSync(`${dir}/sitemaps`, { recursive: true });
      fs.writeFileSync(`${dir}/robots.txt`, renderRobotsTxt());
      fs.writeFileSync(`${dir}/sitemap.xml`, renderSitemapIndexXml());
      fs.writeFileSync(`${dir}/sitemaps/core.xml`, renderCoreSitemapXml());
    }
  }],
  build: {
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app.[hash].js',
        chunkFileNames: 'assets/[name].[hash].js',
        assetFileNames: 'assets/app.[hash].[ext]'
      }
    }
  },
  server: {
    proxy: {
      '/updates.rss': 'http://localhost:3001',
      '/updates.atom': 'http://localhost:3001',
      '/api': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/badge': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/og': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/icon': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/sitemap.txt': { target: 'http://localhost:3001', changeOrigin: true },
      '/pack.ps1': { target: 'http://localhost:3001', changeOrigin: true },
      '/sitemap.xml': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/sitemaps': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/llms.txt': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/llms-full.txt': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/openapi.json': {
        target: 'http://localhost:3001',
        changeOrigin: true
      },
      '/robots.txt': {
        target: 'http://localhost:3001',
        changeOrigin: true
      }
    }
  }
});
