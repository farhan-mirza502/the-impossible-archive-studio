import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: '/',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        // Rotate asset filenames once (-r2) to bypass any pre-PR #8 poisoned immutable
        // browser cache entries for Stage 3 URLs while preserving content hashes.
        entryFileNames: 'assets/[name]-[hash]-r2.js',
        chunkFileNames: 'assets/[name]-[hash]-r2.js',
        assetFileNames: 'assets/[name]-[hash]-r2[extname]',
        manualChunks: {
          vendor: ['react', 'react-dom', 'react-router-dom'],
          storage: ['dexie', 'dexie-react-hooks', 'zod'],
        },
      },
    },
  },
});
