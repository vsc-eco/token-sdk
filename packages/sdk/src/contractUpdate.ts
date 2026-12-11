import {
	contractCodeStatus,
	type ContractCodeStatus,
	type ContractCodeTag,
	type KnownContractCode
} from '@vsc.eco/token-core';
import type { ChainContract } from './contractProvider.js';

export interface ContractUpdateInput {
	/** The chain's record of the contract, or `null` if the node has none. */
	chain: ChainContract | null;
	/** An update already queued for it, or `null` if none is. */
	pending?: ChainContract | null;
	/**
	 * Whether the pending-update query actually answered. `false` means
	 * "nothing is queued" is an assumption, which is not good enough: a second
	 * update silently reverts the first.
	 */
	pendingKnown?: boolean;
	/** The connected account. */
	username?: string;
	/** Which contract this is meant to be. */
	tag: ContractCodeTag;
	/** Extra published builds to recognise. */
	knownCodes?: readonly KnownContractCode[];
}

export interface ContractUpdateEligibility {
	/** Where the live bytecode sits in the published build history. */
	status: ContractCodeStatus;
	/** `true` when the connected user is the chain-level owner. */
	isChainOwner: boolean;
	/** `true` when an update can be offered right now. */
	eligible: boolean;
	/** Why not, in one sentence, when `eligible` is false. */
	reason: string | null;
}

function bare(account: string | null | undefined): string {
	return (account ?? '').replace(/^(@|hive:)+/, '').trim().toLowerCase();
}

/**
 * The single gate for "can this contract be updated from here", so the panel
 * affordance and the dialog that re-checks before broadcasting cannot drift
 * apart.
 *
 * Each `false` has a distinct reason behind it:
 *
 *   - **Not the owner.** `vsc.update_contract` is authorised by the contract
 *     record's owner. That is not necessarily the admin account the contract
 *     keeps in its own state — our token and NFT contracts both set one at
 *     init, and the two diverge as soon as either is transferred alone.
 *   - **Unrecognised code.** Replacing bytecode we did not publish with our
 *     source is not an upgrade; it is a different storage layout and a
 *     different ABI under whatever that contract holds.
 *   - **Already newest.** Nothing to ship, and a no-op update still costs
 *     10 HBD and two days.
 *   - **Something queued.** Overlapping timelock windows clobber each other:
 *     the chain builds each update from the version active at the time, so the
 *     later row carries the older code forward and, maturing last, wins.
 */
export function evaluateContractUpdate(
	input: ContractUpdateInput
): ContractUpdateEligibility {
	const { chain, pending = null, pendingKnown = false, username, tag, knownCodes = [] } = input;
	const status = contractCodeStatus(chain?.code ?? null, tag, knownCodes);
	const userBare = bare(username);
	const ownerBare = bare(chain?.owner);
	const isChainOwner = !!userBare && !!ownerBare && ownerBare === userBare;

	let reason: string | null = null;
	if (!userBare) {
		reason = 'Connect a wallet first.';
	} else if (!chain) {
		reason = 'The node has no record of this contract.';
	} else if (!isChainOwner) {
		reason =
			`Only the contract's owner can update it, and that is ${chain.owner ?? 'another account'}. ` +
			"That is the chain-level owner, which is not always the admin account the contract itself stores.";
	} else if (!status.known) {
		reason =
			"This contract's code is not a published build of one of our contract repos. " +
			'Updating it would replace its bytecode with source it was never built from — a ' +
			'different storage layout and a different ABI — so it is not offered.';
	} else if (!status.latest) {
		reason = 'No published build is available to update to.';
	} else if (!status.updateAvailable) {
		reason = 'This contract already runs the newest published build.';
	} else if (pending) {
		reason =
			`An update for this contract is already queued and activates at height ${pending.activationHeight ?? '?'}. ` +
			'Queueing a second one would revert the first: the chain builds each update from the ' +
			'version that is active now, so the later row carries the older code forward and wins. ' +
			'Wait for the queued update, or cancel it with vsc.cancel_contract_update.';
	} else if (!pendingKnown) {
		reason =
			'Could not check whether an update is already queued for this contract. Two ' +
			'overlapping updates clobber each other, so this stops here rather than risk ' +
			'reverting one.';
	}

	return { status, isChainOwner, eligible: reason === null, reason };
}
