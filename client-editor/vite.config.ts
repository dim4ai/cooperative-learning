import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react()],
    // MathJax's font loads its extra glyph files (Cyrillic…) on demand and they import the font's
    // main module: it must be the very same module as ours, not a pre-bundled copy
    optimizeDeps: { exclude: ['@mathjax/src', '@mathjax/mathjax-newcm-font'] },
    server: {
      port: 13117,
      strictPort: true,
      allowedHosts: env.VITE_ALLOWED_HOST ? [env.VITE_ALLOWED_HOST] : undefined,
    },
  }
})
