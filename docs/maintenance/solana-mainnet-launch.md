# Membership NFTs on Solana mainnet

The platform uses the existing Metaplex Core program. On December 15, 2026, IT
created the mainnet [TUM Blockchain Club Membership collection](https://explorer.solana.com/address/BhFmFZjxWVCLayALGi3oS59aaPTYNpJRMtYqNo17YLqf).
The [creation transaction](https://explorer.solana.com/tx/DiAcKCJY5UiBsSy5bb6514m7F3NiZ3aTHjWEpMjbuHigESkXDeuFsEpC9zrGbDRewFrNvbTwXtUCRcuhdtzbgHt)
debited 0.000821125 SOL from the IT wallet. The collection uses the published
club collection metadata.

## Authority and fees

- IT holds the collection update authority in the isolated Supabase access vault. The public address
  is `361P9Ec2bcUYv6Zpd11dbjCgLBNiBT5qbbzPvJTR8GL1`.
- The IT wallet signs and pays for each mint. The owner can be the club wallet
  or the member's supplied Solana wallet. A member wallet receives the asset
  without signing or paying.
- Each asset starts frozen. Its permanent freeze, transfer, and burn delegates
  are set explicitly to the IT wallet at creation. IT uses the transfer
  delegate for claims and recoveries while the asset stays frozen.
- IT can update the name and metadata URI in place. The platform uses versioned
  metadata and artwork when it publishes a reviewed update.
- The club pays the per-asset Core fee, storage deposit, and transaction fees.
  [Core protocol fees](https://www.metaplex.com/docs/protocol-fees) ·
  [Core transfer delegate](https://www.metaplex.com/docs/smart-contracts/core/plugins/permanent-transfer-delegate) ·
  [Core metadata updates](https://www.metaplex.com/docs/smart-contracts/core/update)

## Dashboard approvals and signing

The active President, Vice President, and IT & Development board members can
review requests on the **Approvals** tab of **NFT Status**. Open **Review
request** and choose **Approve and mint** or **Approve and update**. The
approval starts the Solana transaction from the club wallet. A red dot
marks requests awaiting approval. Requests approved in the earlier workflow
can still be minted from the same tab. The IT & Development board role
authorizes transfers and revocations.

Apply `supabase/migrations/2026-12-15_01_nft_approval_permissions.sql` and
`supabase/migrations/2026-12-15_02_nft_single_step_publication.sql` in the membership database.
The publication function reserves the reviewed submission while the IT
wallet signs. If Solana confirms a transaction and saving the request fails,
check the reported signature and reconcile the request before clearing the
started chain operation.

The separate access vault stores the encrypted keypair under
`solana.membership_it_wallet`. Deploy the
[`nft-wallet-sign`](../../supabase/functions/nft-wallet-sign/index.ts)
Edge Function to the access vault project. It validates the caller's service
credential, checks the transaction targets this Core collection and IT
wallet, signs inside the vault, and returns the signature. Vercel uses
`ACCESS_VAULT_SUPABASE_URL` and `ACCESS_VAULT_SUPABASE_SERVICE_ROLE_KEY`
to call the signer. The signing key stays out of Vercel configuration and
the browser. The hosted server submits the signed transaction and tracks
it in `nft_chain_operations`.

## Cutover and verification

1. Configure the public RPC, collection, and IT authority in Vercel Production.
   Set `SOLANA_NETWORK=mainnet-beta` when enabling the hosted mainnet flow.
   Hosted reconciliation reads the chain with public settings.
2. Verify that an IT & Development board member can access the hosted queue.
   Rehearse both mint destinations,
   owner transfer denial, IT transfer to the requested wallet, metadata edits,
   and revocation with synthetic assets. Run the stock Core acceptance script
   against a disposable local validator with Metaplex Core loaded.

   ```sh
   pnpm exec node scripts/test-solana-core-membership.mjs http://127.0.0.1:18899
   ```

3. Check for real devnet mints at cutover. If they exist, preserve their
   chain history and handle same-member reissuance with current consent.
   Resolve any pending devnet revocations with the devnet authority.
4. Check the publication and consent review before the first real mainnet
   mint, and verify the authenticated Vercel reconciliation job.
