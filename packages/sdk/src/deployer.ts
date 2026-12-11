import type { CustomJsonOp, MagiConfig, MagiNetwork } from '@vsc.eco/token-core';

/**
 * Client for the Magi contract-deployer service. Mirrors the okinoko
 * deployer's HTTP surface (POST /api/prepare-deploy, SSE GET /api/logs/:id,
 * GET /api/deployed-codes, GET /health). The default endpoint comes from
 * `MagiConfig.deployerUrl`; pass `serviceUrl` to override.
 *
 * The deployer flow looks like this:
 *
 *   1. Client calls `prepareDeploy({ wasmFile | repo, name, owner, ... })`
 *      → backend assigns a `deploymentId` and starts building the wasm.
 *   2. Client subscribes to the SSE stream via `subscribeLogs(deploymentId)`.
 *      Logs trickle in; eventually a `result` event carries the operations
 *      to sign (`custom_json` for the deploy op + optional `transfer` for
 *      the deployer fee).
 *   3. Client substitutes the `{{username}}` placeholder for the actual
 *      Hive username, signs via Aioha (or any other signer), broadcasts.
 *   4. Optionally polls the VSC node for the newly-registered contract id.
 *
 * The widget package wraps all four steps in a single `<MagiContractDeploy>`
 * UI, but every step is exposed individually here so headless integrators
 * can assemble their own deploy flow.
 */

export type DeployTag = 'nft' | 'token' | string;

export interface DeployedCode {
	code: string;
	tag?: string;
	repo?: string;
	branch?: string;
}

export interface DeployLogEntry {
	level: 'INFO' | 'DEBUG' | 'ERROR' | string;
	timestamp: string;
	message: string;
}

/**
 * Operation shape returned by the deployer's `result` event. The
 * `data.json` / `data.required_auths` / `data.from` fields contain
 * `{{username}}` placeholders that the client must substitute before
 * signing.
 */
export interface DeployerOp {
	type: 'custom_json' | 'transfer';
	data: Record<string, unknown>;
}

export interface DeployResult {
	success: boolean;
	error?: string;
	message?: string;
	operations?: DeployerOp[];
}

export interface PrepareDeployParams {
	/** Pre-compiled wasm to upload. Mutually exclusive with `repo`. */
	wasmFile?: Blob | File;
	/** GitHub repo (e.g. `vsc-eco/magi_nft-contract`). Backend builds it. */
	repo?: string;
	/** Git branch — defaults to `main`. */
	branch?: string;
	/** Contract name (display name shown in registries). */
	name: string;
	/** Free-form description. */
	description?: string;
	/** Owner Hive account (without the `hive:` prefix). */
	owner: string;
	/** Tag for grouping (e.g. `nft`, `token`). Backend uses this for filters. */
	tag?: DeployTag;
	/**
	 * If `true`, validate inputs without actually starting a build. Useful
	 * for smoke-testing the endpoint config from a frontend.
	 */
	dryRun?: boolean;
}

export interface PrepareDeployResponse {
	deploymentId: string;
}

export interface PrepareUpdateParams {
	/** The contract to update — `vsc1…`. */
	contractId: string;
	/** Pre-compiled wasm to upload. Mutually exclusive with `repo`. */
	wasmFile?: Blob | File;
	/** GitHub repo to rebuild from (e.g. `vsc-eco/magi_token-contract`). */
	repo?: string;
	/** Git branch — defaults to `main`. */
	branch?: string;
	/**
	 * Contract name. NOT optional, and not a rename: `vsc.update_contract`
	 * overwrites name and description with whatever the op carries, with no
	 * `if != ""` guard of the kind it has for owner and code. Omit them and
	 * the contract comes back from the timelock nameless. Pass the values the
	 * chain holds today.
	 */
	name: string;
	/** Contract description. Same overwrite rule as `name`. */
	description: string;
	/**
	 * New owner, `hive:<account>` or a bare account. Leave unset to keep the
	 * current one — this is a transfer, and a lasting one: a `did:` prefix, a
	 * contract id or an account that does not exist all brick the contract,
	 * because no signer can ever satisfy the owner check again.
	 */
	owner?: string;
	/** Tag the built code is registered under on the deployer (`nft`, `token`). */
	tag?: DeployTag;
}

export interface DeployerClient {
	/** Healthcheck the deployer endpoint. */
	checkHealth(): Promise<boolean>;
	/** List deployed-code templates the backend can build from. */
	listDeployedCodes(opts?: { tag?: DeployTag }): Promise<DeployedCode[]>;
	/**
	 * Kick off a deploy — backend assigns a `deploymentId` and starts
	 * the build. Subscribe via `subscribeLogs(deploymentId)`.
	 */
	prepareDeploy(params: PrepareDeployParams): Promise<PrepareDeployResponse>;
	/**
	 * Kick off an update of an existing contract. Same two-step shape as
	 * `prepareDeploy` — the response carries a `deploymentId`, the build log
	 * and the operations to sign arrive over `subscribeLogs`.
	 *
	 * The ops come back as a `vsc.update_contract` custom_json plus, when the
	 * code changes, the 10 HBD deployment fee as a plain Hive transfer. That
	 * fee is L1: it comes out of the signer's Hive balance, not their Magi
	 * ledger, so an account with HBD on L2 and nothing on L1 cannot pay it.
	 *
	 * Validate the result with `substituteUpdateOps`, not
	 * `substituteDeployerOps` — the update payload names a contract and an
	 * owner, and both need checking before anyone signs.
	 */
	prepareUpdate(params: PrepareUpdateParams): Promise<PrepareDeployResponse>;
	/**
	 * Subscribe to the SSE log stream. Returns an unsubscribe function.
	 * Callbacks fire in the order: many `onLog`, one `onResult`, one `onDone`
	 * (or `onError`). Internally uses an `EventSource`.
	 */
	subscribeLogs(
		deploymentId: string,
		callbacks: {
			onLog?: (entry: DeployLogEntry) => void;
			onResult?: (result: DeployResult) => void;
			onDone?: () => void;
			onError?: (err: Error) => void;
		}
	): () => void;
	/**
	 * Find the freshly-deployed contract by polling the VSC node for the
	 * newest contract whose creator matches `owner` and whose creation
	 * timestamp is after `since`. Polls every `pollIntervalMs` (default
	 * 3000ms) up to `timeoutMs` (default 90000ms). Returns the contract id
	 * (`vsc1...`) once the contract is indexed; throws on timeout.
	 */
	findContractAfter(opts: {
		owner: string;
		since: Date;
		pollIntervalMs?: number;
		timeoutMs?: number;
		signal?: AbortSignal;
	}): Promise<{ contractId: string; name: string }>;
}

export interface CreateDeployerClientOptions {
	config?: MagiConfig;
	/** Override the deployer service URL (defaults to `config.deployerUrl`). */
	serviceUrl?: string;
	/** Network identifier sent with every prepare-deploy. */
	network?: MagiNetwork;
}

/**
 * Parse a Magi-node-emitted timestamp as UTC. The node returns ISO-ish
 * strings like `"2026-05-10T14:51:42"` with no timezone designator;
 * per ECMAScript, naked-no-Z strings are interpreted as *local* time,
 * which would offset the comparison by the user's timezone. Append `Z`
 * unless the string already carries a designator so the wall-clock
 * value the indexer wrote is the value we compare against `since`.
 */
function parseUtcTs(s: string): number {
	if (!s) return NaN;
	const hasTz = /[zZ]$|[+\-]\d{2}:?\d{2}$/.test(s);
	return new Date(hasTz ? s : `${s}Z`).getTime();
}

/**
 * Trust limits for the ops a deployer returns.
 *
 * `substituteDeployerOps` hands its output straight to the user's wallet to
 * be signed with their ACTIVE key, and the contents were chosen by a remote
 * service. Without limits, a compromised or hostile deploy endpoint can ship
 * back whatever it likes and the client will present it for signature at the
 * one moment the user is expecting a signing prompt.
 *
 * The defaults match the Magi deployer's actual bundle: one
 * `vsc.create_contract`, and a fee transfer to the gateway of no more than
 * 100 units of TBD/HBD/HIVE. Override only when that bundle legitimately
 * changes.
 */
export interface DeployerTransferLimits {
	/** Accounts the deployer transfer leg is allowed to pay (lowercase). */
	allowedRecipients?: string[];
	/** Currencies (the asset symbol at the end of the amount string) the
	 *  deployer transfer leg is allowed to pay in. */
	allowedCurrencies?: string[];
	/** Hard cap on the numeric portion of the amount (e.g. 100 means
	 *  "10.000 HBD" is fine, "1000.000 HBD" is not). */
	maxAmount?: number;
	/**
	 * `custom_json` ids the deployer is allowed to have the user sign.
	 *
	 * This is the leg that matters most. Hive `transfer` ops move L1 funds,
	 * but VSC moves money through `custom_json` — `vsc.transfer` and
	 * `vsc.withdraw` — and since the substitution step fills the signer into
	 * `required_auths`, an unchecked id lets the endpoint return a withdrawal
	 * authored by the user and have it signed with their active key.
	 *
	 * A real deploy is one `vsc.create_contract`, so that is all this allows.
	 */
	allowedCustomJsonIds?: string[];
}

const DEFAULT_TRANSFER_LIMITS: Required<DeployerTransferLimits> = {
	allowedRecipients: ['vsc.gateway', 'vsc.testnet'],
	allowedCurrencies: ['HBD', 'HIVE', 'TBD'],
	maxAmount: 100,
	allowedCustomJsonIds: ['vsc.create_contract']
};

/**
 * Validate the deployer-returned `transfer` op against the trust limits.
 * Throws on violation so the caller never broadcasts an attacker-shaped
 * transfer. The Hive `amount` string format is `"X.XXX SYM"` (3 decimals
 * for HBD/HIVE/TBD), which is the only form the upstream deployer emits.
 */
function validateDeployerTransfer(
	to: string,
	amountStr: string,
	limits: Required<DeployerTransferLimits>
): void {
	const recipient = to.toLowerCase();
	if (!limits.allowedRecipients.includes(recipient)) {
		throw new Error(
			`substituteDeployerOps: deployer transfer to "${to}" is not in the allowed-recipient list (${limits.allowedRecipients.join(', ')}) — refusing to sign a potentially malicious transfer`
		);
	}
	const match = /^(\d+(?:\.\d+)?)\s+([A-Z]+)$/.exec(amountStr.trim());
	if (!match) {
		throw new Error(
			`substituteDeployerOps: deployer transfer amount "${amountStr}" is not a recognized Hive amount (expected "<number> <SYMBOL>")`
		);
	}
	const numeric = Number(match[1]);
	const currency = match[2];
	if (!limits.allowedCurrencies.includes(currency)) {
		throw new Error(
			`substituteDeployerOps: deployer transfer in "${currency}" is not in the allowed-currency list (${limits.allowedCurrencies.join(', ')})`
		);
	}
	if (!Number.isFinite(numeric) || numeric < 0 || numeric > limits.maxAmount) {
		throw new Error(
			`substituteDeployerOps: deployer transfer amount ${numeric} ${currency} exceeds the safety cap of ${limits.maxAmount} — refusing to sign`
		);
	}
}

/**
 * Validate a deployer-returned `custom_json` op against the trust limits.
 *
 * `requiredAuths` is checked AFTER `{{username}}` substitution, and must be
 * exactly the signing user: this op has to be one the user authors for
 * themselves. `requiredPostingAuths` must be empty, because a deploy is an
 * active-authority action and a posting-auth op here would be a different
 * operation wearing the deploy's clothes.
 *
 * What this does NOT check: the `json` payload. For `vsc.create_contract`
 * that payload names the code CID the deployer built, and the client cannot
 * recompute it here — so a hostile endpoint can still deploy code you did
 * not ask for. That is a narrower problem than signing away the active key,
 * and the fix for it is to verify the returned CID against the wasm the
 * caller uploaded. Not attempted here.
 */
function validateDeployerCustomJson(
	id: string,
	requiredAuths: string[],
	requiredPostingAuths: string[],
	username: string,
	limits: Required<DeployerTransferLimits>
): void {
	if (!limits.allowedCustomJsonIds.includes(id)) {
		throw new Error(
			`substituteDeployerOps: deployer custom_json id "${id}" is not in the allowed-id list (${limits.allowedCustomJsonIds.join(', ')}) — refusing to sign; a deploy only ever needs vsc.create_contract, so this op would be moving funds or changing state on your behalf`
		);
	}
	if (requiredPostingAuths.length > 0) {
		throw new Error(
			`substituteDeployerOps: deployer custom_json "${id}" asks for posting auths (${requiredPostingAuths.join(', ')}) — a deploy is an active-authority action, refusing to sign`
		);
	}
	if (requiredAuths.length !== 1 || requiredAuths[0] !== username) {
		throw new Error(
			`substituteDeployerOps: deployer custom_json "${id}" is authored by [${requiredAuths.join(', ')}] rather than the signing user "${username}" — refusing to sign`
		);
	}
}

/**
 * Substitute `{{username}}` placeholders inside the operations the
 * deployer returned with the actual Hive username, returning a clean
 * Hive-broadcast-ready array.
 *
 * Every leg is validated against `transferLimits` before it is handed back
 * for signing, because the caller signs this bundle with their ACTIVE key
 * and the deployer endpoint is the one that chose its contents:
 *   - `custom_json`: the id must be on the allow-list (default:
 *     `vsc.create_contract` only), it must carry no posting auths, and it
 *     must be authored by the signing user.
 *   - `transfer`: pay only `vsc.gateway`/`vsc.testnet`, in HBD/HIVE/TBD,
 *     ≤100 units.
 *   - anything else: refused outright rather than passed along.
 *
 * So a compromised deployer cannot smuggle a `vsc.transfer`, a
 * `vsc.withdraw` or an arbitrary Hive transfer through this helper.
 */
export function substituteDeployerOps(
	operations: DeployerOp[],
	username: string,
	netId: MagiNetwork,
	transferLimits: DeployerTransferLimits = {}
): unknown[] {
	const limits: Required<DeployerTransferLimits> = {
		allowedRecipients: transferLimits.allowedRecipients ?? DEFAULT_TRANSFER_LIMITS.allowedRecipients,
		allowedCurrencies: transferLimits.allowedCurrencies ?? DEFAULT_TRANSFER_LIMITS.allowedCurrencies,
		maxAmount: transferLimits.maxAmount ?? DEFAULT_TRANSFER_LIMITS.maxAmount,
		allowedCustomJsonIds:
			transferLimits.allowedCustomJsonIds ?? DEFAULT_TRANSFER_LIMITS.allowedCustomJsonIds
	};
	const out: unknown[] = [];
	for (const op of operations) {
		if (op.type === 'custom_json') {
			const d = op.data as {
				required_auths: string[];
				required_posting_auths: string[];
				id: string;
				json: string;
			};
			let json = d.json;
			try {
				const inner = JSON.parse(json);
				if (typeof inner === 'object' && inner !== null && 'net_id' in inner) {
					(inner as Record<string, unknown>).net_id = netId;
					json = JSON.stringify(inner);
				}
			} catch {
				/* leave json as-is if it's not parseable */
			}
			// Validate the SUBSTITUTED auths: `{{username}}` only becomes an
			// authorization once it is resolved to the account that signs.
			const requiredAuths = d.required_auths.map((a) =>
				a === '{{username}}' ? username : a
			);
			const requiredPostingAuths = d.required_posting_auths ?? [];
			validateDeployerCustomJson(
				d.id,
				requiredAuths,
				requiredPostingAuths,
				username,
				limits
			);
			out.push([
				'custom_json',
				{
					required_auths: requiredAuths,
					required_posting_auths: requiredPostingAuths,
					id: d.id,
					json
				}
			] as CustomJsonOp);
		} else if (op.type === 'transfer') {
			const d = op.data as {
				from: string;
				to: string;
				amount: string;
				memo: string;
			};
			// Map the legacy testnet placeholder to the actual gateway account
			// BEFORE validation so the allowed-recipients check sees the
			// substituted account.
			const to = d.to === 'vsc.testnet' ? 'vsc.gateway' : d.to;
			validateDeployerTransfer(to, d.amount, limits);
			out.push([
				'transfer',
				{
					from: d.from === '{{username}}' ? username : d.from,
					to,
					amount: d.amount,
					memo: d.memo
				}
			]);
		} else {
			// Previously dropped in silence, which is safe but mystifying: a
			// deploy would come back missing a leg with nothing to explain it.
			// Refuse loudly instead, so an endpoint that starts emitting a new
			// op type is a visible failure rather than a broken deploy.
			throw new Error(
				`substituteDeployerOps: deployer returned an unsupported op type "${(op as { type?: string }).type}" — refusing to sign an op this client cannot validate`
			);
		}
	}
	return out;
}

/**
 * The complete field set of a `vsc.update_contract` payload, as the node's
 * `TxUpdateContract` defines it. `substituteUpdateOps` refuses a payload
 * carrying anything else, so a field the client has no opinion about cannot
 * ride along unexamined.
 */
export const UPDATE_CONTRACT_TX_FIELDS = [
	'net_id',
	'id',
	'name',
	'description',
	'owner',
	'runtime',
	'code',
	'storage_proof'
] as const;

/**
 * What the caller asked the deployer for. `substituteUpdateOps` holds the
 * returned payload against it, field by field.
 */
export interface ExpectedUpdate {
	/** The contract the caller meant to update. */
	contractId: string;
	/** The name the caller sent, which the op must carry back verbatim. */
	name: string;
	/** The description the caller sent, likewise. */
	description: string;
	/**
	 * Owner the contract should end up with: the CURRENT owner for an
	 * ordinary code update, or the new one when a transfer is intended.
	 * `hive:`-prefixed or bare, compared case-insensitively.
	 */
	owner: string;
	/**
	 * Code CIDs that may legitimately come back — normally the one published
	 * build the caller is updating to, from `KNOWN_CONTRACT_CODES`.
	 *
	 * Pass `null` for a metadata-only update, where the op must carry no code
	 * at all. Pass `undefined` to skip the check entirely, which leaves the
	 * deployer free to choose the bytecode the user signs for; only do that
	 * when the CID is verified some other way.
	 */
	code?: string[] | null;
	/** Extra payload fields to tolerate, for a node newer than this SDK. */
	extraAllowedFields?: string[];
}

function bareAccount(s: string): string {
	return s.trim().replace(/^(@|hive:)+/, '').toLowerCase();
}

/**
 * Validate the `vsc.update_contract` payload the deployer built.
 *
 * `substituteDeployerOps` checks the envelope — op type, custom_json id,
 * auths, the fee transfer's recipient and amount. For an update that is not
 * enough, because the payload itself is the dangerous part and the signer's
 * active key is what signs it:
 *
 *   - `id` is the contract that gets rewritten. Unchecked, an endpoint could
 *     answer a request about one of your contracts with an op against
 *     another — you own both, so the chain accepts it.
 *   - `owner` transfers the contract. It needs no fee and no code, so it is
 *     the cheapest possible thing to smuggle into a bundle the user is
 *     already expecting to sign, and it cannot be undone without the new
 *     owner's cooperation.
 *   - `name` / `description` are overwritten unconditionally by
 *     `TxUpdateContract.ExecuteTx`, so dropping them is a silent erasure.
 *   - `code` is the bytecode itself. The client cannot compute the CID from
 *     the wasm the deployer built, so the only check available is "is this a
 *     build we published" — which is what `expect.code` carries.
 */
function validateUpdatePayload(json: string, expect: ExpectedUpdate): void {
	let payload: Record<string, unknown>;
	try {
		const parsed = JSON.parse(json);
		if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
			throw new Error('not a JSON object');
		}
		payload = parsed as Record<string, unknown>;
	} catch (err) {
		throw new Error(
			`substituteUpdateOps: vsc.update_contract payload is not a JSON object (${err instanceof Error ? err.message : String(err)}) — refusing to sign`
		);
	}

	const allowed = new Set<string>([
		...UPDATE_CONTRACT_TX_FIELDS,
		...(expect.extraAllowedFields ?? [])
	]);
	const unknown = Object.keys(payload).filter((k) => !allowed.has(k));
	if (unknown.length > 0) {
		throw new Error(
			`substituteUpdateOps: vsc.update_contract payload carries unrecognised field(s) ${unknown.join(', ')} — refusing to sign a payload this client cannot validate`
		);
	}

	if (payload.id !== expect.contractId) {
		throw new Error(
			`substituteUpdateOps: the op updates contract "${String(payload.id)}" but the caller asked to update "${expect.contractId}" — refusing to sign`
		);
	}

	// Compared as given: an update rewrites both verbatim, so a difference
	// here is the deployer renaming the contract behind the caller's back.
	if (payload.name !== expect.name) {
		throw new Error(
			`substituteUpdateOps: the op sets name "${String(payload.name)}" but the caller sent "${expect.name}" — refusing to sign; an update overwrites the name unconditionally`
		);
	}
	if (payload.description !== expect.description) {
		throw new Error(
			`substituteUpdateOps: the op sets description "${String(payload.description)}" but the caller sent "${expect.description}" — refusing to sign; an update overwrites the description unconditionally`
		);
	}

	// An empty/absent owner keeps the current one (the node guards it with
	// `if tx.Owner != ""`), so that is as good as a match.
	const owner = payload.owner;
	if (owner !== undefined && owner !== null && owner !== '') {
		if (typeof owner !== 'string' || bareAccount(owner) !== bareAccount(expect.owner)) {
			throw new Error(
				`substituteUpdateOps: the op transfers the contract to "${String(owner)}" rather than keeping it with "${expect.owner}" — refusing to sign an ownership change the caller did not ask for`
			);
		}
	}

	const code = payload.code;
	if (expect.code === null) {
		if (code !== undefined && code !== null && code !== '') {
			throw new Error(
				`substituteUpdateOps: the caller asked for a metadata-only update but the op replaces the code with "${String(code)}" — refusing to sign`
			);
		}
		return;
	}
	if (expect.code === undefined) return;

	if (typeof code !== 'string' || code === '') {
		throw new Error(
			'substituteUpdateOps: the caller asked for a code update but the op carries no code — refusing to sign'
		);
	}
	if (!expect.code.includes(code)) {
		throw new Error(
			`substituteUpdateOps: the deployer built code "${code}", which is not among the builds the caller accepts (${expect.code.join(', ')}) — refusing to sign bytecode of unknown provenance`
		);
	}
	if (payload.runtime !== undefined && payload.runtime !== 'go') {
		throw new Error(
			`substituteUpdateOps: the op asks for runtime "${String(payload.runtime)}"; this client only validates the "go" runtime — refusing to sign`
		);
	}
}

/**
 * `substituteDeployerOps` for the update path: same envelope validation,
 * plus `validateUpdatePayload` over the `vsc.update_contract` body, and the
 * allowed custom_json id defaulted to `vsc.update_contract` instead of
 * `vsc.create_contract`.
 *
 * Returns the broadcast-ready ops. Throws, without returning anything, if
 * any leg fails a check — a partially-trusted bundle is not something to
 * hand back for signing.
 */
export function substituteUpdateOps(
	operations: DeployerOp[],
	username: string,
	netId: MagiNetwork,
	expect: ExpectedUpdate,
	transferLimits: DeployerTransferLimits = {}
): unknown[] {
	let sawUpdate = false;
	for (const op of operations) {
		if (op.type !== 'custom_json') continue;
		const d = op.data as { id?: string; json?: string };
		if (d.id !== 'vsc.update_contract') continue;
		sawUpdate = true;
		validateUpdatePayload(d.json ?? '', expect);
	}
	if (!sawUpdate) {
		throw new Error(
			'substituteUpdateOps: the deployer returned no vsc.update_contract op — refusing to sign a bundle that does not contain the update it was asked for'
		);
	}
	return substituteDeployerOps(operations, username, netId, {
		...transferLimits,
		allowedCustomJsonIds: transferLimits.allowedCustomJsonIds ?? ['vsc.update_contract']
	});
}

export function createDeployerClient(
	opts: CreateDeployerClientOptions
): DeployerClient {
	const config = opts.config;
	const serviceUrl =
		opts.serviceUrl ??
		config?.deployerUrl ??
		(() => {
			throw new Error(
				'createDeployerClient: no `serviceUrl` and `config.deployerUrl` is unset.'
			);
		})();
	const network = opts.network ?? config?.network ?? 'vsc-mainnet';

	async function checkHealth(): Promise<boolean> {
		try {
			const res = await fetch(`${serviceUrl}/health`);
			if (!res.ok) return false;
			const data = (await res.json()) as { status?: string };
			return data.status === 'ok';
		} catch {
			return false;
		}
	}

	async function listDeployedCodes(args: { tag?: DeployTag } = {}): Promise<DeployedCode[]> {
		const url = args.tag
			? `${serviceUrl}/api/deployed-codes?tag=${encodeURIComponent(args.tag)}`
			: `${serviceUrl}/api/deployed-codes`;
		const res = await fetch(url);
		if (!res.ok) throw new Error(`listDeployedCodes: HTTP ${res.status}`);
		const data = (await res.json()) as { codes?: DeployedCode[] };
		return data.codes ?? [];
	}

	async function prepareDeploy(params: PrepareDeployParams): Promise<PrepareDeployResponse> {
		if (!params.wasmFile && !params.repo) {
			throw new Error('prepareDeploy: either `wasmFile` or `repo` is required');
		}
		const fd = new FormData();
		if (params.wasmFile) fd.append('wasm', params.wasmFile);
		if (params.repo) {
			fd.append('repo', params.repo);
			fd.append('branch', params.branch ?? 'main');
		}
		fd.append('name', params.name);
		fd.append('description', params.description ?? '');
		fd.append('owner', params.owner);
		if (params.tag) fd.append('tag', params.tag);
		fd.append('dry_run', String(params.dryRun ?? false));
		fd.append('network', network);

		const res = await fetch(`${serviceUrl}/api/prepare-deploy`, {
			method: 'POST',
			body: fd
		});
		if (!res.ok) throw new Error(`prepareDeploy: HTTP ${res.status} ${res.statusText}`);
		const data = (await res.json()) as { deployment_id?: string; error?: string };
		if (data.error) throw new Error(`prepareDeploy: ${data.error}`);
		if (!data.deployment_id) throw new Error('prepareDeploy: missing deployment_id in response');
		return { deploymentId: data.deployment_id };
	}

	async function prepareUpdate(params: PrepareUpdateParams): Promise<PrepareDeployResponse> {
		if (!params.contractId) throw new Error('prepareUpdate: `contractId` is required');
		if (!params.wasmFile && !params.repo) {
			throw new Error('prepareUpdate: either `wasmFile` or `repo` is required');
		}
		const fd = new FormData();
		fd.append('contract_id', params.contractId);
		if (params.wasmFile) fd.append('wasm', params.wasmFile);
		if (params.repo) {
			fd.append('repo', params.repo);
			fd.append('branch', params.branch ?? 'main');
		}
		// Always sent, always both: see PrepareUpdateParams.name.
		fd.append('name', params.name);
		fd.append('description', params.description);
		if (params.owner) fd.append('owner', params.owner);
		if (params.tag) fd.append('tag', params.tag);
		fd.append('network', network);

		const res = await fetch(`${serviceUrl}/api/prepare-update`, {
			method: 'POST',
			body: fd
		});
		if (!res.ok) throw new Error(`prepareUpdate: HTTP ${res.status} ${res.statusText}`);
		const data = (await res.json()) as { deployment_id?: string; error?: string };
		if (data.error) throw new Error(`prepareUpdate: ${data.error}`);
		if (!data.deployment_id) throw new Error('prepareUpdate: missing deployment_id in response');
		return { deploymentId: data.deployment_id };
	}

	function subscribeLogs(
		deploymentId: string,
		cbs: {
			onLog?: (entry: DeployLogEntry) => void;
			onResult?: (result: DeployResult) => void;
			onDone?: () => void;
			onError?: (err: Error) => void;
		}
	): () => void {
		const url = `${serviceUrl}/api/logs/${encodeURIComponent(deploymentId)}`;
		const es = new EventSource(url);

		es.onmessage = (event) => {
			try {
				const entry = JSON.parse(event.data) as DeployLogEntry;
				cbs.onLog?.(entry);
			} catch (err) {
				cbs.onError?.(err instanceof Error ? err : new Error(String(err)));
			}
		};
		es.addEventListener('result', (event) => {
			try {
				const result = JSON.parse((event as MessageEvent).data) as DeployResult;
				cbs.onResult?.(result);
			} catch (err) {
				cbs.onError?.(err instanceof Error ? err : new Error(String(err)));
			}
		});
		es.addEventListener('done', () => {
			es.close();
			cbs.onDone?.();
		});
		es.onerror = () => {
			es.close();
			cbs.onError?.(new Error(`Log stream lost (deployment ${deploymentId})`));
		};
		return () => es.close();
	}

	async function findContractAfter(args: {
		owner: string;
		since: Date;
		pollIntervalMs?: number;
		timeoutMs?: number;
		signal?: AbortSignal;
	}): Promise<{ contractId: string; name: string }> {
		const { owner, since, signal } = args;
		const interval = args.pollIntervalMs ?? 3000;
		// Default 300s - mainnet block-then-indexer turnaround can be 1-2
		// minutes during pool-of-builds congestion; 90s was too eager.
		const timeout = args.timeoutMs ?? 300000;
		const start = Date.now();
		// Case-insensitive bare-name match: Hive usernames are lowercase
		// on-chain but a host might pass `TIBFOX` from an input field.
		// Strip any leading `@` / `hive:` and lowercase both sides so the
		// creator gate doesn't reject a row over capitalisation drift.
		const ownerBare = owner.replace(/^(@|hive:)+/, '').trim().toLowerCase();
		const ownerHive = `hive:${ownerBare}`;
		const sinceMs = since.getTime();
		// FindContractFilter only supports byId / byCode / historical /
		// offset / limit (verified via __type introspection). There's no
		// byCreator filter, so we pull the most recent contracts via
		// `historical: true, limit: N` and match client-side. Results
		// come back newest-first which keeps the per-poll work cheap.
		const gqlUrls = config?.gqlUrls ?? (config?.gqlUrl ? [config.gqlUrl] : []);
		if (!gqlUrls.length) {
			throw new Error(
				'findContractAfter: no `gqlUrls` configured on MagiConfig'
			);
		}
		while (Date.now() - start < timeout) {
			if (signal?.aborted) throw new Error('findContractAfter: aborted');
			for (const url of gqlUrls) {
				try {
					const r = await fetch(url, {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							query: `query {
								findContract(filterOptions: { historical: true, limit: 30 }) {
									id name creator creation_ts
								}
							}`
						})
					});
					if (!r.ok) continue;
					const json = (await r.json()) as {
						data?: {
							findContract?: Array<{
								id: string;
								name: string;
								creator: string;
								creation_ts: string;
							}>;
						};
					};
					const rows = json.data?.findContract ?? [];
					// Filter to *this user's* contracts created at-or-after we
					// started polling. The two conjoined filters are what
					// guarantees we don't return some other account's contract
					// or a stale one - matching `creator` means the user was
					// the deploy signer, matching `creation_ts >= since`
					// means the contract didn't exist when we kicked off.
					const candidates: Array<{ id: string; name: string; ts: number }> = [];
					for (const row of rows) {
						// Defensive case-insensitive compare on the indexer's
						// side too - the creator is always written as
						// `hive:<bare>` lowercase, but normalise anyway in
						// case a future change emits a different casing.
						if (row.creator?.toLowerCase() !== ownerHive) continue;
						const ts = parseUtcTs(row.creation_ts);
						if (!Number.isFinite(ts)) continue;
						if (ts >= sinceMs) candidates.push({ id: row.id, name: row.name, ts });
					}
					if (candidates.length > 0) {
						// Pick the *oldest* candidate >= since. If the user
						// happens to have multiple deploys in flight (rare),
						// this returns the one closest to when we started
						// watching, which is the one we just signed for.
						candidates.sort((a, b) => a.ts - b.ts);
						const winner = candidates[0];
						return { contractId: winner.id, name: winner.name };
					}
					// Successful response from this mirror; no need to try the
					// other mirrors this round.
					break;
				} catch {
					// Fall through to the next mirror.
				}
			}
			await new Promise<void>((resolve, reject) => {
				const t = setTimeout(resolve, interval);
				signal?.addEventListener(
					'abort',
					() => {
						clearTimeout(t);
						reject(new Error('findContractAfter: aborted'));
					},
					{ once: true }
				);
			});
		}
		throw new Error(
			`findContractAfter: timed out after ${Math.round(timeout / 1000)}s waiting for contract from ${ownerHive}. ` +
				'The contract may still appear later - check the explorer for the deploy txid.'
		);
	}

	return {
		checkHealth,
		listDeployedCodes,
		prepareDeploy,
		prepareUpdate,
		subscribeLogs,
		findContractAfter
	};
}
