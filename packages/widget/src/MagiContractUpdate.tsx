import { useEffect, useMemo, useRef, useState } from 'react';
import {
	createContractProvider,
	createDeployerClient,
	evaluateContractUpdate,
	MAINNET_CONFIG,
	substituteUpdateOps,
	type AiohaLike,
	type BroadcastHook,
	type ChainContract,
	type ContractCodeTag,
	type DeployerClient,
	type DeployLogEntry,
	type DeployResult,
	type DeployerOp,
	type KnownContractCode,
	type MagiConfig
} from '@vsc.eco/token-sdk';
import { BroadcastResult } from './components/BroadcastResult.js';
import { DeployLogPane } from './MagiContractDeploy.js';
import { Modal } from './components/Modal.js';
import type { ContractUpdateInfo } from './useContractUpdates.js';

/**
 * Update an existing contract to the newest published build of the source it
 * was deployed from.
 *
 * This is deliberately not a general "upload any wasm" dialog. It only
 * offers the one move that is safe to offer from a wallet UI: a contract
 * whose live bytecode is a build of our own contract repo, rolled forward to
 * a newer build of that same repo. The provenance check is what makes it
 * safe — without it, "update" means replacing a stranger's contract with
 * source it was never built from, which changes the storage layout and the
 * ABI underneath whatever that contract was holding.
 *
 * The flow:
 *
 *   1. Read the chain's record: owner, live code CID, name, description, and
 *      whether an update is already queued.
 *   2. Place the live code in the published build history. No match, no
 *      update.
 *   3. Ask the deployer to rebuild the target repo + branch; stream the log.
 *   4. Validate the returned ops hard (`substituteUpdateOps`) and have the
 *      user sign.
 *
 * What the user is signing up for, and what this dialog says plainly before
 * they do: the update QUEUES. On mainnet the old code keeps running for
 * another 48 hours, and the 10 HBD fee leaves their Hive L1 balance now.
 */

export interface MagiContractUpdateProps {
	/** The contract to update. */
	contractId: string;
	/** Which contract this is. An update never crosses token ↔ NFT. */
	tag: ContractCodeTag;
	username?: string;
	aioha?: AiohaLike;
	onBroadcast?: BroadcastHook;
	keyType?: unknown;
	config?: MagiConfig;
	/** Override the deployer URL (defaults to `config.deployerUrl`). */
	serviceUrl?: string;
	/** Extra published builds, for a host running its own fork. */
	knownCodes?: readonly KnownContractCode[];
	/**
	 * Pre-fetched eligibility from `useContractUpdates`. Passing it skips the
	 * dialog's own chain read; without it the dialog does that read itself,
	 * so it works standalone too.
	 */
	info?: ContractUpdateInfo;
	onClose: () => void;
	/** Called once the update is queued on chain. */
	onSuccess?: (result: { contractId: string; txId: string; code: string }) => void;
	className?: string;
}

type Stage = 'checking' | 'blocked' | 'form' | 'building' | 'signing' | 'done' | 'error';

/**
 * `CONTRACT_UPDATE_TIMELOCK_BLOCKS` in the node's params, by network: 57,600
 * blocks at ~3s on mainnet, 30 on testnet. Used only to tell the user how
 * long they will be waiting; the real activation height comes back from
 * `findPendingContractUpdates` once the update is indexed.
 */
function timelockText(network: string): string {
	return network === 'vsc-mainnet' ? 'about 48 hours' : 'about 90 seconds';
}

export function MagiContractUpdate(props: MagiContractUpdateProps) {
	const {
		contractId,
		tag,
		username,
		aioha,
		onBroadcast,
		keyType,
		config = MAINNET_CONFIG,
		serviceUrl,
		knownCodes = [],
		info: providedInfo,
		onClose,
		onSuccess,
		className
	} = props;

	const deployer = useMemo<DeployerClient>(
		() => createDeployerClient({ config, serviceUrl }),
		[config, serviceUrl]
	);

	const [chain, setChain] = useState<ChainContract | null>(providedInfo?.chain ?? null);
	const [pending, setPending] = useState<ChainContract | null>(providedInfo?.pending ?? null);
	const [pendingKnown, setPendingKnown] = useState(providedInfo?.pendingKnown ?? false);
	const [stage, setStage] = useState<Stage>(providedInfo ? 'form' : 'checking');
	const [blockedReason, setBlockedReason] = useState<string | null>(null);
	const [logs, setLogs] = useState<DeployLogEntry[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [txId, setTxId] = useState<string | null>(null);
	const [queuedCode, setQueuedCode] = useState<string | null>(null);
	const [activation, setActivation] = useState<ChainContract | null>(null);

	const subscribeRef = useRef<(() => void) | null>(null);
	useEffect(() => () => subscribeRef.current?.(), []);

	// The same gate the panel used to decide whether to show the button, run
	// again here against whatever this dialog currently knows: the panel's
	// read can be a minute old by the time someone clicks, and every reason
	// in it is a reason not to broadcast.
	const verdict = useMemo(
		() =>
			evaluateContractUpdate({
				chain,
				pending,
				pendingKnown,
				username,
				tag,
				knownCodes
			}),
		[chain, pending, pendingKnown, username, tag, knownCodes]
	);
	const status = verdict.status;
	// The build this update targets: the newest one from the SAME repo the
	// live code came from. Scoped that way in contractCodeStatus so a
	// contract built from a fork is never offered our bytecode.
	const target = status.latest;

	// Standalone path: no pre-fetched info, so read the chain here. Same two
	// queries the panel hook runs, for one contract.
	useEffect(() => {
		if (providedInfo) return;
		let cancelled = false;
		(async () => {
			try {
				const provider = createContractProvider(config);
				const [c, p] = await Promise.allSettled([
					provider.getContract(contractId),
					provider.getPendingUpdate(contractId)
				]);
				if (cancelled) return;
				if (c.status === 'rejected') throw c.reason;
				setChain(c.value);
				if (p.status === 'fulfilled') {
					setPending(p.value);
					setPendingKnown(true);
				} else {
					setPending(null);
					setPendingKnown(false);
				}
				setStage('form');
			} catch (err) {
				if (cancelled) return;
				setStage('error');
				setError(err instanceof Error ? err.message : String(err));
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [providedInfo, config, contractId]);

	useEffect(() => {
		if (stage !== 'form') return;
		if (verdict.reason) {
			setBlockedReason(verdict.reason);
			setStage('blocked');
		}
	}, [stage, verdict]);

	function appendLog(entry: DeployLogEntry) {
		setLogs((prev) => [...prev, entry]);
	}

	async function signAndBroadcast(ops: unknown[]): Promise<string> {
		if (onBroadcast) {
			const r = await onBroadcast(ops, keyType);
			return r.txId;
		}
		if (!aioha?.signAndBroadcastTx) {
			throw new Error(
				'Updating a contract needs a signer: pass `aioha` (with signAndBroadcastTx) or `onBroadcast`.'
			);
		}
		const r = await aioha.signAndBroadcastTx(ops, keyType);
		if (!r.success || typeof r.result !== 'string') {
			throw new Error(`signAndBroadcastTx failed: ${r.error ?? 'unknown'}`);
		}
		return r.result;
	}

	async function handleUpdate() {
		if (!username || !chain || !target) return;
		setStage('building');
		setError(null);
		setLogs([]);

		appendLog({
			level: 'INFO',
			timestamp: new Date().toISOString(),
			message: `Rebuilding ${target.repo}@${target.branch} (expecting ${target.cid})…`
		});

		let deploymentId: string;
		try {
			const r = await deployer.prepareUpdate({
				contractId,
				repo: target.repo,
				branch: target.branch,
				// Resent verbatim: an update overwrites both unconditionally.
				name: chain.name ?? '',
				description: chain.description ?? '',
				tag
			});
			deploymentId = r.deploymentId;
		} catch (err) {
			setStage('error');
			setError(err instanceof Error ? err.message : String(err));
			return;
		}

		subscribeRef.current = deployer.subscribeLogs(deploymentId, {
			onLog: appendLog,
			onResult: async (result) => {
				try {
					await onDeployerResult(result);
				} catch (err) {
					setStage('error');
					setError(err instanceof Error ? err.message : String(err));
				}
			},
			onError: (err) => {
				setStage('error');
				setError(err.message);
			}
		});
	}

	async function onDeployerResult(result: DeployResult) {
		if (!result.success) {
			throw new Error(result.error ?? result.message ?? 'Build failed.');
		}
		const ops: DeployerOp[] = result.operations ?? [];
		if (!ops.length) throw new Error('Deployer returned no operations to sign.');
		if (!chain || !target) throw new Error('Lost the contract record mid-flight.');

		setStage('signing');
		appendLog({
			level: 'INFO',
			timestamp: new Date().toISOString(),
			message: 'Build complete. Sign the update transaction in your wallet.'
		});

		// Everything the deployer chose is checked against what we asked for:
		// the contract id, the name and description we resent, the owner
		// staying put, and the built code being the one published build we
		// are updating to. The CID cannot be recomputed from the wasm here,
		// so this list is the only thing standing between a hostile deploy
		// endpoint and a signature on arbitrary bytecode.
		const ready = substituteUpdateOps(ops, username!, config.network, {
			contractId,
			name: chain.name ?? '',
			description: chain.description ?? '',
			owner: chain.owner ?? '',
			code: [target.cid]
		});

		const tx = await signAndBroadcast(ready);
		setTxId(tx);
		setQueuedCode(target.cid);
		appendLog({
			level: 'INFO',
			timestamp: new Date().toISOString(),
			message: `Update queued: ${tx}`
		});
		setStage('done');
		onSuccess?.({ contractId, txId: tx, code: target.cid });

		// Fill in the real activation height once the update is indexed. Best
		// effort: the dialog is already in its success state and the user can
		// close it at any point.
		void (async () => {
			try {
				const provider = createContractProvider(config);
				for (let i = 0; i < 25; i++) {
					await new Promise((r) => setTimeout(r, 6000));
					const p = await provider.getPendingUpdate(contractId).catch(() => null);
					if (p) {
						setActivation(p);
						return;
					}
				}
			} catch {
				/* leave the static estimate in place */
			}
		})();
	}

	const subtitle =
		stage === 'checking'
			? 'Reading the contract from chain…'
			: stage === 'blocked'
				? 'This contract cannot be updated from here.'
				: stage === 'form'
					? 'Roll this contract forward to the newest published build of its source.'
					: stage === 'building'
						? 'Rebuilding the contract on the deployer…'
						: stage === 'signing'
							? 'Approve the update transaction in your wallet.'
							: stage === 'done'
								? 'Update queued.'
								: 'Update failed.';

	const inFlight = stage === 'building' || stage === 'signing';
	function handleClose() {
		if (
			inFlight &&
			!window.confirm(
				'An update is still in progress. Closing now may leave you without the transaction id. Close anyway?'
			)
		) {
			return;
		}
		onClose();
	}

	return (
		<Modal
			title={tag === 'nft' ? 'Update NFT contract' : 'Update token contract'}
			subtitle={subtitle}
			onClose={handleClose}
		>
			<div
				className={className}
				style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}
			>
				{stage === 'checking' && (
					<div className="magi-token-spinner-row" role="status" aria-live="polite">
						<span className="magi-token-spinner" aria-hidden="true" />
						<span>Reading the contract record from the node…</span>
					</div>
				)}

				{stage === 'blocked' && (
					<>
						<p className="magi-token-status error">{blockedReason}</p>
						<button type="button" className="magi-token-submit ghost" onClick={onClose}>
							Close
						</button>
					</>
				)}

				{stage === 'form' && chain && target && (
					<>
						<KeyValue label="Contract" mono value={contractId} />
						<KeyValue label="Name" value={chain.name || '(none)'} />
						<KeyValue
							label="Running"
							value={
								status.known
									? `${status.known.repo}@${status.known.commit.slice(0, 8)} · ${status.known.date}` +
										(status.commitsBehind
											? ` · ${status.commitsBehind} commit${status.commitsBehind === 1 ? '' : 's'} behind`
											: '')
									: 'unrecognised'
							}
						/>
						<KeyValue
							label="Updating to"
							value={`${target.repo}@${target.commit.slice(0, 8)} · ${target.date} · ${target.subject}`}
						/>

						<p className="magi-token-status error" style={{ margin: 0 }}>
							This queues the update, it does not apply it. The contract keeps
							running its current code for {timelockText(config.network)}, then
							switches. The 10 HBD fee is charged now and comes from your Hive
							(L1) balance, not your Magi ledger.
						</p>
						<p
							style={{
								fontSize: '0.7rem',
								color: 'var(--magi-text-muted)',
								margin: 0
							}}
						>
							The name and description are resent exactly as they stand, because
							an update overwrites both.
						</p>

						<button type="button" className="magi-token-submit" onClick={handleUpdate}>
							Queue update (10 HBD)
						</button>
						<button type="button" className="magi-token-submit ghost" onClick={onClose}>
							Cancel
						</button>
					</>
				)}

				{(stage === 'building' || stage === 'signing') && (
					<>
						<div className="magi-token-spinner-row" role="status" aria-live="polite">
							<span className="magi-token-spinner" aria-hidden="true" />
							<span>
								{stage === 'building'
									? 'Rebuilding the contract wasm on the deployer…'
									: 'Waiting for your signature…'}
							</span>
						</div>
						{logs.length > 0 && <DeployLogPane logs={logs} />}
					</>
				)}

				{stage === 'done' && txId && (
					<>
						<BroadcastResult txId={txId} />
						<KeyValue label="New code" mono value={queuedCode ?? ''} />
						<KeyValue
							label="Activates"
							value={
								activation?.activationTs
									? `${activation.activationTs} (height ${activation.activationHeight})`
									: activation?.activationHeight
										? `at height ${activation.activationHeight}`
										: `in ${timelockText(config.network)}`
							}
						/>
						<p className="magi-token-status error" style={{ margin: 0 }}>
							Until then the contract runs its current code. Do not queue another
							update in the meantime — the second one would revert this one.
						</p>
						<button type="button" className="magi-token-submit ghost" onClick={onClose}>
							Done
						</button>
					</>
				)}

				{stage === 'error' && (
					<>
						<p className="magi-token-status error">{error}</p>
						{logs.length > 0 && <DeployLogPane logs={logs} />}
						<button type="button" className="magi-token-submit ghost" onClick={onClose}>
							Close
						</button>
					</>
				)}
			</div>
		</Modal>
	);
}

/** Label-over-value row, matching the deploy dialog's muted-label styling. */
function KeyValue({
	label,
	value,
	mono
}: {
	label: string;
	value: string;
	mono?: boolean;
}) {
	return (
		<div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem' }}>
			<span style={{ fontSize: '0.7rem', color: 'var(--magi-text-muted)' }}>
				{label}
			</span>
			{mono ? (
				<code style={{ fontSize: '0.75rem', overflowWrap: 'anywhere' }}>{value}</code>
			) : (
				<span style={{ fontSize: '0.8rem' }}>{value}</span>
			)}
		</div>
	);
}
