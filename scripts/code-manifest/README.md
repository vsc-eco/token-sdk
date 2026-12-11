# Contract-code manifest

`packages/core/src/codes/manifest.generated.ts` maps each contract `code` CID
back to the commit of `vsc-eco/magi_token-contract` /
`vsc-eco/magi_nft-contract` that builds to it. The SDK uses it to answer one
question the chain cannot: *is this contract running code we published?*

That question gates the update flow in both directions — only a contract whose
live bytecode is one of our builds is offered an update, and only a build in
this manifest is accepted as the new code the user signs for. An out-of-date
manifest therefore fails closed: the newest build is not offered, and an update
to it is refused rather than signed blind.

## Refreshing it

Needs Docker, `wasm-strip` (wabt 1.0.36) and `python3` on PATH.

```sh
cd scripts/code-manifest

# fetch first — the sweep walks origin/main, and cites origin's URL as the repo
git -C ~/path/to/magi_token-contract fetch origin
git -C ~/path/to/magi_nft-contract   fetch origin

./sweep.sh ~/path/to/magi_token-contract token    # -> cache/token.tsv
./sweep.sh ~/path/to/magi_nft-contract   nft      # -> cache/nft.tsv

MANIFEST_DATE=$(date +%F) python3 -I write-manifest.py cache/token.tsv cache/nft.tsv
pnpm --filter @vsc.eco/token-core test
```

A sweep is one build per commit, 15-25s each, and it re-walks the whole branch.
For a few new commits it is quicker to build just those with `build-cid.sh`,
prepend the lines to the cached TSV (newest first, keeping the `#` header) and
re-run the writer.

## The toolchain pin is the whole trick

A CID is the sha256 of the stripped wasm, so the manifest is only true if these
builds are byte-identical to the deployer's. `build-cid.sh` copies its recipe
from `okinoko/magi-deployer`'s `deployer/builder.go`:

| what | value | where it comes from |
| --- | --- | --- |
| image | `tinygo/tinygo:0.39.0` | `BuildTinyGoImage` |
| Go | `GOTOOLCHAIN=go1.25.0` | `BuildGoToolchain` |
| go.mod | `go` directive floored to `1.25.0`, `toolchain` line dropped | `floorGoDirective` |
| flags | `-gc=custom -scheduler=none -panic=trap -no-debug -target=wasm-unknown` | `BuildFromSource` |
| strip | `wasm-strip` from wabt 1.0.36 | the deployer's Dockerfile |

**If the deployer's pin changes, change these together and re-sweep.** A silent
drift does not break loudly; it produces a manifest of CIDs that no contract on
chain has, and the update flow quietly stops offering anything.

## Verified against mainnet, 2026-12-11

Of the seven token contracts and six NFT collections live on Magi mainnet, every
one deployed from our repos reproduces exactly:

| contract | live code CID | manifest commit |
| --- | --- | --- |
| DIY token | `bafkreif54dlwnx…` | token `93f7391` (2026-03-11) |
| Fernlet token | `bafkreie6nnqd5c…` | token `19f2493` (2026-05-06) |
| STARPRO | `bafkreigit7odgf…` | token `2f939e1` (2026-05-19) |
| okinoko / DIYHub / Fernlet NFTs | `bafkreifxrcy6fd…` | nft `df7994f` (2026-03-13) |
| Dead Pets Society | `bafkreiclrmonvc…` | nft `525d3e8` (2026-05-18) |
| Trans.Ex | `bafkreidr2ylwc7…` | nft `ce2ada2` (2026-05-19) |

The three that do not match are not ours and must not be offered an update:
`LasseCash` / `LC15` share one forked token build, `3Speak Points` is its own
contract, and `Lumen Creator Tokens` matches no commit of the NFT repo. The last
one was also rebuilt under the deployer's pre-2026-11-19 settings
(`GOTOOLCHAIN=auto`, go.mod untouched) in case it predated the pin; that
produced the same CID as the current recipe, so the toolchain change is not what
hides it — the source genuinely differs.
