import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), ['VITE_', 'NEXT_PUBLIC_']);
  const processEnvDefines: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    processEnvDefines[`process.env.${key}`] = JSON.stringify(value);
  }
  const single = mode === 'single';

  return {
    plugins: [react()],
    envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
    define: processEnvDefines,
    build: {
      // В веб-режиме тяжёлые экраны (импорт, xlsx) грузятся отдельными чанками.
      // В single-режиме всё встраивается в один JS для автономного файла.
      assetsInlineLimit: 100 * 1024 * 1024,
      cssCodeSplit: false,
      rollupOptions: single
        ? { output: { inlineDynamicImports: true } }
        : {},
    },
    server: {
      proxy: {
        // Локальный сервер данных и T-Invest во время разработки.
        '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      },
    },
  };
})
