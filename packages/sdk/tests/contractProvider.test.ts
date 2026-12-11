import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createContractProvider } from '../src/contractProvider.js';

const realFetch = globalThis.fetch;
let mockFetch: ReturnType<typeof vi.fn>;

beforeEach(() => {
	mockFetch = vi.fn();
	globalThis.fetch = mockFetch as unknown as typeof fetch;
});
afterEach(() => {
	globalThis.fetch = realFetch;
});

const CONFIG = {
	network: 'vsc-mainnet' as const,
	indexerHasuraUrls: ['https://idx/v1/graphql'],
	gqlUrls: ['https://node-a/api/v1/graphql', 'https://node-b/api/v1/graphql']
};

const A = 'vsc1BchqdhW5EWMqqJ8wmFYp7bancJu63BTg8b';
const B = 'vsc1Bfaa2m3GHWL1baZ9AdDjgXQr2MHXMvoTgA';

function gqlOk(data: unknown): Response {
	return new Response(JSON.stringify({ data }), {
		status: 200,
		headers: { 'Content-Type': 'application/json' }
	});
}

function row(id: string, over: Record<string, unknown> = {}) {
	return {
		id,
		code: 'bafkreiayf7okahg7eqefu3enjnuq473k7twyqgxj7dcs3m7mgrer47brqe',
		name: 'Fernlet',
		description: 'marketplace',
		creator: 'hive:tibfox',
		owner: 'hive:tibfox',
		runtime: 'go',
		creation_height: 106262635,
		activation_height: 106262635,
		activation_ts: null,
		proposer: 'hive:tibfox',
		...over
	};
}

function lastBody(): { query: string; variables: Record<string, unknown> } {
	const call = mockFetch.mock.calls[mockFetch.mock.calls.length - 1];
	return JSON.parse((call[1] as { body: string }).body);
}

describe('ContractProvider', () => {
	it('asks for many contracts in one request, with positional aliases', async () => {
		const provider = createContractProvider(CONFIG);
		mockFetch.mockResolvedValueOnce(gqlOk({ c0: [row(A)], c1: [row(B)] }));

		const out = await provider.getContracts([A, B]);

		expect(mockFetch).toHaveBeenCalledTimes(1);
		const body = lastBody();
		expect(body.query).toContain('c0: findContract(filterOptions: { byId: $id0 })');
		expect(body.query).toContain('c1: findContract(filterOptions: { byId: $id1 })');
		expect(body.variables).toEqual({ id0: A, id1: B });
		expect(out.get(A)?.owner).toBe('hive:tibfox');
		expect(out.get(B)?.id).toBe(B);
	});

	it('passes the contract id as a variable, never interpolated into the query', async () => {
		// An id is attacker-chosen in the sense that the panel gets it from
		// indexer rows; a variable keeps it out of the query text entirely.
		const provider = createContractProvider(CONFIG);
		mockFetch.mockResolvedValueOnce(gqlOk({ c0: [row('weird"id')] }));
		await provider.getContracts(['weird"id']);
		expect(lastBody().query).not.toContain('weird');
	});

	it('maps the snake_case node fields onto the camelCase shape', async () => {
		const provider = createContractProvider(CONFIG);
		mockFetch.mockResolvedValueOnce(
			gqlOk({
				c0: [
					row(A, {
						creation_height: 111000000,
						activation_height: 111057600,
						activation_ts: '2026-12-13T20:49:00'
					})
				]
			})
		);
		const c = await provider.getContract(A);
		expect(c).toMatchObject({
			id: A,
			runtime: 'go',
			creationHeight: 111000000,
			activationHeight: 111057600,
			activationTs: '2026-12-13T20:49:00'
		});
	});

	it('accepts Uint64 heights as strings, which some node builds return', async () => {
		const provider = createContractProvider(CONFIG);
		mockFetch.mockResolvedValueOnce(
			gqlOk({ c0: [row(A, { creation_height: '106262635' })] })
		);
		expect((await provider.getContract(A))?.creationHeight).toBe(106262635);
	});

	it('reports an unknown contract as null rather than throwing', async () => {
		const provider = createContractProvider(CONFIG);
		mockFetch.mockResolvedValueOnce(gqlOk({ c0: [] }));
		expect(await provider.getContract(A)).toBeNull();
	});

	it('treats a lagging node answering null as "nothing queued"', async () => {
		// Verified behaviour: a node behind the head answers
		// findPendingContractUpdates with null, not an error.
		const provider = createContractProvider(CONFIG);
		mockFetch.mockResolvedValueOnce(gqlOk({ c0: null }));
		expect(await provider.getPendingUpdate(A)).toBeNull();
	});

	it('queries pending updates through findPendingContractUpdates', async () => {
		const provider = createContractProvider(CONFIG);
		mockFetch.mockResolvedValueOnce(
			gqlOk({ c0: [row(A, { activation_height: 111057600 })] })
		);
		const p = await provider.getPendingUpdate(A);
		expect(lastBody().query).toContain('findPendingContractUpdates');
		expect(p?.activationHeight).toBe(111057600);
	});

	it('dedupes ids so one contract listed twice is asked about once', async () => {
		const provider = createContractProvider(CONFIG);
		mockFetch.mockResolvedValueOnce(gqlOk({ c0: [row(A)] }));
		await provider.getContracts([A, A, '']);
		expect(lastBody().variables).toEqual({ id0: A });
	});

	it('sends nothing at all for an empty id list', async () => {
		const provider = createContractProvider(CONFIG);
		expect((await provider.getContracts([])).size).toBe(0);
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it('fails over to the next node when the first one errors', async () => {
		const provider = createContractProvider(CONFIG);
		mockFetch
			.mockResolvedValueOnce(new Response('nope', { status: 502 }))
			.mockResolvedValueOnce(gqlOk({ c0: [row(A)] }));
		expect((await provider.getContract(A))?.id).toBe(A);
		expect(mockFetch).toHaveBeenCalledTimes(2);
		expect(mockFetch.mock.calls[1][0]).toBe('https://node-b/api/v1/graphql');
	});

	it('refuses to be built without a node endpoint', () => {
		// The indexer cannot answer either of these queries, so a config with
		// only an indexer URL has to fail loudly at construction.
		expect(() =>
			createContractProvider({
				network: 'vsc-mainnet',
				indexerHasuraUrls: ['https://idx/v1/graphql']
			})
		).toThrow();
	});
});
