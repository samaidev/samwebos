import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@core': resolve(__dirname, 'src/core'),
      '@vm': resolve(__dirname, 'src/vm'),
      '@browser': resolve(__dirname, 'src/browser'),
      '@net': resolve(__dirname, 'src/net'),
      '@fs': resolve(__dirname, 'src/fs'),
      '@store': resolve(__dirname, 'src/store'),
      '@worker': resolve(__dirname, 'src/worker'),
      '@ui': resolve(__dirname, 'src/ui'),
    },
  },
  worker: {
    format: 'es',
    plugins: () => [react()],
  },
  build: {
    target: 'esnext',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
      },
      output: {
        manualChunks: {
          'react-vendor': ['react', 'react-dom'],
          'editor': ['monaco-editor', '@monaco-editor/react'],
          'terminal': ['@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-web-links'],
        },
      },
    },
  },
  optimizeDeps: {
    exclude: ['@xterm/xterm'],
  },
});
