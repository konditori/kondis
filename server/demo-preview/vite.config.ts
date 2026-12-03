import { cloudflare } from '@cloudflare/vite-plugin';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [cloudflare()],
  publicDir: fileURLToPath(new URL('../../web/.svelte-kit/cloudflare/client', import.meta.url)),
  resolve: { alias: { src: fileURLToPath(new URL('../src', import.meta.url)) } },
});
