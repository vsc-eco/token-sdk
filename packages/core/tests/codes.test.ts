import { describe, expect, it } from 'vitest';
import {
	KNOWN_CONTRACT_CODES,
	contractCodeStatus,
	findKnownContractCode,
	isKnownContractCode,
	knownContractCodes,
	latestContractCode,
	type KnownContractCode
} from '../src/codes/index.js';

/**
 * The manifest is the whole basis for offering a contract update, so these
 * tests pin it against what is actually on Magi mainnet rather than against
 * itself. The CIDs below were read off chain with
 * `findContract(filterOptions: { byId: … }) { code }` on 2026-12-11.
 */

/** Live mainnet contracts that ARE builds of our repos. */
const OURS = {
	'DIY token': {
		cid: 'bafkreif54dlwnxkcxqv4wdogpkiwwhqubw3446xvfd7g34v4j7drwipxgu',
		tag: 'token' as const,
		repo: 'vsc-eco/magi_token-contract'
	},
	'Fernlet token': {
		cid: 'bafkreie6nnqd5cijnx3zkwfwgahx4hdiq6mk3tnmzbtkbc4ulkwipplefq',
		tag: 'token' as const,
		repo: 'vsc-eco/magi_token-contract'
	},
	STARPRO: {
		cid: 'bafkreigit7odgflhhjzdcgu3vxd2emaa34oipbds44n6mnpxhib2gebvbu',
		tag: 'token' as const,
		repo: 'vsc-eco/magi_token-contract'
	},
	'okinoko / DIYHub / Fernlet NFTs': {
		cid: 'bafkreifxrcy6fdnbcjlxlaqdyq6fuestaxwjljuimtvzlswfrkir6l5a4e',
		tag: 'nft' as const,
		repo: 'vsc-eco/magi_nft-contract'
	},
	'Dead Pets Society': {
		cid: 'bafkreiclrmonvc5h53qgk3t2kpail5fggz2f6sv7wq4bnhkc5igdj4qciy',
		tag: 'nft' as const,
		repo: 'vsc-eco/magi_nft-contract'
	},
	'Trans.Ex': {
		cid: 'bafkreidr2ylwc7r4jilauhmrjrzgpoahfk76pxdgivqxiwvk5tduwespce',
		tag: 'nft' as const,
		repo: 'vsc-eco/magi_nft-contract'
	}
};

/**
 * Live mainnet contracts that are NOT ours. Each one must stay unrecognised:
 * offering to replace a fork's bytecode with our source would change its
 * storage layout and its ABI under whatever it holds.
 */
const NOT_OURS = {
	'LasseCash / LC15 (forked token)':
		'bafkreiggvrpe2flbyu4rs63k4tn3npxy75md2ku7gfblwqbhe7kytzauem',
	'3Speak Points (its own contract)':
		'bafkreihuz3nrahlv3ljotdnou57v2xkp7tvij7d4p7hp6oodcg3xmvbfhq',
	'Lumen Creator Tokens (matches no commit of the NFT repo)':
		'bafkreia2lumlku2qvq6hgqztvl64wxhzxpcyurgsapayaj54cdrn7gw7i4'
};

describe('KNOWN_CONTRACT_CODES, against mainnet', () => {
	for (const [label, c] of Object.entries(OURS)) {
		it(`places ${label}`, () => {
			const entry = findKnownContractCode(c.cid);
			expect(entry, `${c.cid} should be in the manifest`).not.toBeNull();
			expect(entry!.tag).toBe(c.tag);
			expect(entry!.repo).toBe(c.repo);
			expect(entry!.commit).toMatch(/^[0-9a-f]{40}$/);
		});
	}

	for (const [label, cid] of Object.entries(NOT_OURS)) {
		it(`leaves ${label} unrecognised`, () => {
			expect(isKnownContractCode(cid)).toBe(false);
		});
	}
});

describe('manifest shape', () => {
	it('has no duplicate CIDs', () => {
		const cids = KNOWN_CONTRACT_CODES.map((e) => e.cid);
		expect(new Set(cids).size).toBe(cids.length);
	});

	it('covers both contracts', () => {
		expect(knownContractCodes('token').length).toBeGreaterThan(0);
		expect(knownContractCodes('nft').length).toBeGreaterThan(0);
	});

	it('is ordered newest first within each contract', () => {
		for (const tag of ['token', 'nft'] as const) {
			const dates = knownContractCodes(tag).map((e) => e.date);
			expect([...dates].sort().reverse()).toEqual(dates);
		}
	});

	it('names one toolchain per entry and a plausible CID', () => {
		for (const e of KNOWN_CONTRACT_CODES) {
			expect(e.cid, e.cid).toMatch(/^bafkrei[a-z2-7]{45,}$/);
			expect(e.toolchain).toContain('tinygo');
			expect(e.commits).toBeGreaterThan(0);
			expect(e.size).toBeGreaterThan(1000);
			expect(e.branch).toBe('main');
		}
	});
});

describe('contractCodeStatus', () => {
	const current = OURS['Fernlet token'].cid;

	it('says how far behind a known build is, and that an update exists', () => {
		const s = contractCodeStatus(current, 'token');
		expect(s.known?.cid).toBe(current);
		expect(s.latest?.cid).toBe(latestContractCode('token')!.cid);
		expect(s.buildsBehind).toBeGreaterThan(0);
		expect(s.commitsBehind).toBeGreaterThan(0);
		expect(s.updateAvailable).toBe(true);
	});

	it('reports the newest build as up to date', () => {
		const latest = latestContractCode('token')!;
		const s = contractCodeStatus(latest.cid, 'token');
		expect(s.buildsBehind).toBe(0);
		expect(s.commitsBehind).toBe(0);
		expect(s.updateAvailable).toBe(false);
	});

	it('refuses to recognise the token contract as an NFT one', () => {
		// The gate is per contract: rolling a token contract forward to the
		// NFT build would be an overwrite, not an upgrade.
		const s = contractCodeStatus(current, 'nft');
		expect(s.known).toBeNull();
		expect(s.updateAvailable).toBe(false);
		expect(s.buildsBehind).toBeNull();
	});

	it('has nothing to say about bytecode it cannot place', () => {
		const s = contractCodeStatus(NOT_OURS['3Speak Points (its own contract)'], 'token');
		expect(s.known).toBeNull();
		expect(s.commitsBehind).toBeNull();
		expect(s.updateAvailable).toBe(false);
	});

	it('treats a missing code as unknown rather than throwing', () => {
		expect(contractCodeStatus(null, 'token').known).toBeNull();
		expect(contractCodeStatus(undefined, 'nft').updateAvailable).toBe(false);
	});
});

describe('the update target is scoped to the live code\'s own repo', () => {
	const ourOlder = KNOWN_CONTRACT_CODES.filter((e) => e.tag === 'token')[1];

	const forkOld: KnownContractCode = {
		cid: 'bafkreiforkoldforkoldforkoldforkoldforkoldforkoldforkoldfork',
		repo: 'someone/their-token-fork',
		branch: 'main',
		commit: 'a'.repeat(40),
		date: '2026-06-01',
		subject: 'their first build',
		commits: 1,
		size: 60000,
		tag: 'token',
		toolchain: 'tinygo-0.39.0/go1.25.0/wabt-1.0.36'
	};
	const forkNew: KnownContractCode = {
		...forkOld,
		cid: 'bafkreiforknewforknewforknewforknewforknewforknewforknewfork',
		commit: 'b'.repeat(40),
		date: '2026-07-01',
		subject: 'their second build'
	};

	it("offers a fork's contract the fork's newer build, never ours", () => {
		const s = contractCodeStatus(forkOld.cid, 'token', [forkOld, forkNew]);
		expect(s.latest?.cid).toBe(forkNew.cid);
		expect(s.latest?.repo).toBe('someone/their-token-fork');
		expect(s.updateAvailable).toBe(true);
	});

	it("does not offer our build to a fork that has nothing newer", () => {
		// The dangerous case: our repo has newer builds, but rolling a fork
		// onto them would replace its storage layout and ABI wholesale.
		const s = contractCodeStatus(forkOld.cid, 'token', [forkOld]);
		expect(s.known?.cid).toBe(forkOld.cid);
		expect(s.latest?.cid).toBe(forkOld.cid);
		expect(s.updateAvailable).toBe(false);
	});

	it('still offers our own contracts our newest build', () => {
		const s = contractCodeStatus(ourOlder.cid, 'token', [forkOld, forkNew]);
		expect(s.latest?.repo).toBe('vsc-eco/magi_token-contract');
		expect(s.updateAvailable).toBe(true);
	});

	it('orders builds by date, not by argument position', () => {
		// A host entry does not become "latest" just by being passed in.
		expect(latestContractCode('token', [forkOld])!.repo).toBe(
			'vsc-eco/magi_token-contract'
		);
	});
});

describe('host-supplied builds', () => {
	const fork: KnownContractCode = {
		cid: 'bafkreiforkforkforkforkforkforkforkforkforkforkforkforkfork',
		repo: 'someone/their-token-fork',
		branch: 'main',
		commit: 'f'.repeat(40),
		date: '2026-12-31',
		subject: 'their build',
		commits: 1,
		size: 60000,
		tag: 'token',
		toolchain: 'tinygo-0.39.0/go1.25.0/wabt-1.0.36'
	};

	it('recognises an extra build the host registers', () => {
		expect(isKnownContractCode(fork.cid)).toBe(false);
		expect(isKnownContractCode(fork.cid, [fork])).toBe(true);
	});

	it('lets a host entry shadow a manifest one', () => {
		const shadow = { ...fork, cid: OURS.STARPRO.cid };
		expect(findKnownContractCode(shadow.cid, [shadow])!.repo).toBe(
			'someone/their-token-fork'
		);
	});

	it('puts a newer host build at the head of the list', () => {
		expect(latestContractCode('token', [fork])!.cid).toBe(fork.cid);
	});

	it('does not leak host builds into the other contract', () => {
		expect(knownContractCodes('nft', [fork]).some((e) => e.cid === fork.cid)).toBe(false);
	});
});
