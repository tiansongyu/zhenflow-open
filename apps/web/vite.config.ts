import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

interface NodeDirent {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}

interface NodeFsModule {
  existsSync(filePath: string): boolean;
  readdirSync(dirPath: string, options: { withFileTypes: true }): NodeDirent[];
  readFileSync(filePath: string): Uint8Array;
  writeFileSync(filePath: string, data: Uint8Array): void;
}

interface NodePathModule {
  extname(filePath: string): string;
  join(...paths: string[]): string;
  resolve(...paths: string[]): string;
}

interface NodeZlibModule {
  constants: {
    BROTLI_MODE_GENERIC: number;
    BROTLI_MODE_TEXT: number;
    BROTLI_PARAM_MODE: number;
    BROTLI_PARAM_QUALITY: number;
    BROTLI_PARAM_SIZE_HINT: number;
  };
  brotliCompressSync(
    buf: Uint8Array,
    options: { params: Record<number, number> },
  ): Uint8Array;
  gzipSync(buf: Uint8Array, options: { level: number }): Uint8Array;
}

const COMPRESSIBLE_EXTS = new Set([
  '.js',
  '.css',
  '.html',
  '.svg',
  '.json',
  '.webmanifest',
  '.wasm',
]);
const MIN_COMPRESS_BYTES = 1024;

const loadBuiltin = <T>(specifier: string): Promise<T> => import(specifier) as Promise<T>;

/**
 * Emits maximum-ratio Brotli (.br) and Gzip (.gz) sidecars in dist/ so
 * Host Nginx (`brotli_static on; gzip_static on;`) serves pre-compressed
 * assets at zero runtime CPU cost.
 */
function staticPrecompressPlugin(): Plugin {
  let outDir = '';

  return {
    name: 'zhenflow-static-precompress',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir.startsWith('/')
        ? config.build.outDir
        : `${config.root.replace(/\/+$/, '')}/${config.build.outDir}`;
    },
    async closeBundle() {
      const [fs, path, zlib] = await Promise.all([
        loadBuiltin<NodeFsModule>('node:fs'),
        loadBuiltin<NodePathModule>('node:path'),
        loadBuiltin<NodeZlibModule>('node:zlib'),
      ]);

      const resolvedOutDir = path.resolve(outDir);
      if (!fs.existsSync(resolvedOutDir)) return;

      const walk = (dir: string) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(fullPath);
            continue;
          }
          if (!entry.isFile()) continue;

          const ext = path.extname(entry.name).toLowerCase();
          if (!COMPRESSIBLE_EXTS.has(ext)) continue;

          const raw = fs.readFileSync(fullPath);
          if (raw.byteLength < MIN_COMPRESS_BYTES) continue;

          const mode =
            ext === '.wasm'
              ? zlib.constants.BROTLI_MODE_GENERIC
              : zlib.constants.BROTLI_MODE_TEXT;

          const br = zlib.brotliCompressSync(raw, {
            params: {
              [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
              [zlib.constants.BROTLI_PARAM_MODE]: mode,
              [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
            },
          });
          if (br.byteLength < raw.byteLength) {
            fs.writeFileSync(`${fullPath}.br`, br);
          }

          const gz = zlib.gzipSync(raw, { level: 9 });
          if (gz.byteLength < raw.byteLength) {
            fs.writeFileSync(`${fullPath}.gz`, gz);
          }
        }
      };

      walk(resolvedOutDir);
    },
  };
}

function resolveManualChunk(id: string): string | undefined {
  if (!id.includes('node_modules')) return undefined;
  if (
    /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|cookie|set-cookie-parser)[\\/]/.test(
      id,
    )
  ) {
    return 'react-vendor';
  }
  if (/[\\/]node_modules[\\/]@tanstack[\\/](react-query|query-core)[\\/]/.test(id)) {
    return 'query-vendor';
  }
  if (/[\\/]node_modules[\\/]hls\.js[\\/]/.test(id)) {
    return 'hls-vendor';
  }
  return undefined;
}

export default defineConfig({
  plugins: [react(), tailwindcss(), staticPrecompressPlugin()],
  build: {
    rollupOptions: {
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
});
