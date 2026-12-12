import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [vue()],
  build: mode === 'electron-preview' ? {
    outDir: '.build/electron-renderer',
    rollupOptions: { input: 'electron-preview.html' },
  } : undefined,
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
}))
