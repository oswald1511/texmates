import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import wasm from 'vite-plugin-wasm'
import { fileURLToPath } from 'node:url'

// El paquete publica una declaración CommonJS incompatible con este import ESM.
const wasmPlugin = wasm as unknown as () => Plugin

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [vue(), wasmPlugin()],
  server: mode === 'prueba' ? {
    host: '127.0.0.1',
    port: 4174,
    strictPort: true,
    fs: { allow: [fileURLToPath(new URL('.', import.meta.url))] },
    proxy: {
      '^/acceso-prueba$': 'http://127.0.0.1:3002',
      '^/sync(?:\\?|$)': {
        target: 'ws://127.0.0.1:3002',
        ws: true,
        rewrite: path => path.replace(/^\/sync/, '/'),
      },
      '^/presence(?:\\?|$)': {
        target: 'ws://127.0.0.1:3002',
        ws: true,
      },
    },
  } : {
    port: 4173,
  },
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        // Asegurar que los archivos WASM se sirvan correctamente
        assetFileNames: 'assets/[name].[hash][extname]',
      },
    },
  },
  optimizeDeps: {
    include: ['@automerge/automerge'],
    exclude: ['@automerge/automerge-wasm'],
  },
  // Configuración para que el preview sirva index.html para rutas de SPA
  // Esto es necesario para que las rutas como /doc/xxx funcionen
}))
