import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import {defineConfig} from 'vite';

const COMPRESSIBLE_EXTS = new Set([
  '.js',
  '.css',
  '.svg',
  '.json',
  '.webmanifest',
]);

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Stamps a deterministic content-derived cache version into dist/sw.js
      // and pre-compresses static text assets into .br (Brotli q11) & .gz (q9)
      // sidecars when smaller than the uncompressed source.
      {
        name: 'optimize-pwa-and-compression',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          if (!fs.existsSync(distDir)) {
            return;
          }

          const distAssetsDir = path.resolve(distDir, 'assets');
          const assetFiles = fs.existsSync(distAssetsDir)
            ? fs
                .readdirSync(distAssetsDir)
                .filter(
                  (name) => !name.endsWith('.br') && !name.endsWith('.gz'),
                )
                .sort()
            : [];

          const swVersion = crypto
            .createHash('sha256')
            .update(assetFiles.join('\n'))
            .digest('hex')
            .slice(0, 8);

          const distSwPath = path.resolve(distDir, 'sw.js');
          if (fs.existsSync(distSwPath)) {
            const swSource = fs.readFileSync(distSwPath, 'utf8');
            if (swSource.includes('__MMQ_SW_VERSION__')) {
              fs.writeFileSync(
                distSwPath,
                swSource.replaceAll('__MMQ_SW_VERSION__', swVersion),
                'utf8',
              );
            }
          }

          const targets: string[] = [];
          if (fs.existsSync(distAssetsDir)) {
            for (const name of assetFiles) {
              const fullPath = path.join(distAssetsDir, name);
              if (
                COMPRESSIBLE_EXTS.has(path.extname(name).toLowerCase()) &&
                fs.statSync(fullPath).isFile()
              ) {
                targets.push(fullPath);
              }
            }
          }

          const distManifest = path.resolve(distDir, 'manifest.webmanifest');
          if (fs.existsSync(distManifest) && fs.statSync(distManifest).isFile()) {
            targets.push(distManifest);
          }

          for (const filePath of targets) {
            const raw = fs.readFileSync(filePath);
            if (raw.length === 0) {
              continue;
            }

            const br = zlib.brotliCompressSync(raw, {
              params: {
                [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
                [zlib.constants.BROTLI_PARAM_MODE]:
                  zlib.constants.BROTLI_MODE_TEXT,
                [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length,
              },
            });
            if (br.length < raw.length) {
              fs.writeFileSync(`${filePath}.br`, br);
            }

            const gz = zlib.gzipSync(raw, {level: 9});
            if (gz.length < raw.length) {
              fs.writeFileSync(`${filePath}.gz`, gz);
            }
          }
        },
      },
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.replace(/\\/g, '/');
            if (!normalized.includes('node_modules')) {
              return undefined;
            }
            if (
              normalized.includes('/node_modules/react/') ||
              normalized.includes('/node_modules/react-dom/') ||
              normalized.includes('/node_modules/scheduler/')
            ) {
              return 'vendor-react';
            }
            if (
              normalized.includes('/node_modules/motion/') ||
              normalized.includes('/node_modules/framer-motion/') ||
              normalized.includes('/node_modules/motion-dom/') ||
              normalized.includes('/node_modules/motion-utils/')
            ) {
              return 'vendor-motion';
            }
            if (normalized.includes('/node_modules/lucide-react/')) {
              return 'vendor-icons';
            }
            return undefined;
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
