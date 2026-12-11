/**
 * Contract-code provenance.
 *
 * A Magi contract stores its bytecode as a `code` CID (CIDv1, raw codec,
 * sha2-256 over the stripped wasm). Nothing on chain records WHERE that
 * bytecode came from: two contracts built from the same commit share a CID,
 * and a contract built from anything else has a CID nobody can place.
 *
 * `KNOWN_CONTRACT_CODES` closes that gap for the contracts this SDK owns. It
 * maps each CID back to the commit of `vsc-eco/magi_token-contract` /
 * `vsc-eco/magi_nft-contract` that builds to it, reproduced with the exact
 * toolchain the Magi deployer uses (see `scripts/code-manifest/`). A CID in
 * the manifest means "this contract is running a published build of our
 * source, at that commit".
 *
 * That is the gate the update flow needs in both directions:
 *
 *   - BEFORE: only offer an update when the contract's live code is one of
 *     ours. Replacing a stranger's bytecode with our source would not be an
 *     upgrade, it would be an overwrite — different storage layout, different
 *     ABI, funds stuck behind functions that no longer exist.
 *   - AFTER: the deployer hands back the CID it built and the client cannot
 *     recompute it, so check that CID against the manifest too. A deploy
 *     endpoint that returns code nobody published has no business being
 *     signed for.
 *
 * Both checks accept an `extra` list so a host running a fork can register
 * its own builds without waiting on an SDK release.
 */

export type ContractCodeTag = 'token' | 'nft';

export interface KnownContractCode {
	/** CIDv1 raw/sha256 of the stripped wasm — what the chain stores in `code`. */
	cid: string;
	/** `owner/repo` the bytecode was built from. */
	repo: string;
	/** Branch the commit is published on. */
	branch: string;
	/** Newest commit on `branch` whose build produces `cid`. */
	commit: string;
	/** Author date of `commit`, `YYYY-MM-DD`. */
	date: string;
	/** Subject line of `commit`. */
	subject: string;
	/**
	 * How many consecutive commits build to this same bytecode. Commits that
	 * touch only tests, docs or CI leave the wasm untouched, so one CID
	 * usually covers a run of them.
	 */
	commits: number;
	/** Size of the stripped wasm in bytes. */
	size: number;
	/** Which contract this is. An update never crosses tags. */
	tag: ContractCodeTag;
	/** Toolchain that reproduces the build. */
	toolchain: string;
}

export { KNOWN_CONTRACT_CODES, CODE_MANIFEST_GENERATED_AT } from './manifest.generated.js';

import { KNOWN_CONTRACT_CODES } from './manifest.generated.js';

/**
 * Look a `code` CID up in the manifest. `extra` is searched first, so a host
 * can shadow an entry (e.g. to point a CID at its own fork's commit).
 * Returns `null` for bytecode we cannot place — which is the common case for
 * any contract not built from our repos, and the answer the update flow
 * treats as "do not touch this".
 */
export function findKnownContractCode(
	cid: string | null | undefined,
	extra: readonly KnownContractCode[] = []
): KnownContractCode | null {
	if (!cid) return null;
	for (const entry of extra) if (entry.cid === cid) return entry;
	for (const entry of KNOWN_CONTRACT_CODES) if (entry.cid === cid) return entry;
	return null;
}

/** `true` when `cid` is a published build of one of our contract repos. */
export function isKnownContractCode(
	cid: string | null | undefined,
	extra: readonly KnownContractCode[] = []
): boolean {
	return findKnownContractCode(cid, extra) !== null;
}

/**
 * Every known build of one contract, newest first.
 *
 * Sorted by commit date rather than by list position, so a host-registered
 * build lands where its date puts it. `extra` wins ties, which is what makes
 * it able to shadow a manifest entry for the same CID.
 */
export function knownContractCodes(
	tag: ContractCodeTag,
	extra: readonly KnownContractCode[] = []
): KnownContractCode[] {
	const seen = new Set<string>();
	const out: KnownContractCode[] = [];
	for (const entry of [...extra, ...KNOWN_CONTRACT_CODES]) {
		if (entry.tag !== tag || seen.has(entry.cid)) continue;
		seen.add(entry.cid);
		out.push(entry);
	}
	// Stable sort, so entries sharing a date keep extra-before-manifest order.
	return out
		.map((entry, i) => ({ entry, i }))
		.sort((a, b) => (a.entry.date < b.entry.date ? 1 : a.entry.date > b.entry.date ? -1 : a.i - b.i))
		.map((x) => x.entry);
}

/** The newest published build of a contract, or `null` if none is known. */
export function latestContractCode(
	tag: ContractCodeTag,
	extra: readonly KnownContractCode[] = []
): KnownContractCode | null {
	return knownContractCodes(tag, extra)[0] ?? null;
}

export interface ContractCodeStatus {
	/** The live code CID as read from the chain. */
	cid: string | null;
	/** Which commit it was built from, or `null` when unrecognised. */
	known: KnownContractCode | null;
	/**
	 * The build an update should target: the newest one from the SAME repo and
	 * branch as the live code. `null` when the live code is unrecognised,
	 * because then there is no source to roll forward.
	 */
	latest: KnownContractCode | null;
	/**
	 * Distinct published builds between the live code and `latest`. 0 means
	 * the contract already runs the newest bytecode; `null` when the live
	 * code is unrecognised, where "how far behind" has no answer.
	 */
	buildsBehind: number | null;
	/** Commits between the live build and `latest`. Same `null` caveat. */
	commitsBehind: number | null;
	/** `true` when an update would change the bytecode. */
	updateAvailable: boolean;
}

/**
 * Place a contract's live code and say whether a newer build of the same
 * source exists.
 *
 * Two scoping rules, both load-bearing:
 *
 *   - `tag` is the contract the caller believes it is looking at. A CID that
 *     resolves to the OTHER tag is reported as unrecognised, because running
 *     the token contract's bytecode under an NFT panel's assumptions is the
 *     mix-up this guard exists to stop.
 *   - `latest` is scoped to the repo the live code came from. A contract
 *     built from somebody's fork must be offered that fork's newer builds,
 *     never ours: our build is a different storage layout and a different ABI,
 *     which is the same overwrite the provenance check exists to prevent.
 */
export function contractCodeStatus(
	cid: string | null | undefined,
	tag: ContractCodeTag,
	extra: readonly KnownContractCode[] = []
): ContractCodeStatus {
	const match = findKnownContractCode(cid, extra);
	const known = match && match.tag === tag ? match : null;
	const all = knownContractCodes(tag, extra);
	const scope = known
		? all.filter((b) => b.repo === known.repo && b.branch === known.branch)
		: [];
	const latest = scope[0] ?? null;

	let buildsBehind: number | null = null;
	let commitsBehind: number | null = null;
	if (known) {
		const idx = scope.findIndex((b) => b.cid === known.cid);
		if (idx >= 0) {
			buildsBehind = idx;
			commitsBehind = scope.slice(0, idx).reduce((n, b) => n + b.commits, 0);
		}
	}

	return {
		cid: cid ?? null,
		known,
		latest,
		buildsBehind,
		commitsBehind,
		updateAvailable: !!known && !!latest && known.cid !== latest.cid
	};
}
