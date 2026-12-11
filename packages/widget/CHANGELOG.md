# @vsc.eco/token-widget

## 0.0.4

### Patch Changes

- a710b18: Update an existing contract from the panel, when its code is one of our builds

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

- Updated dependencies [a710b18]
  - @vsc.eco/token-core@0.0.4
  - @vsc.eco/token-sdk@0.0.4

## 0.0.3

### Patch Changes

- Read every row from the indexer, not the first hundred

  `nftProvider` issued one unpaged query per read. The indexer's Hasura role
  caps every response at 100 rows and ignores a larger `limit`, so a wallet
  holding more than 100 NFTs silently showed an arbitrary alphabetical slice of
  them. `getBalances`, both `getCollections` forms and `getTokenInfos` now page,
  each with an `order_by` so the window is stable.

  Point the testnet config at a node that answers

  `TESTNET_CONFIG.gqlUrls` pointed at `api.testnet.vsc.eco`, which does not
  respond. Image resolution reads token properties through `getStateByKeys` on
  that endpoint, so every NFT fell back to the placeholder logo — including ones
  with artwork.

  Don't let one artless token blank a whole batch of images

  `resolveNftImages` reached into `it.collection.baseUri` unconditionally, but
  callers legitimately pass a bare `{contractId, tokenId}` when all they want is
  art. The first token whose own props yielded no image threw, and since callers
  wrap the call in a `catch`, no images were committed at all.

- Updated dependencies
  - @vsc.eco/token-core@0.0.3
  - @vsc.eco/token-sdk@0.0.3
