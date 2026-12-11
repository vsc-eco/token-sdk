import { describe, expect, it } from 'vitest';
import { evaluateContractUpdate } from '../src/contractUpdate.js';
import type { ChainContract } from '../src/contractProvider.js';
import { KNOWN_CONTRACT_CODES, latestContractCode } from '@vsc.eco/token-core';

/**
 * This is the gate the panel's button and the dialog's pre-broadcast re-check
 * both run, so it is the one place where "may this contract be updated" is
 * decided. Each refusal below corresponds to a way the update could go wrong
 * on chain, not to a UI preference.
 */

const OWNER = 'tibfox';
const LATEST_TOKEN = latestContractCode('token')!;
const OLDER_TOKEN = KNOWN_CONTRACT_CODES.filter((c) => c.tag === 'token')[1];
const LATEST_NFT = latestContractCode('nft')!;

function contract(over: Partial<ChainContract> = {}): ChainContract {
	return {
		id: 'vsc1BchqdhW5EWMqqJ8wmFYp7bancJu63BTg8b',
		code: OLDER_TOKEN.cid,
		name: 'Fernlet',
		description: 'marketplace',
		creator: `hive:${OWNER}`,
		owner: `hive:${OWNER}`,
		runtime: 'go',
		creationHeight: 106262635,
		activationHeight: 106262635,
		activationTs: null,
		proposer: `hive:${OWNER}`,
		...over
	};
}

const base = { username: OWNER, tag: 'token' as const, pendingKnown: true };

describe('evaluateContractUpdate', () => {
	it('allows an owned contract on an older published build', () => {
		const v = evaluateContractUpdate({ ...base, chain: contract() });
		expect(v.reason).toBeNull();
		expect(v.eligible).toBe(true);
		expect(v.isChainOwner).toBe(true);
		expect(v.status.latest?.cid).toBe(LATEST_TOKEN.cid);
	});

	it('matches the owner through the hive: prefix and case', () => {
		expect(
			evaluateContractUpdate({
				...base,
				username: '@TibFox',
				chain: contract({ owner: 'hive:tibfox' })
			}).eligible
		).toBe(true);
	});

	it('refuses when no wallet is connected', () => {
		const v = evaluateContractUpdate({ ...base, username: undefined, chain: contract() });
		expect(v.reason).toMatch(/Connect a wallet/);
	});

	it('refuses when the node has no record of the contract', () => {
		expect(evaluateContractUpdate({ ...base, chain: null }).reason).toMatch(/no record/);
	});

	it('refuses when the chain-level owner is someone else', () => {
		// The contract's own admin account can be the user while the chain
		// owner is not — and only the chain owner can sign an update.
		const v = evaluateContractUpdate({
			...base,
			chain: contract({ owner: 'hive:someoneelse' })
		});
		expect(v.isChainOwner).toBe(false);
		expect(v.reason).toMatch(/hive:someoneelse/);
		expect(v.reason).toMatch(/chain-level owner/);
	});

	it('refuses bytecode that is not one of our builds', () => {
		// 3Speak Points, live on mainnet: its own contract, not ours.
		const v = evaluateContractUpdate({
			...base,
			chain: contract({
				code: 'bafkreihuz3nrahlv3ljotdnou57v2xkp7tvij7d4p7hp6oodcg3xmvbfhq'
			})
		});
		expect(v.reason).toMatch(/not a published build/);
	});

	it('refuses an NFT build sitting under the token tag', () => {
		const v = evaluateContractUpdate({ ...base, chain: contract({ code: LATEST_NFT.cid }) });
		expect(v.reason).toMatch(/not a published build/);
	});

	it('refuses a contract already on the newest build', () => {
		const v = evaluateContractUpdate({
			...base,
			chain: contract({ code: LATEST_TOKEN.cid })
		});
		expect(v.reason).toMatch(/already runs the newest/);
	});

	it('refuses while another update is queued, naming the activation height', () => {
		const v = evaluateContractUpdate({
			...base,
			chain: contract(),
			pending: contract({ code: LATEST_TOKEN.cid, activationHeight: 111057600 })
		});
		expect(v.reason).toMatch(/already queued/);
		expect(v.reason).toMatch(/111057600/);
		expect(v.reason).toMatch(/cancel_contract_update/);
	});

	it('refuses when it could not find out whether one is queued', () => {
		// Not a detail to shrug off: a second update reverts the first, so an
		// unanswered query is a blocker rather than a default-to-yes.
		const v = evaluateContractUpdate({ ...base, pendingKnown: false, chain: contract() });
		expect(v.reason).toMatch(/Could not check/);
	});

	it('defaults pendingKnown to false, so a caller cannot forget it', () => {
		const v = evaluateContractUpdate({
			username: OWNER,
			tag: 'token',
			chain: contract()
		});
		expect(v.eligible).toBe(false);
	});

	it('recognises a host-registered fork, and targets the fork\'s own newer build', () => {
		const forkOld = {
			...OLDER_TOKEN,
			cid: 'bafkreiforkoldbuild',
			repo: 'someone/their-token-fork',
			commit: 'a'.repeat(40),
			date: '2026-06-01'
		};
		const forkNew = {
			...forkOld,
			cid: 'bafkreiforknewbuild',
			commit: 'b'.repeat(40),
			date: '2026-07-01'
		};
		const chain = contract({ code: forkOld.cid });

		// Unregistered: unrecognised bytecode, so no update offered.
		expect(evaluateContractUpdate({ ...base, chain }).reason).toMatch(
			/not a published build/
		);

		// Registered with a newer sibling: offered, and the target is theirs.
		const v = evaluateContractUpdate({ ...base, chain, knownCodes: [forkOld, forkNew] });
		expect(v.eligible).toBe(true);
		expect(v.status.latest?.cid).toBe(forkNew.cid);

		// Registered alone: nothing newer of THEIR source, and ours is not a
		// substitute — different storage layout, different ABI.
		const alone = evaluateContractUpdate({ ...base, chain, knownCodes: [forkOld] });
		expect(alone.eligible).toBe(false);
		expect(alone.reason).toMatch(/already runs the newest/);
	});

	it('reports owner mismatch before provenance, so the message is the useful one', () => {
		const v = evaluateContractUpdate({
			...base,
			chain: contract({ owner: 'hive:someoneelse', code: 'bafkreinotours' })
		});
		expect(v.reason).toMatch(/Only the contract's owner/);
	});
});
