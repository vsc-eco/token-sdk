/**
 * Resolving a Magi account identifier.
 *
 * A Magi account is not always a Hive name. The chain identifies accounts by
 * DID, and three families reach the same contracts:
 *
 *   - `hive:<username>`                       — a Hive account
 *   - `did:pkh:eip155:1:<0x address>`         — an Ethereum wallet
 *   - `did:pkh:bip122:<chain hash>:<address>` — a Bitcoin wallet
 *
 * Token and NFT contracts store balances under this string and compare it
 * BYTE FOR BYTE. Nothing downstream normalises it, so getting the string
 * wrong does not fail — it credits an account nobody controls.
 *
 * ## Why the EIP-55 checksum is not optional
 *
 * `0xabc…` and `0xAbC…` are the same Ethereum address but two different
 * strings, hence two different Magi accounts. This is not hypothetical:
 * mainnet's `btc_mapping` contract holds balances for
 * `did:pkh:eip155:1:0x3bb63edd3ff0f285997c52d8ee362dd40d3b2aad` AND for
 * `did:pkh:eip155:1:0x3Bb63EDd3Ff0F285997C52D8ee362dd40d3B2AAd` — one address,
 * two accounts, because something wrote the lowercase form once.
 *
 * A wallet login derives its DID from the checksummed address, so that is the
 * one a recipient can actually see and spend. Everything here therefore
 * re-checksums an EVM address rather than trusting the caller's casing, and a
 * MIXED-case address whose checksum does not verify is refused outright: that
 * is a typo in an address someone pasted, and sending to it burns the tokens.
 */

import { keccak_256 } from '@noble/hashes/sha3.js';
import { isValidHiveUsername } from './vsc.js';

/** Bitcoin mainnet CAIP-2 id: the first 32 hex chars of the genesis hash. */
export const BTC_MAINNET_CAIP = '000000000019d6689c085ae165831e93';
/** Bitcoin testnet CAIP-2 id. */
export const BTC_TESTNET_CAIP = '000000000933ea01ad0ee984209779ba';

const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
/** Base58 P2PKH / P2SH (`1…`, `3…`, testnet `m`/`n`/`2…`). */
const BTC_BASE58 = /^[123mn][a-km-zA-HJ-NP-Z1-9]{25,39}$/;
/** Bech32 P2WPKH / P2WSH. `bc1p…`/`tb1p…` (Taproot) is matched here but
 *  rejected below: the node derives a Magi identity for P2PKH/P2SH/P2WPKH
 *  only, so a Taproot recipient would own nothing. */
const BTC_BECH32 = /^(bc1|tb1)[02-9ac-hj-np-z]{8,87}$/;

export type MagiAccountKind = 'hive' | 'evm' | 'btc' | 'other';

export type ResolvedAccount = {
	/** The DID to put on chain. */
	did: string;
	kind: MagiAccountKind;
	/** The address or username, for display. */
	label: string;
};

export type AccountResolution =
	| ({ ok: true } & ResolvedAccount)
	| { ok: false; error: string };

/** EIP-55: re-case an address from the keccak hash of its lowercase hex. */
export function toChecksumAddress(address: string): string {
	const hex = address.replace(/^0x/, '').toLowerCase();
	const hash = keccak_256(new TextEncoder().encode(hex));
	let out = '0x';
	for (let i = 0; i < hex.length; i++) {
		// One hash BYTE covers two hex characters; the high nibble decides the
		// first, the low nibble the second.
		const nibble = i % 2 === 0 ? hash[i >> 1] >> 4 : hash[i >> 1] & 0x0f;
		out += nibble >= 8 ? hex[i].toUpperCase() : hex[i];
	}
	return out;
}

/** True when an address carries a checksum at all (not all one case). */
function hasChecksumCasing(address: string): boolean {
	const hex = address.slice(2);
	return hex !== hex.toLowerCase() && hex !== hex.toUpperCase();
}

/** A Hive username, without the `@` or `hive:` the user may have typed. */
function bareHive(input: string): string {
	return input.replace(/^@/, '').replace(/^hive:/, '');
}

/**
 * Resolve anything a user might type or paste into the DID the chain uses.
 *
 * Returns a reason rather than throwing, because every caller here is a form
 * field that wants to show one.
 *
 * `btcTestnet` picks which Bitcoin chain a bare BTC address belongs to; it
 * should follow the network the app is on, exactly as the rest of the stack
 * chooses its Bitcoin network. A fully-written `did:pkh:bip122:…` carries its
 * own chain hash and ignores this.
 */
export function resolveMagiAccount(
	input: string,
	opts: { btcTestnet?: boolean } = {}
): AccountResolution {
	const raw = (input ?? '').trim();
	if (!raw) return { ok: false, error: 'Enter a recipient.' };

	// Already a DID. Pass it through rather than rebuilding it — it may name a
	// chain or a method this function does not know about, and the user who
	// pasted a full DID meant that exact string.
	if (raw.startsWith('did:pkh:')) {
		const parts = raw.split(':');
		const address = parts[parts.length - 1];
		if (raw.startsWith('did:pkh:eip155:')) {
			if (!EVM_ADDRESS.test(address)) {
				return { ok: false, error: 'That EVM DID does not end in a valid 0x address.' };
			}
			// Re-checksum even here: a DID copied out of a block explorer that
			// lower-cased it would otherwise address a different account.
			const checksummed = toChecksumAddress(address);
			if (hasChecksumCasing(address) && address !== checksummed) {
				return {
					ok: false,
					error: 'That address fails its EIP-55 checksum — it has a typo in it.'
				};
			}
			return {
				ok: true,
				did: `${parts.slice(0, -1).join(':')}:${checksummed}`,
				kind: 'evm',
				label: checksummed
			};
		}
		if (raw.startsWith('did:pkh:bip122:')) {
			return { ok: true, did: raw, kind: 'btc', label: address };
		}
		// A `did:pkh:` on some other chain. Magi has no account derivation for
		// it today, but the string is a well-formed DID and the person pasting
		// it meant that exact account, so it is passed through rather than
		// refused on a guess about which methods exist.
		return { ok: true, did: raw, kind: 'other', label: address };
	}

	if (raw.startsWith('hive:') || raw.startsWith('@')) {
		const bare = bareHive(raw);
		if (!isValidHiveUsername(bare)) {
			return { ok: false, error: `"${bare}" is not a valid Hive username.` };
		}
		return { ok: true, did: `hive:${bare}`, kind: 'hive', label: bare };
	}

	if (EVM_ADDRESS.test(raw)) {
		const checksummed = toChecksumAddress(raw);
		// Mixed case means the sender pasted a checksummed address. If it does
		// not verify, a character is wrong — refuse rather than silently
		// "correcting" it to a valid-looking address nobody owns.
		if (hasChecksumCasing(raw) && raw !== checksummed) {
			return {
				ok: false,
				error: 'That address fails its EIP-55 checksum — check it for a typo.'
			};
		}
		return {
			ok: true,
			did: `did:pkh:eip155:1:${checksummed}`,
			kind: 'evm',
			label: checksummed
		};
	}

	if (BTC_BECH32.test(raw) || BTC_BASE58.test(raw)) {
		if (/^(bc1p|tb1p)/i.test(raw)) {
			return {
				ok: false,
				error:
					'Magi cannot derive an account from a Taproot (bc1p…) address. Use a payment ' +
					'address — one starting bc1q, 1 or 3.'
			};
		}
		const testnet = opts.btcTestnet ?? /^(tb1|[mn2])/.test(raw);
		const caip = testnet ? BTC_TESTNET_CAIP : BTC_MAINNET_CAIP;
		return { ok: true, did: `did:pkh:bip122:${caip}:${raw}`, kind: 'btc', label: raw };
	}

	// Bare word: the only remaining thing it can be is a Hive username.
	if (isValidHiveUsername(raw)) {
		return { ok: true, did: `hive:${raw}`, kind: 'hive', label: raw };
	}
	return {
		ok: false,
		error: 'Not a Hive username, an Ethereum address, or a Bitcoin address.'
	};
}

/** `resolveMagiAccount`'s DID, or the input untouched when it does not
 *  resolve. For op builders, which must not throw on a value a form has
 *  already validated. */
export function normalizeMagiAccount(input: string, opts: { btcTestnet?: boolean } = {}): string {
	const res = resolveMagiAccount(input, opts);
	return res.ok ? res.did : (input ?? '').trim();
}

/** True when `input` names an account any Magi contract can credit. */
export function isValidMagiAccount(input: string, opts: { btcTestnet?: boolean } = {}): boolean {
	return resolveMagiAccount(input, opts).ok;
}
