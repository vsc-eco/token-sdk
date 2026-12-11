---
'@vsc.eco/token-core': patch
'@vsc.eco/token-sdk': patch
'@vsc.eco/token-widget': patch
---

Update an existing contract from the panel, when its code is one of our builds

The token and NFT panels now offer an "Update code" action on the user's own
contracts whose live bytecode is a published build of
`vsc-eco/magi_token-contract` / `vsc-eco/magi_nft-contract`, rolling them
forward to the newest build of that same source.

- token-core gains `KNOWN_CONTRACT_CODES`, a CID → commit manifest for every
  published build of both contract repos, plus `contractCodeStatus()` and
  friends. Reproduced with the deployer's pinned toolchain
  (`scripts/code-manifest/`); verified against every contract live on mainnet.
- token-sdk gains `deployer.prepareUpdate()`, `createContractProvider()` for
  the chain-level contract record, and `substituteUpdateOps()`, which validates
  the update payload — target contract, owner, name, description, and that the
  built code is a CID the caller accepts — before anything is signed.
- token-widget gains `<MagiContractUpdate>`, the `useContractUpdates()` hook,
  and `enableUpdate` / `knownCodes` props on both panels.
