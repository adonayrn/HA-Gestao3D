import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const SERVIDOR = 'http://localhost:3000';

export default defineConfig({
  // Endereços relativos: as mesmas telas abrem na raiz e dentro do painel do Home Assistant.
  base: './',
  plugins: [react()],
  server: {
    // O servidor só aceita gravações vindas do próprio endereço.
    proxy: { '/api': { target: SERVIDOR, headers: { origin: SERVIDOR } } },
  },
  build: { outDir: 'dist', assetsInlineLimit: 0 },
});
