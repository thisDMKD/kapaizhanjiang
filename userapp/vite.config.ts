import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  server: {
    port: 5159,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
  },
})
