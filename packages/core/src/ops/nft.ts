import type { CustomJsonOp, MagiNetwork, VscCall } from '../types/index.js';
import { buildVscCallOp } from './vsc.js';
// See the note in token.ts: an NFT recipient can be an Ethereum or Bitcoin
// wallet, and the contract stores the DID it is handed without normalising it.
import { normalizeMagiAccount } from './account.js';

/**
 * Operation builders for the Magi NFT (ERC-1155) contract.
 *
 * Each function returns a tuple: `{ op, call }`.
 *  - `op`: the ready-to-broadcast Hive `custom_json` operation.
 *  - `call`: the inner `vsc.call` payload — useful when broadcasting via
 *    `aioha.vscCallContract(contractId, action, payload, rcLimit, intents, keyType)`
 *    instead of `signAndBroadcastTx(ops, keyType)`.
 *
 * The split lets headless integrators pick whichever signing path they prefer.
 */

export interface NftOpBundle {
	op: CustomJsonOp;
	call: VscCall;
}

export interface NftOpContext {
	contractId: string;
	username: string;
	network: MagiNetwork;
}

function bundle(ctx: NftOpContext, action: string, payload: Record<string, unknown>, rcLimit?: number): NftOpBundle {
	const call: VscCall = {
		contractId: ctx.contractId,
		action,
		payload,
		rcLimit: rcLimit ?? 10000,
		intents: []
	};
	return {
		call,
		op: buildVscCallOp({ username: ctx.username, network: ctx.network, call })
	};
}

/** Initialize a new NFT contract (called once after deploy). Owner-only. */
export interface NftInitParams {
	name: string;
	symbol: string;
	baseUri?: string;
	trackMinted?: boolean;
	/**
	 * Optional `collection_metadata` blob. Pass either a JSON string or
	 * a plain object - both end up on the wire as a raw JSON value
	 * under the `metadata` key, matching what the contract's tinyjson
	 * unmarshaler expects (it reads the raw bytes via `in.Raw()`, so
	 * `{"metadata":"{...}"}` would be stored as the literal string
	 * `"{...}"`, NOT as an object - hence we inject objects directly).
	 *
	 * Convention from okinoko-terminal's NftInitPopup:
	 * `{description, icon}` for the simple case, free-form for custom.
	 */
	metadata?: string | Record<string, unknown>;
}

/**
 * Convert an object-or-string metadata input into the object form the
 * contract expects on the wire. Returns `undefined` for empties so
 * callers can drop the key entirely.
 */
function toMetadataObject(
	v: string | Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
	if (v === undefined) return undefined;
	if (typeof v === 'object') {
		return Object.keys(v).length > 0 ? v : undefined;
	}
	const trimmed = v.trim();
	if (!trimmed) return undefined;
	try {
		const parsed = JSON.parse(trimmed);
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		/* fall through */
	}
	throw new Error(
		'metadata must be a plain JSON object (got non-object or invalid JSON).'
	);
}

export function buildNftInit(ctx: NftOpContext, p: NftInitParams): NftOpBundle {
	const payload: Record<string, unknown> = {
		name: p.name,
		symbol: p.symbol,
		baseUri: p.baseUri ?? '',
		trackMinted: p.trackMinted ?? false
	};
	const meta = toMetadataObject(p.metadata);
	if (meta) payload.metadata = meta;
	return bundle(ctx, 'init', payload);
}

/** Mint a single token id (in `amount` copies). Contract owner only. */
export interface NftMintParams {
	to: string;
	id: string;
	amount: number;
	maxSupply?: number;
	soulbound?: boolean;
	/**
	 * Per-token properties. Same wire treatment as collection metadata:
	 * the contract reads this key via `in.Raw()`, so the JSON object
	 * goes on the wire as a raw object - NOT as a stringified string.
	 * Pass either a plain object or a JSON string (parsed and re-injected
	 * as an object). Convention: `{name, description, image}` for the
	 * simple case, free-form for custom.
	 */
	properties?: string | Record<string, unknown>;
	propertiesTemplate?: string;
	data?: string;
}
export function buildNftMint(ctx: NftOpContext, p: NftMintParams): NftOpBundle {
	const payload: Record<string, unknown> = {
		to: normalizeMagiAccount(p.to),
		id: p.id,
		amount: p.amount,
		data: p.data ?? ''
	};
	if (p.maxSupply !== undefined) payload.maxSupply = p.maxSupply;
	if (p.soulbound !== undefined) payload.soulbound = p.soulbound;
	const props = toMetadataObject(p.properties);
	if (props) payload.properties = props;
	if (p.propertiesTemplate !== undefined) payload.propertiesTemplate = p.propertiesTemplate;
	return bundle(ctx, 'mint', payload);
}

/**
 * Transfer an existing token id from `from` to `to`. The caller must equal
 * `from` OR be approved for all of `from`'s tokens (setApprovalForAll).
 */
export interface NftTransferParams {
	from: string;
	to: string;
	tokenId: string;
	amount: number;
	data?: string;
}
export function buildNftTransfer(ctx: NftOpContext, p: NftTransferParams): NftOpBundle {
	return bundle(ctx, 'safeTransferFrom', {
		from: normalizeMagiAccount(p.from),
		to: normalizeMagiAccount(p.to),
		id: p.tokenId,
		amount: p.amount,
		data: p.data ?? ''
	});
}

/** Batch transfer multiple token ids in one tx. `ids` and `amounts` align by index. */
export interface NftBatchTransferParams {
	from: string;
	to: string;
	ids: string[];
	amounts: number[];
	data?: string;
}
export function buildNftBatchTransfer(ctx: NftOpContext, p: NftBatchTransferParams): NftOpBundle {
	if (p.ids.length !== p.amounts.length) {
		throw new Error('buildNftBatchTransfer: ids.length must equal amounts.length');
	}
	return bundle(ctx, 'safeBatchTransferFrom', {
		from: normalizeMagiAccount(p.from),
		to: normalizeMagiAccount(p.to),
		ids: p.ids,
		amounts: p.amounts,
		data: p.data ?? ''
	});
}

/** Burn `amount` of `tokenId` from `from`'s balance. Caller must equal `from`. */
export interface NftBurnParams {
	from: string;
	tokenId: string;
	amount: number;
}
export function buildNftBurn(ctx: NftOpContext, p: NftBurnParams): NftOpBundle {
	return bundle(ctx, 'burn', {
		from: normalizeMagiAccount(p.from),
		id: p.tokenId,
		amount: p.amount
	});
}

/** Burn multiple token ids in one tx. */
export interface NftBurnBatchParams {
	from: string;
	ids: string[];
	amounts: number[];
}
export function buildNftBurnBatch(ctx: NftOpContext, p: NftBurnBatchParams): NftOpBundle {
	if (p.ids.length !== p.amounts.length) {
		throw new Error('buildNftBurnBatch: ids.length must equal amounts.length');
	}
	return bundle(ctx, 'burnBatch', {
		from: normalizeMagiAccount(p.from),
		ids: p.ids,
		amounts: p.amounts
	});
}

/** Approve / revoke an operator for ALL of caller's tokens. */
export interface NftSetApprovalForAllParams {
	operator: string;
	approved: boolean;
}
export function buildNftSetApprovalForAll(ctx: NftOpContext, p: NftSetApprovalForAllParams): NftOpBundle {
	return bundle(ctx, 'setApprovalForAll', {
		operator: normalizeMagiAccount(p.operator),
		approved: p.approved
	});
}

/** Approve a spender for a specific token id, up to `amount` units. */
export interface NftApproveParams {
	spender: string;
	tokenId: string;
	amount: number;
}
export function buildNftApprove(ctx: NftOpContext, p: NftApproveParams): NftOpBundle {
	return bundle(ctx, 'approve', {
		spender: normalizeMagiAccount(p.spender),
		id: p.tokenId,
		amount: p.amount
	});
}

/** Owner-only: set token-specific URI. */
export function buildNftSetUri(ctx: NftOpContext, p: { tokenId: string; uri: string }): NftOpBundle {
	return bundle(ctx, 'setURI', { id: p.tokenId, uri: p.uri });
}

/** Owner-only: set the contract-wide base URI. */
export function buildNftSetBaseUri(ctx: NftOpContext, p: { baseUri: string }): NftOpBundle {
	return bundle(ctx, 'setBaseURI', { baseUri: p.baseUri });
}

/**
 * Owner-only: set per-token properties JSON. Same wire format as
 * `mint`'s `properties` field - the contract reads via `in.Raw()`,
 * so the payload's `properties` key carries a raw JSON object,
 * NOT a stringified-JSON-string.
 */
export function buildNftSetProperties(
	ctx: NftOpContext,
	p: { tokenId: string; properties: string | Record<string, unknown> }
): NftOpBundle {
	const props = toMetadataObject(p.properties);
	if (!props) {
		throw new Error('setProperties: `properties` must be a non-empty JSON object.');
	}
	return bundle(ctx, 'setProperties', { id: p.tokenId, properties: props });
}

/**
 * Owner-only: set the JSON metadata blob describing the whole
 * collection. Same wire format as `init`'s `metadata` field - the
 * contract's tinyjson reads `metadata` as raw JSON bytes, so the
 * payload must be `{"metadata":{...}}` with `metadata` as a raw
 * object, NOT `{"metadata":"{...}"}` (which would store the literal
 * stringified form including the quotes). Accepts a plain object OR
 * a JSON string (parsed and re-injected as an object).
 */
export function buildNftSetCollectionMetadata(
	ctx: NftOpContext,
	p: { metadata: string | Record<string, unknown> }
): NftOpBundle {
	const meta = toMetadataObject(p.metadata);
	if (!meta) {
		throw new Error('setCollectionMetadata: `metadata` is required and must be a JSON object.');
	}
	return bundle(ctx, 'setCollectionMetadata', { metadata: meta });
}

/** Owner-only: hand the contract over to `newOwner`. */
export function buildNftChangeOwner(ctx: NftOpContext, p: { newOwner: string }): NftOpBundle {
	return bundle(ctx, 'changeOwner', { newOwner: normalizeMagiAccount(p.newOwner) });
}

/** Owner-only: pause / unpause all transfers. */
export function buildNftPause(ctx: NftOpContext): NftOpBundle {
	return bundle(ctx, 'pause', {});
}
export function buildNftUnpause(ctx: NftOpContext): NftOpBundle {
	return bundle(ctx, 'unpause', {});
}
