import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function gaHtmlInjectionPlugin(): Plugin {
  return {
    name: 'wp-ga-html-injection',
    transformIndexHtml(html) {
      const gaId = (
        process.env.VITE_GA_MEASUREMENT_ID ||
        process.env.GA_MEASUREMENT_ID ||
        ''
      ).trim();
      if (!gaId) return html;
      const safeId = gaId.replace(/[^A-Za-z0-9_-]/g, '');
      if (!safeId) return html;
      const snippet = `    <script async src="https://www.googletagmanager.com/gtag/js?id=${safeId}"></script>
    <script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.__WP_GA_ID__=${JSON.stringify(safeId)};gtag('js',new Date());gtag('config',${JSON.stringify(safeId)},{send_page_view:false});</script>\n  </head>`;
      return html.replace('</head>', snippet);
    }
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), gaHtmlInjectionPlugin()],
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
