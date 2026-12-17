# Solana Membership NFTs

## Decision

The membership platform issues one mutable Metaplex Core asset per approved
member. The implementation is independent from other credential projects.

The [mainnet runbook](../maintenance/solana-mainnet-launch.md) describes
IT custody, editable metadata, sponsored minting, and signing in the access vault.

- New assets are created on Solana, starting on devnet.
- During the request, the member chooses direct minting to their Solana wallet
  or initial custody in the club wallet.
- Members request a claim or wallet recovery through the authenticated platform.
- Assets remain frozen between platform-controlled transfers.
- The club remains the permanent update, transfer, freeze, and burn authority.
- Profile changes require board review.
- Alumni keep the same asset with updated artwork and metadata.
- `Left`, `Kicked out`, and manual revocation burn the asset and delete hosted
  personal media.

## Domain terms

- **NFT request**: A member's submitted portrait and approved public profile fields.
- **Membership asset**: The Metaplex Core asset created from an approved request.
- **Requested destination**: Before review, the member chooses the club wallet
  or supplies a personal Solana wallet for direct minting.
- **Club custody**: The shared club wallet currently owns the asset.
- **Claim**: A board-approved transfer from club custody to a member wallet.
- **Recovery**: A board-approved transfer from a previous member wallet to a new one.
- **Active**: The member currently participates in the club.
- **Alumni**: The member completed their club time and keeps the asset.
- **Revoked**: The board burns the asset and removes hosted personal media.
- **Reconciliation**: Comparison of stored owner/URI data with the Solana account.

The active President, Vice President, and IT & Development board members can
approve and publish NFT requests in one action. The IT wallet signs the
transaction. Active IT & Development board members authorize transfers,
lifecycle status changes, and revocations.

## Data and privacy

Source portraits are stored in the private `nft-request-images` Supabase bucket.
Only guarded server routes return them. Rendered PNGs and metadata JSON are
versioned in the public `nft-public-assets` bucket because wallets and explorers
must fetch them without an authenticated session.

On burn, the app deletes the source portrait and all public files and redacts
the request row. Solana transaction history and third-party caches cannot be
deleted; user-facing consent must state this limitation.

No email address, internal member ID, credential ID, or full legal name is
written into NFT metadata. Public fields are display name, portrait, department,
batch/club period, member flex, and membership status.

Display names follow one documented rule, stated to members in the NFT terms
(`lib/nftLegal.ts`, section 2): a first name with a surname initial, never a full
legal name. `getSuggestedNftDisplayName` in `lib/nftDisplayName.ts` is the only
implementation: it keeps the first word and the initial of the last word and drops
middle names ("Ada Maria Lovelace" becomes "Ada L."). New applications are
prefilled with this suggestion; members may edit it before submitting. A profile
update of a minted NFT starts from the display name currently on the NFT
(`getInitialNftDisplayName`), so the form never silently proposes a different name.

The mint destination is chosen only before the first mint. Profile updates of a
minted NFT do not show the wallet choice, and the request API keeps the saved
destination (`getSavedMintDestination`), because the update route never changes
the owner. Ownership changes only through a board-approved claim or recovery.

The batch displayed in the request form is read-only and comes from
`members_main.Batch`. This keeps the member form, board preview, rendered
artwork, and on-chain metadata on the same authoritative value. The application
and consent-renewal forms show Terms and Privacy in scrollable Radix dialogs,
preserving form state. Reading or closing a dialog does not grant consent.
Both dialogs use the same versioned legal text as the consent evidence. Existing
`/terms` and `/privacy` URLs remain available for references in accepted documents.

## Signing and authority

The devnet server reads its signer from Vercel environment variables. For
mainnet, the hosted server authorizes the signed-in approver or IT operator
and sends a prepared Core transaction to the signer in the isolated access
vault. The
signer checks the collection and wallet authority, decrypts the dedicated IT
key only for signing, and returns the signature. The hosted application
uses public mainnet settings for chain reads.

Required variables:

```env
SOLANA_NETWORK=devnet
SOLANA_RPC_URL=
SOLANA_WALLET_PRIVATE_KEY=
SOLANA_WALLET_PUBLIC_KEY=
SOLANA_COLLECTION_ADDRESS=
CRON_SECRET=
```

`SOLANA_WALLET_PRIVATE_KEY` accepts Base58 or a JSON byte array. Configure the
same values for the intended Vercel preview environment before testing minting.

## Deployment sequence

1. Apply `supabase/migrations/2026-04-21_01_nft_requests.sql`, then `supabase/migrations/2026-09-13_02_nft_publication_consent.sql` to the platform Supabase project.
2. Configure the signer, RPC, `CRON_SECRET`, and existing Supabase variables locally.
3. Fund the signer with devnet SOL.
4. Run `pnpm solana:create-collection` once and save the printed collection address.
5. Set `SOLANA_COLLECTION_ADDRESS` locally and in the Vercel preview environment.
6. Test mint, profile update, alumni update, claim/recovery, burn, and reconciliation.
7. Repeat with separate mainnet authority/configuration only after devnet acceptance.

Devnet and mainnet must use different signer keypairs, RPC configuration, and
collection addresses. Each asset is bound to its `chain_network`: reconciliation
skips other-network rows and every asset action refuses an asset from another
network (`lib/server/solanaNetwork.ts`). While on devnet, member and board NFT
views show a server-driven "Devnet (test network)" notice. The mainnet switch is
documented in `docs/maintenance/solana-production-integration.md`. Keep each private key only in the matching local or
Vercel environment.

The collection creation command uploads collection metadata to
`nft-public-assets`. It prints public addresses and a transaction signature only.

Run the disposable on-chain lifecycle test with:

```bash
pnpm solana:test-lifecycle
```

It uses public prototype metadata, verifies mint/update/claim/burn on the
configured network, and removes the temporary hosted files afterward.

## Failure recovery

Every blockchain action creates a row in `nft_chain_operations` before signing.
Confirmed signatures and asset addresses are stored there before the main request
row is updated. Daily Vercel reconciliation and the board's manual reconcile
action compare the stored owner and metadata URI with Solana.

## In-app artwork previews

Home and NFT Status share `components/shared/NftPreview.tsx`. NFT Status puts the
application or request summary beside a single turnable preview on desktop,
with the preview above the form on smaller screens. Before minting, the
club-branded collectible is explicitly labeled as a preview; it does not imply
approval or ownership. NFT Status replaces it with the minted artwork when
available and retains a readable fallback if the image fails. The presentation
uses the official website purple (`#672EB3`) with lilac foil highlights and
a component-scoped CSS module so its styles ship with the preview. Pointer
position controls perspective and foil lighting; click, touch or keyboard activation
turns the card over. Idle motion pauses outside the viewport and in hidden tabs. Reduced-motion preferences disable idle motion and tilt. It does not change the artwork minted on-chain.

## Publication consent

`lib/nftLegal.ts` is the shared source for the displayed terms, privacy notice and
explicit publication statement. Every wording change requires a new immutable
version. The request API requires literal `true` and the current version; it
derives the actor from the authenticated session (local auth bypass cannot consent).
The service-only RPC atomically saves a private receipt with complete legal text,
server timestamp, actor, member, request and submitted/approved profile references.
Do not infer evidence from the legacy `members_main.nft_consent` flag.

Existing requests display a separate renewal form, preserving their review state.
The common public renderer checks current evidence before any upload, covering
minting, profile updates and alumni updates; wallet transfers check it too. Burn
and private review remain available without consent. Withdrawal is handled via
the published contact and admin revocation; consent records alone never override
a burned state. Receipt retention requires operator review under applicable legal
requirements; no automatic indefinite-retention policy or legal approval is implied.
Legal review of blockchain permanence and provider transfer safeguards remains
necessary before a real personal-data mainnet rollout.

Run `pnpm test:nft` for route/publication-gate regressions and
`pnpm exec node tests/nft-consent-database.mjs` for disposable PostgreSQL security
and atomicity checks (Docker with the `postgres:17` image required).

## Artwork fonts

`buildNftImage` renders text through librsvg, which ignores embedded SVG
`@font-face` fonts and resolves `font-family` via fontconfig. Vercel functions
have no system fonts, so text rendered as missing-glyph boxes. The renderer now
sets `FONTCONFIG_FILE` to `lib/server/fonts/fonts.conf`, which lists only the
bundled Raleway Regular/Bold (SIL OFL, `lib/server/fonts/OFL.txt`).
`next.config.ts` traces that folder into the NFT API routes because native code
loads it. `tests/nft-artwork-text.test.mts` renders with an empty fontconfig and
asserts real glyphs at legible size.

## Brand source assets

NFT previews use the supplied official vector mark. Rendered NFTs rasterize the
vector wordmark at output resolution above the portrait. The source black SVG
was recolored white; unlike the supplied white wordmark SVG, it contains paths
instead of an embedded bitmap. Existing minted artwork is not regenerated by
this visual change; normal reviewed updates use the new renderer.

## Private application preview

Selecting a portrait in the NFT application form renders a draft in the same turnable card via authenticated `POST /api/nft-requests/draft-preview`. It uses the same `renderMembershipDraft` / `buildNftImage` pipeline as minting. Display name and Member Flex come from the form. Department, Batch and membership status are resolved server-side. Changing the input cancels the previous request and releases its browser object URL. The card labels the result as a private draft.

The endpoint accepts raster portraits up to 3 MB and 25 megapixels, validates decoded content, and returns a private, non-cacheable PNG. Portraits are processed in memory only: no storage writes, request creation, public metadata or blockchain operations occur. The normal versioned publication-consent requirement remains unchanged. Portrait rotation/cropping is shared with minting for consistent output.
