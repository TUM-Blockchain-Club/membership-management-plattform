# Dependency maintenance

Keep Next.js and eslint-config-next on the same patched release; React and React DOM share an exact version. Use pnpm and the committed pnpm-lock.yaml. The npm lockfile is superseded by this lockfile.

Install with `pnpm install --frozen-lockfile --ignore-scripts`, then run the available build, lint, typecheck and test scripts. Audit with `pnpm audit`. Verify builds with synthetic configuration; keep database, email and blockchain mutations out of dependency checks.

Security overrides in pnpm-workspace.yaml pin patched indirect dependencies where parent packages still select an affected version. Review overrides when upgrading their parents; do not replace incompatible major versions merely to clear an audit.

Production uses the Prod branch, while main feeds Preview. Patch production independently and bring released dependency changes back into main without releasing Preview-only application changes.

## Versions shared with the club website

Both club repositories use Node.js 22 (`engines.node` `>=22 <23`, `.nvmrc`), the same exact
`next`/`eslint-config-next` patch (16.4.6 since December 2026), exact `react`/`react-dom`
(19.2.9), TypeScript target ES2020 and the same Prettier config (`.prettierrc.json`, Prettier
3.10.3). Dependabot (`.github/dependabot.yml`) groups weekly minor and patch updates but leaves
minor/major updates of `next`, `eslint-config-next`, `react` and `react-dom` to a manual
upgrade of both repositories together.

## Current overrides (December 2026)

| Override | Why |
| --- | --- |
| `postcss`, `underscore` | Earlier advisories. |
| `ws` 8.23.3 | Advisory fixed in 8.23.0 (Solana RPC client). |
| `cross-spawn@<7.1.1` → 7.1.2 | Critical/high advisories (ESLint, shadcn CLI). |
| `semver` → 7.8.6 / 6.3.2 | Advisories in both lines. |
| `hono@<4.13.16`, `@hono/node-server@>=2.0.0 <2.1.6` | shadcn CLI dependencies. |
| `minimatch@>=7.4.0 <11.0.8` → 11.0.13 | Advisory; the 10.x callers (ESLint tooling) use the unchanged `minimatch()` API. `pnpm lint` covers it. |
| `css-what@<8.1.0` → 8.1.0 | Advisory; 8.x is ESM-only and loads through Node 22's `require(esm)` in `juice`. Newsletter CSS inlining was checked by hand. |
| `jayson@<5` → 5.1.0 | jayson 4 pulled vulnerable `stream-json` 1.x and `uuid` 8. `@solana/web3.js` only uses `jayson/lib/client/browser`, whose API is unchanged in 5.x. |

Drop an override once its parents depend on a patched version (`pnpm why <package>`).
