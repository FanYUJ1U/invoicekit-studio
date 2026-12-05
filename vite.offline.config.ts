import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig(({ mode }) => {
  const isPro = mode === 'offline-pro';
  return {
    base: './',
    define: {
      'import.meta.env.VITE_PRESET_PRO': JSON.stringify(isPro ? 'true' : 'false')
    },
    plugins: [
      react(),
      viteSingleFile(),
      {
        name: 'rename-offline-bundle',
        enforce: 'post',
        generateBundle(_options, bundle) {
          const targetName = isPro
            ? 'InvoiceKit-Pro-Offline.html'
            : 'InvoiceKit-Demo.html';
          if (bundle['index.html']) {
            bundle['index.html'].fileName = targetName;
          }
        }
      }
    ],
    build: {
      outDir: 'dist-offline',
      emptyOutDir: false,
      assetsInlineLimit: 100000000,
      cssCodeSplit: false,
      rollupOptions: {
        output: {
          inlineDynamicImports: true
        }
      }
    }
  };
});
