import { defineConfig } from '@playwright/test'
// Unit tests import lib/server modules, which start with `import 'server-only'`.
import './tests/helpers/server-only-stub.cjs'

export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.{spec,test}.ts',
  // Node test runner files (top-level await) run via pnpm test:nft.
  testIgnore: ['**/nft-lifecycle.test.ts', '**/nft-artwork-text.test.ts'],
  fullyParallel: true,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'list',
})
