import { defineConfig } from '@playwright/test'
// Unit tests import lib/server modules, which start with `import 'server-only'`.
import './tests/helpers/server-only-stub.cjs'

// Every tests/**/*.{spec,test}.ts file runs here. Node test runner files use
// .test.mjs / .test.mts and run through `pnpm test:node`.
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.{spec,test}.ts',
  fullyParallel: true,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'list',
})
