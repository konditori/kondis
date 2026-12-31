import { builtinModules } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

// Bundles the server's entry point with the additions of workerd-stop.spec.ts.
// Packages in the old module format `require` Node.js's modules, which a Worker reaches in another way.
const banner = `const require = (name) => {
  const module = process.getBuiltinModule(name);
  return module.default ?? module;
};`;
const server = resolve(import.meta.dirname, '..');
export default defineConfig({
  root: server,
  resolve: { alias: { src: resolve(server, 'src') }, conditions: ['workerd', 'worker'] },
  build: {
    minify: false,
    target: 'esnext',
    lib: { entry: resolve(server, 'scripts/workerd-stop-api.ts'), formats: ['es'], fileName: 'index' },
    rolldownOptions: {
      external: [/^cloudflare:/, /^node:/, ...builtinModules],
      output: { banner, codeSplitting: false },
    },
  },
});
