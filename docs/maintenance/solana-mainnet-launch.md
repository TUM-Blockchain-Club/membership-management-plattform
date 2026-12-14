# Membership NFTs on Solana mainnet

The platform uses the existing Metaplex Core program. On December 15, 2026, IT
created the mainnet [TUM Blockchain Club Membership collection](https://explorer.solana.com/address/BhFmFZjxWVCLayALGi3oS59aaPTYNpJRMtYqNo17YLqf).
The [creation transaction](https://explorer.solana.com/tx/DiAcKCJY5UiBsSy5bb6514m7F3NiZ3aTHjWEpMjbuHigESkXDeuFsEpC9zrGbDRewFrNvbTwXtUCRcuhdtzbgHt)
debited 0.000821125 SOL from the IT wallet. The collection uses the published
club collection metadata.

## Authority and fees

- IT holds the collection update authority in Vaultwarden. The public address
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

## IT workstation

Use the platform's existing NFT Approvals workflow on an IT-controlled
workstation. Restore the IT keypair from Vaultwarden into an owner-only file
and configure the workstation with the same Supabase project as the hosted
platform. In the hosted queue, open **Review request** and choose **Approve
request**. The request stays visible as **Awaiting IT mint** or **Awaiting IT
update** until IT signs the publication. Set these server-only variables in
the workstation environment.

```dotenv
SOLANA_NETWORK=mainnet-beta
SOLANA_MAINNET_RPC_URL=https://api.mainnet-beta.solana.com
SOLANA_MAINNET_COLLECTION_ADDRESS=BhFmFZjxWVCLayALGi3oS59aaPTYNpJRMtYqNo17YLqf
SOLANA_MAINNET_IT_AUTHORITY=361P9Ec2bcUYv6Zpd11dbjCgLBNiBT5qbbzPvJTR8GL1
SOLANA_MAINNET_IT_KEYPAIR_PATH=/path/on/it/workstation/it-authority.json
```

Start the app with `pnpm dev --hostname 127.0.0.1 --port 3000`. Sign in as an
authorized NFT administrator at `http://127.0.0.1:3000/nft-approvals`. Supabase
Auth must allow the matching loopback `/auth/callback` URL. Using
`http://localhost:3000` also works when that address is allowlisted. The private
key stays on the workstation. Mainnet mutations require a signed-in session
and the local signer. The hosted app continues to handle applications, draft
previews, board review, and wallet claim requests. Each chain mutation uses
the existing `nft_chain_operations` log.

## Cutover and verification

1. Configure the public RPC, collection, and IT authority in Vercel Production.
   Set `SOLANA_NETWORK=mainnet-beta` when enabling the hosted mainnet flow.
   Hosted reconciliation reads the chain with public settings.
2. Verify the IT workstation can sign in. Rehearse both mint destinations,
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
