import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { fileURLToPath } from 'node:url';

// Unit and app tests. Contract tests (real instance) have their own config.
export default defineConfig({
    plugins: [vue()],
    define: { __APP_VERSION__: JSON.stringify('test') },
    resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
    test: {
        environment: 'jsdom',
        // ct-extension-utils ships .vue/.ts source: Vitest has to transform it, not load it as an external (its README).
        server: { deps: { inline: ['ct-extension-utils'] } },
        include: ['src/**/*.test.ts', 'scripts/**/*.test.{js,ts}', 'tests/contract/**/*.unit.test.ts'],
        // A broken `include` must fail, not pass silently (vitest.contract.config.ts sets the same).
        passWithNoTests: false,
    },
});
