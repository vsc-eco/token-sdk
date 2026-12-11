import { resolveGqlUrls, type MagiConfig } from '@vsc.eco/token-core';
import { gqlFetchFailover, type GqlFetchOptions } from './graphql.js';

/**
 * Chain-level view of a contract, straight from the VSC node's
 * `findContract` / `findPendingContractUpdates`.
 *
 * This is NOT the same as the `owner` the indexer reports for a token or a
 * collection. A Magi contract has two independent ownerships: the chain-level
 * one, recorded in the contract record and the only authority
 * `vsc.update_contract` accepts, and whatever the contract keeps in its own
 * state (our token and NFT contracts both set an `owner` key at init). They
 * start equal and drift the moment either side is transferred alone, so a
 * flow that needs to know who may sign an update has to read it from here.
 */
export interface ChainContract {
	id: string;
	/** CIDv1 of the wasm this version runs. */
	code: string | null;
	name: string | null;
	description: string | null;
	/** Account that deployed the contract. */
	creator: string | null;
	/** Account that may update it — `hive:<account>`. */
	owner: string | null;
	runtime: string | null;
	creationHeight: number | null;
	/**
	 * Height at which this version's code goes live. For a row from
	 * `findPendingContractUpdates` this is in the future; the previously
	 * active code keeps running until the chain head reaches it.
	 */
	activationHeight: number | null;
	/** Estimated wall-clock time of `activationHeight`. */
	activationTs: string | null;
	/** Account that submitted this version. */
	proposer: string | null;
}

export interface ContractProvider {
	/** One contract's currently ACTIVE version, or `null` if unknown to the node. */
	getContract(id: string): Promise<ChainContract | null>;
	/**
	 * Many contracts in a single round trip. `findContract` has no `byIds`
	 * filter, so this sends one aliased `findContract` per id inside one
	 * query — cheaper and more consistent than N requests, which could
	 * otherwise land on different mirrors at different heights.
	 */
	getContracts(ids: string[]): Promise<Map<string, ChainContract>>;
	/**
	 * The update queued for this contract but not yet active, or `null` when
	 * nothing is queued.
	 *
	 * Worth checking before queueing another: two overlapping timelock
	 * windows clobber each other. `TxUpdateContract` reads the ACTIVE
	 * version as its base (the queued one is invisible to it, being past the
	 * head), so a second update copies the OLD code forward and, maturing
	 * later, wins — silently reverting the first.
	 */
	getPendingUpdate(id: string): Promise<ChainContract | null>;
	/** Pending updates for many contracts, in one round trip. */
	getPendingUpdates(ids: string[]): Promise<Map<string, ChainContract>>;
}

const CONTRACT_FRAGMENT = `
	id
	code
	name
	description
	creator
	owner
	runtime
	creation_height
	activation_height
	activation_ts
	proposer
`;

interface ContractRow {
	id: string;
	code: string | null;
	name: string | null;
	description: string | null;
	creator: string | null;
	owner: string | null;
	runtime: string | null;
	creation_height: string | number | null;
	activation_height: string | number | null;
	activation_ts: string | null;
	proposer: string | null;
}

/** `Uint64` arrives as a JSON number or a string depending on the node build. */
function toNum(v: string | number | null | undefined): number | null {
	if (v === null || v === undefined) return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
}

function rowToContract(r: ContractRow): ChainContract {
	return {
		id: r.id,
		code: r.code ?? null,
		name: r.name ?? null,
		description: r.description ?? null,
		creator: r.creator ?? null,
		owner: r.owner ?? null,
		runtime: r.runtime ?? null,
		creationHeight: toNum(r.creation_height),
		activationHeight: toNum(r.activation_height),
		activationTs: r.activation_ts ?? null,
		proposer: r.proposer ?? null
	};
}

/**
 * Build one query with an aliased call per id. Aliases are positional
 * (`c0`, `c1`, …) rather than derived from the contract id: GraphQL names
 * must match `[_A-Za-z][_0-9A-Za-z]...`, and a contract id is not
 * guaranteed to fit that, now or after a future id-format change.
 */
function aliasedQuery(field: string, ids: string[]): string {
	const parts = ids.map(
		(_, i) =>
			`c${i}: ${field}(filterOptions: { byId: $id${i} }) { ${CONTRACT_FRAGMENT} }`
	);
	const args = ids.map((_, i) => `$id${i}: String!`).join(', ');
	return `query(${args}) {\n${parts.join('\n')}\n}`;
}

async function fetchAliased(
	urls: string[],
	field: string,
	ids: string[],
	fetchOpts: GqlFetchOptions | undefined
): Promise<Map<string, ChainContract>> {
	const out = new Map<string, ChainContract>();
	if (!ids.length) return out;
	const variables: Record<string, string> = {};
	ids.forEach((id, i) => {
		variables[`id${i}`] = id;
	});
	const data = await gqlFetchFailover<Record<string, ContractRow[] | null>>(
		urls,
		aliasedQuery(field, ids),
		variables,
		fetchOpts
	);
	ids.forEach((id, i) => {
		const rows = data[`c${i}`];
		// `historical` is off, so findContract returns at most the active
		// version; findPendingContractUpdates returns at most the queued one.
		// A lagging node answers `null` rather than erroring.
		const row = rows && rows.length > 0 ? rows[0] : null;
		if (row) out.set(id, rowToContract(row));
	});
	return out;
}

export interface CreateContractProviderOptions {
	fetchOptions?: GqlFetchOptions;
}

export function createContractProvider(
	config: MagiConfig,
	opts: CreateContractProviderOptions = {}
): ContractProvider {
	const urls = resolveGqlUrls(config);
	const fetchOpts = opts.fetchOptions;

	async function getContracts(ids: string[]): Promise<Map<string, ChainContract>> {
		return fetchAliased(urls, 'findContract', dedupe(ids), fetchOpts);
	}

	async function getPendingUpdates(ids: string[]): Promise<Map<string, ChainContract>> {
		return fetchAliased(urls, 'findPendingContractUpdates', dedupe(ids), fetchOpts);
	}

	return {
		getContracts,
		getPendingUpdates,
		async getContract(id) {
			if (!id) return null;
			return (await getContracts([id])).get(id) ?? null;
		},
		async getPendingUpdate(id) {
			if (!id) return null;
			return (await getPendingUpdates([id])).get(id) ?? null;
		}
	};
}

function dedupe(ids: string[]): string[] {
	return [...new Set(ids.filter(Boolean))];
}
