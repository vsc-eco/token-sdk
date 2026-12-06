/**
 * Resolving a recipient into the DID a Magi contract stores.
 *
 * The stakes here are higher than ordinary input validation: a contract keys
 * balances on the DID string verbatim, so a wrong string does not fail — it
 * credits an account nobody holds a key for, irreversibly. Mainnet already
 * carries the scar: `btc_mapping` holds entries for BOTH
 * `did:pkh:eip155:1:0x3bb63edd…` and `did:pkh:eip155:1:0x3Bb63EDd…`, one
 * Ethereum address split into two accounts by casing alone.
 */
import { describe, expect, it } from 'vitest';
import {
	resolveMagiAccount,
	normalizeMagiAccount,
	isValidMagiAccount,
	toChecksumAddress,
	buildTokenTransfer,
	buildNftTransfer
} from '../src/index.js';

/** A real address, with its real EIP-55 casing. */
const ADDR_LOWER = '0x3bb63edd3ff0f285997c52d8ee362dd40d3b2aad';
const ADDR_CHECKSUM = '0x3Bb63EDd3Ff0F285997C52D8ee362dd40d3B2AAd';
const BTC_MAINNET_DID_PREFIX = 'did:pkh:bip122:000000000019d6689c085ae165831e93';

describe('toChecksumAddress', () => {
	it('matches EIP-55 for the reference vectors', () => {
		// From EIP-55 itself.
		for (const a of [
			'0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed',
			'0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359',
			'0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB',
			'0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb'
		]) {
			expect(toChecksumAddress(a.toLowerCase())).toBe(a);
		}
	});

	it('is idempotent', () => {
		expect(toChecksumAddress(ADDR_CHECKSUM)).toBe(ADDR_CHECKSUM);
	});
});

describe('resolveMagiAccount — Hive', () => {
	it('accepts the three ways a Hive name is written', () => {
		for (const input of ['alice', '@alice', 'hive:alice', '  alice  ']) {
			const r = resolveMagiAccount(input);
			expect(r).toMatchObject({ ok: true, did: 'hive:alice', kind: 'hive' });
		}
	});

	it('rejects a name that is not a valid Hive username', () => {
		expect(resolveMagiAccount('@NOPE!').ok).toBe(false);
		expect(resolveMagiAccount('a').ok).toBe(false);
	});
});

describe('resolveMagiAccount — Ethereum', () => {
	it('checksums a lowercase address instead of passing the casing through', () => {
		// The whole point: a lowercase paste must NOT become a lowercase DID.
		const r = resolveMagiAccount(ADDR_LOWER);
		expect(r).toMatchObject({ ok: true, kind: 'evm' });
		expect(r.ok && r.did).toBe(`did:pkh:eip155:1:${ADDR_CHECKSUM}`);
	});

	it('accepts an already-checksummed address unchanged', () => {
		const r = resolveMagiAccount(ADDR_CHECKSUM);
		expect(r.ok && r.did).toBe(`did:pkh:eip155:1:${ADDR_CHECKSUM}`);
	});

	it('accepts an ALL-UPPERCASE address — it carries no checksum to fail', () => {
		const r = resolveMagiAccount('0x' + ADDR_LOWER.slice(2).toUpperCase());
		expect(r.ok && r.did).toBe(`did:pkh:eip155:1:${ADDR_CHECKSUM}`);
	});

	it('REFUSES a mixed-case address whose checksum does not verify', () => {
		// One character swapped case: a typo in a pasted address. Silently
		// "fixing" it would send to a different, valid-looking account.
		const typo = ADDR_CHECKSUM.replace('0x3Bb', '0x3BB');
		const r = resolveMagiAccount(typo);
		expect(r.ok).toBe(false);
		expect(!r.ok && r.error).toMatch(/checksum/i);
	});

	it('rejects an address of the wrong length', () => {
		expect(resolveMagiAccount('0x1234').ok).toBe(false);
		expect(resolveMagiAccount(ADDR_LOWER + 'ab').ok).toBe(false);
	});

	it('re-checksums a DID pasted in lowercase', () => {
		const r = resolveMagiAccount(`did:pkh:eip155:1:${ADDR_LOWER}`);
		expect(r.ok && r.did).toBe(`did:pkh:eip155:1:${ADDR_CHECKSUM}`);
	});

	it('refuses a pasted DID whose address fails its checksum', () => {
		const typo = ADDR_CHECKSUM.replace('0x3Bb', '0x3BB');
		expect(resolveMagiAccount(`did:pkh:eip155:1:${typo}`).ok).toBe(false);
	});
});

describe('resolveMagiAccount — Bitcoin', () => {
	it('builds a mainnet DID from a bech32 payment address', () => {
		const r = resolveMagiAccount('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq');
		expect(r).toMatchObject({ ok: true, kind: 'btc' });
		expect(r.ok && r.did).toBe(
			`${BTC_MAINNET_DID_PREFIX}:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq`
		);
	});

	it('builds a mainnet DID from a base58 address', () => {
		const r = resolveMagiAccount('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa');
		expect(r).toMatchObject({ ok: true, kind: 'btc' });
		expect(r.ok && r.did.startsWith(BTC_MAINNET_DID_PREFIX)).toBe(true);
	});

	it('uses the testnet chain hash when told to', () => {
		const r = resolveMagiAccount('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', { btcTestnet: true });
		expect(r.ok && r.did.startsWith('did:pkh:bip122:000000000933ea01ad0ee984209779ba')).toBe(
			true
		);
	});

	it('refuses Taproot — Magi derives no account from one', () => {
		const r = resolveMagiAccount('bc1p5d7rjq7g6rdk2yhzks9smlaqtedr4dekq08ge8ztwac72sfr9rusxg3297');
		expect(r.ok).toBe(false);
		expect(!r.ok && r.error).toMatch(/taproot/i);
	});

	it('passes a fully-written BTC DID through', () => {
		const did = `${BTC_MAINNET_DID_PREFIX}:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq`;
		expect(resolveMagiAccount(did).ok && resolveMagiAccount(did).did).toBe(did);
	});
});

describe('resolveMagiAccount — rejections', () => {
	it('rejects empty input', () => {
		expect(resolveMagiAccount('').ok).toBe(false);
		expect(resolveMagiAccount('   ').ok).toBe(false);
	});

	it('rejects something that is none of the three', () => {
		expect(resolveMagiAccount('not an address!!').ok).toBe(false);
	});
});

describe('normalizeMagiAccount / isValidMagiAccount', () => {
	it('normalize returns the DID', () => {
		expect(normalizeMagiAccount('alice')).toBe('hive:alice');
		expect(normalizeMagiAccount(ADDR_LOWER)).toBe(`did:pkh:eip155:1:${ADDR_CHECKSUM}`);
	});

	it('normalize leaves an unresolvable value alone rather than mangling it', () => {
		// Op builders must not invent a recipient from nonsense a form already
		// rejected; `hive:<nonsense>` would be a real, creditable account.
		expect(normalizeMagiAccount('contract:vsc1Abc')).toBe('contract:vsc1Abc');
	});

	it('isValid agrees with resolve', () => {
		expect(isValidMagiAccount(ADDR_CHECKSUM)).toBe(true);
		expect(isValidMagiAccount('alice')).toBe(true);
		expect(isValidMagiAccount('nope!!')).toBe(false);
	});
});

const CTX = {
	contractId: 'vsc1Brvi4YZHLkocYNAFd7Gf1JpsPjzNnv4i45',
	username: 'alice',
	network: 'vsc-mainnet' as const
};

function payloadOf(bundle: { op: [string, { json: string }] }): Record<string, unknown> {
	return JSON.parse(JSON.parse(bundle.op[1].json).payload);
}

describe('the op builders actually use it', () => {
	it('a token transfer to an 0x address carries the checksummed DID', () => {
		const payload = payloadOf(
			buildTokenTransfer(CTX, { to: ADDR_LOWER, amount: '100' }) as never
		);
		expect(payload.to).toBe(`did:pkh:eip155:1:${ADDR_CHECKSUM}`);
	});

	it('a token transfer to a Hive name is unchanged', () => {
		const payload = payloadOf(buildTokenTransfer(CTX, { to: '@bob', amount: '100' }) as never);
		expect(payload.to).toBe('hive:bob');
	});

	it('an NFT transfer to a Bitcoin address carries the bip122 DID', () => {
		const bundle = buildNftTransfer(CTX as never, {
			to: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
			id: 'card-001',
			amount: 1
		} as never);
		expect(payloadOf(bundle as never).to).toBe(
			`${BTC_MAINNET_DID_PREFIX}:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq`
		);
	});
});
