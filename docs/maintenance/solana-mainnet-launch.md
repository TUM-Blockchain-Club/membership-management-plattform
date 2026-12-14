# Membership NFT mainnet launch

## Starting point

The member application and board review flow are deployed. As of December 15,
2026, the production database held zero NFT requests and zero recorded member
mints. The devnet integration uses a single Vercel signer for collection
administration and chain operations. Mainnet needs the IT custody and transfer
controls below. [Devnet integration](solana-production-integration.md)

## Proposed authority design

Keep Metaplex Core for the NFT and deploy a club-owned, upgradeable Solana
program for membership rules. The club would control upgrades to this policy
program. Metaplex maintains the shared Core program. This scope assumes the
upgradeability requirement applies to the club's policy code. Confirm that
interpretation before implementation. [Metaplex Core](https://www.metaplex.com/docs/smart-contracts/core) ·
[Solana program upgrades](https://solana.com/developers/docs/migrate-to-solana/ethereum/standards/eip1967)

| Role | Proposed mainnet authority |
| --- | --- |
| Program launch | IT operates the deployment and holds the program ID keypair and initial deployer signer. Transfer upgrade authority to the IT governance vault after deployment and verify the transfer on-chain. |
| Program upgrades and emergency pause | An IT-governed multisig vault. Start with a proposed 2-of-3 threshold, subject to IT approval. Review reproducible builds and exercise both an upgrade and rollback before launch. |
| Collection update and permanent asset delegates | Program-derived addresses controlled by the club program. IT controls changes through the governance vault. Give the collection, transfer, freeze, and burn paths only the permissions they need. |
| NFT ownership | On creation, mint directly to the club custody vault or to the member's verified Solana wallet. Each asset starts frozen. Initial ownership and program authority are separate. |
| Post-mint transfers | Only an IT-approved program instruction can exercise the permanent transfer delegate. The program checks the collection, asset, expected current owner, and registered destination. Valid destinations are the club custody vault or the verified wallet approved for that member's claim or recovery. |
| Application and board review | Members apply and request wallet changes. The board reviews eligibility and publication. The app prepares proposals and reconciles confirmations. An app role or Vercel credential grants no on-chain approval authority. |
| Fees | A low-balance payer can sponsor transactions without mint, transfer, collection, burn, or upgrade privileges. IT sets funding limits and can replace the payer independently. |

Prototype the policy with Core's permanent freeze and transfer delegates. The
transfer delegate can transfer a frozen asset, so the normal transfer flow
should keep it frozen throughout. Assign the transfer delegate to the program
instead of directly to a wallet so the approved destination rules apply on-chain.
Keep collection and plugin authority changes behind governance and test that
direct owner, marketplace, application, and delegate paths cannot bypass the
policy. Use a permanent burn delegate for approved revocation and test that path
independently. Bind approved destinations to an asset on-chain using public
wallet addresses. Keep internal member identifiers and evidence of wallet
verification in the platform. [Permanent Freeze Delegate](https://www.metaplex.com/docs/smart-contracts/core/plugins/permanent-freeze-delegate) ·
[Permanent Transfer Delegate](https://www.metaplex.com/docs/smart-contracts/core/plugins/permanent-transfer-delegate) ·
[Squads program management](https://docs.squads.so/main/navigating-your-squad/developers-assets/programs)

## Mainnet key ceremony proposal

Get IT approval of the roles, threshold, named custodians, hardware, and backup
locations before generating any production key material. Rehearse each step
with separate devnet keys first.

1. Each IT custodian initializes their own dedicated hardware wallet on a
   trusted device and verifies its Solana address on the device. Each person
   records their recovery material offline. IT stores sealed backups under
   separate physical custody and tests recovery and signer replacement before
   using the wallets for mainnet.
2. IT records the verified public addresses and creates the proposed multisig
   quorum. Verify the member list, threshold, and **vault** address
   independently before using that address as an authority. Assign and record
   the separate club custody vault. [Squads vault settings](https://docs.squads.so/main/navigating-your-squad/settings)
3. IT generates and stores the program ID keypair on an IT-managed workstation
   and uses an IT-held deployment signer for the first deployment. Time-limit
   the initial authority by transferring it to the governance vault during
   the ceremony. Verify the on-chain program ID and upgrade authority with a
   second IT operator. A program-derived address has no private key to create
   or back up.
4. Record public keys, roles, thresholds, ceremony witnesses, software
   versions, the verified build, and transaction signatures in the IT
   inventory. Keep seed phrases, hardware backups, and private key material
   outside the repository, CI, Vercel, chat, and the inventory. Fund the fee
   payer and approved vaults only after verifying their addresses and authority.

## Remaining work and release gates

| Work | Lead | Completion evidence |
| --- | --- | --- |
| Approve the custody model, contract boundary, and operator roles | IT and board | Approve named custodians, quorum, approvers, club custody address, emergency pause, signer replacement, and recovery responsibilities. Decide whether IT quorum will sign every issuance in addition to each transfer and recovery. |
| Build and review the upgradeable program | Engineering and IT | Implement the collection and asset checks, issuance, claims, wallet recovery, revocation, pause, and replay protection. Verify account validation, authority changes and contract upgrades on devnet, including an independent review and reproducible build. |
| Replace the hot-signer workflow | Engineering | Mainnet routes prepare and track IT proposals. Bind each proposal to an immutable operation ID, asset, intended action and destination. Verify the confirmed chain result before updating the request. Record every mutation in `nft_chain_operations`. Check idempotency, expired/rejected proposals, retries, and RPC timeouts. Verify a member wallet with a signed challenge before approving a destination. |
| Update permissions, consent, and UI | Engineering, board, and privacy reviewer | Keep NFT review behind the shared permissions predicate. Add IT approval states without giving board permissions on-chain. Review versioned publication consent and the disclosures for public artwork, centralized transfer authority, program upgrades, and withdrawals before issuing a member asset. Update the schema overview alongside any database changes. |
| Decide devnet disposition | Board and engineering | Recount devnet records at cutover. With zero real mints at cutover, start clean on mainnet. If devnet assets exist, preserve chain history and implement consent-aware reissuance before promising migration. Resolve any pending revocations while devnet authorities are available. |
| Rehearse, launch, and verify | IT and release owner | Rehearse both mint destinations, failed owner and board-only transfers, failed unapproved destinations, valid IT claim and recovery, update, revoke, pause, upgrade, and lost-signer recovery. Provision mainnet RPC and alerts, deploy and verify the program and collection, set the public IDs and network, then verify authenticated reconciliation. Use an approved synthetic pilot before opening member issuance. |

Keep mainnet writes disabled until the authority and privacy gates pass.
Define the stop procedure before the pilot. Pause issuance at the app and
program, preserve the operation log, and reconcile confirmed chain state before
retrying. Use an IT-approved program upgrade to restore a reviewed binary when
appropriate. A rollback of the web deployment leaves confirmed transactions on
Solana in place.
