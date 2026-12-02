import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: {
      output: {
        entryFileNames: 'assets/app.js',
        chunkFileNames: 'assets/[name].js',
        assetFileNames: 'assets/app.[ext]'
      }
    }
  },
  server: {
    proxy: {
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
