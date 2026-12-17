// `server-only` throws outside a React Server Components build. Unit tests run the
// real lib/server modules in plain Node, so resolve it to an empty module there.
// Loaded with `node --require` (node:test) and from playwright.unit.config.ts.
const { registerHooks } = require('node:module')
const { pathToFileURL } = require('node:url')
const path = require('node:path')

const STUB_URL = pathToFileURL(path.join(__dirname, 'server-only-empty.cjs')).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { url: STUB_URL, format: 'commonjs', shortCircuit: true }
    return nextResolve(specifier, context)
  },
})
