import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.AGG_API_URL ?? 'http://localhost:5400';

export default defineConfig({
  server: {
    allowedHosts: true,
    host: true,
    proxy: {
      '/api': { target: api, changeOrigin: false, ws: true },
      '/ws': { target: api, ws: true },
      '/w/': { target: api },
    },
  },
  resolve: { tsconfigPaths: true },
  build: {
    outDir: '../../src/Aggregator.Api/wwwroot',
    emptyOutDir: true,
  },
  plugins: [
    tanstackRouter({ target: 'react', autoCodeSplitting: true }),
    tailwindcss(),
    viteReact(),
  ],
});
