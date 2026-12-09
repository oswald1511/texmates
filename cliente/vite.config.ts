import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import wasm from 'vite-plugin-wasm'

// El paquete publica una declaración CommonJS incompatible con este import ESM.
const wasmPlugin = wasm as unknown as () => Plugin

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue(), wasmPlugin()],
  server: {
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
})
