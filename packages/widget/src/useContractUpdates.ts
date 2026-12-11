import { useEffect, useMemo, useState } from 'react';
import {
	createContractProvider,
	evaluateContractUpdate,
	type ChainContract,
	type ContractCodeStatus,
	type ContractCodeTag,
	type ContractProvider,
	type KnownContractCode,
	type MagiConfig
} from '@vsc.eco/token-sdk';

/** Everything the panels need to decide whether to offer an update. */
export interface ContractUpdateInfo {
	contractId: string;
	/** The chain's record of the contract, or `null` if the node has none. */
	chain: ChainContract | null;
	/** Where the live bytecode sits in the published build history. */
	status: ContractCodeStatus;
	/** An update already queued and waiting out its timelock. */
	pending: ChainContract | null;
	/**
	 * `false` when the pending-update query itself failed, so "nothing is
	 * queued" is an assumption rather than an answer. Queueing a second
	 * update on top of a first silently reverts the first, so this is
	 * treated as a blocker, not a detail.
	 */
	pendingKnown: boolean;
	/** `true` when the connected user is the chain-level owner. */
	isChainOwner: boolean;
	/** `true` when an update can be offered right now. */
	eligible: boolean;
	/** Why not, in one sentence, when `eligible` is false. */
	reason: string | null;
}

/** Re-exported for hosts building their own affordance off `reason`. */
export type { ContractCodeStatus };

export interface UseContractUpdatesParams {
	contractIds: string[];
	tag: ContractCodeTag;
	username?: string;
	config: MagiConfig;
	/** Extra published builds, for a host running its own fork. */
	knownCodes?: readonly KnownContractCode[];
	/** Skip all network work when false. */
	enabled?: boolean;
	/** Bump to re-read from chain. */
	refreshSeq?: number;
}

export interface UseContractUpdatesResult {
	byContract: Record<string, ContractUpdateInfo>;
	loading: boolean;
	/** Set when the chain read failed outright; the panels stay silent then. */
	error: string | null;
}

/**
 * Read the chain-level record for a set of contracts and work out which of
 * them the connected user could update.
 *
 * Why this cannot be answered from the indexer rows the panels already have:
 *
 *   - The `owner` on a token overview / collection row is the contract's OWN
 *     admin key, set at init. `vsc.update_contract` is authorised by the
 *     contract record's chain-level owner. The two start equal and diverge
 *     the moment either is transferred alone, and only the second one can
 *     sign an update.
 *   - The indexer does not carry the code CID at all, and the CID is the
 *     whole provenance question.
 *
 * Both answers come from one aliased `findContract` query, plus one for
 * queued updates, so the cost is two requests for the whole panel.
 */
export function useContractUpdates({
	contractIds,
	tag,
	username,
	config,
	knownCodes = [],
	enabled = true,
	refreshSeq
}: UseContractUpdatesParams): UseContractUpdatesResult {
	const [chain, setChain] = useState<Map<string, ChainContract>>(new Map());
	const [pending, setPending] = useState<Map<string, ChainContract>>(new Map());
	const [pendingKnown, setPendingKnown] = useState(false);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Join the ids so the effect re-runs on a membership change but not on a
	// fresh array with the same contents, which every panel render produces.
	const idKey = useMemo(
		() => [...new Set(contractIds.filter(Boolean))].sort().join(','),
		[contractIds]
	);

	const provider = useMemo<ContractProvider | null>(() => {
		try {
			return createContractProvider(config);
		} catch {
			// `gqlUrls`/`gqlUrl` unset — the host has no node endpoint, so the
			// update affordance simply never appears.
			return null;
		}
	}, [config]);

	useEffect(() => {
		const ids = idKey ? idKey.split(',') : [];
		if (!enabled || !provider || !username || ids.length === 0) {
			setChain(new Map());
			setPending(new Map());
			setPendingKnown(false);
			setError(null);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setError(null);

		// The two reads are independent: a node too old to answer
		// findPendingContractUpdates should not cost us the contract records.
		void Promise.allSettled([
			provider.getContracts(ids),
			provider.getPendingUpdates(ids)
		]).then(([contracts, pendings]) => {
			if (cancelled) return;
			if (contracts.status === 'fulfilled') {
				setChain(contracts.value);
				setError(null);
			} else {
				setChain(new Map());
				setError(
					contracts.reason instanceof Error
						? contracts.reason.message
						: String(contracts.reason)
				);
			}
			if (pendings.status === 'fulfilled') {
				setPending(pendings.value);
				setPendingKnown(true);
			} else {
				setPending(new Map());
				setPendingKnown(false);
			}
			setLoading(false);
		});

		return () => {
			cancelled = true;
		};
	}, [idKey, enabled, provider, username, refreshSeq]);

	const byContract = useMemo(() => {
		const out: Record<string, ContractUpdateInfo> = {};
		const ids = idKey ? idKey.split(',') : [];
		for (const id of ids) {
			const c = chain.get(id) ?? null;
			const queued = pending.get(id) ?? null;
			// One gate, shared with the dialog that re-checks before it
			// broadcasts, so the button and the broadcast cannot disagree.
			const verdict = evaluateContractUpdate({
				chain: c,
				pending: queued,
				pendingKnown,
				username,
				tag,
				knownCodes
			});
			out[id] = {
				contractId: id,
				chain: c,
				pending: queued,
				pendingKnown,
				...verdict
			};
		}
		return out;
	}, [idKey, chain, pending, pendingKnown, tag, username, knownCodes]);

	return { byContract, loading, error };
}
