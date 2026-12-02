import { defineConfig } from 'vite';
import { createJevProxyPlugin } from './src/server/jevProxyMiddleware';

export default defineConfig(({ mode }) => ({
  plugins: [createJevProxyPlugin(mode)],
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'esnext',
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
}));
