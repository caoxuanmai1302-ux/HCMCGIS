
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const rootDir = path.resolve(__dirname);
const distDir = path.resolve(rootDir, 'dist');
const srcAssetsDir = path.resolve(rootDir, 'src/assets');

export default defineConfig({
  root: rootDir,

  plugins: [
    react(),
    tailwindcss(),

    {
      name: 'copy-unbundled-src-assets',
      apply: 'build',

      closeBundle() {
        if (
          fs.existsSync(distDir) &&
          fs.existsSync(srcAssetsDir)
        ) {
          fs.cpSync(
            srcAssetsDir,
            path.resolve(distDir, 'src/assets'),
            {
              recursive: true,
              force: true,
            }
          );
        }
      },
    },
  ],

  resolve: {
    alias: {
      '@': rootDir,
    },
  },

  server: {
    host: '0.0.0.0',
    port: 5173,
    strictPort: true,
    hmr: process.env.DISABLE_HMR !== 'true',
    watch: {
      ignored:
        process.env.DISABLE_HMR === 'true'
          ? ['**/*']
          : [],
    },
  },

  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
