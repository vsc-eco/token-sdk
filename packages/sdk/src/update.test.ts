import { describe, it, expect } from 'vitest';
import { substituteUpdateOps, UPDATE_CONTRACT_TX_FIELDS } from './deployer';
import type { DeployerOp, ExpectedUpdate } from './deployer';

/**
 * `substituteUpdateOps` is the last thing between a deploy endpoint and a
 * signature made with the user's ACTIVE key, on an op that rewrites one of
 * their contracts. `substituteDeployerOps` already bounds the envelope; these
 * tests are about the payload, which for an update is where the damage is:
 *
 *   - `id` picks which of your contracts gets rewritten.
 *   - `owner` hands the contract to someone else, for free, with no code and
 *     no fee to make it conspicuous.
 *   - `name`/`description` are overwritten unconditionally by the node, so
 *     dropping them erases them.
 *   - `code` is the bytecode. The CID cannot be recomputed from the wasm in
 *     the browser, so the only check available is whether it is a build we
 *     published.
 */

const USER = 'tibfox';
const CONTRACT = 'vsc1BchqdhW5EWMqqJ8wmFYp7bancJu63BTg8b';
const GOOD_CODE = 'bafkreiayf7okahg7eqefu3enjnuq473k7twyqgxj7dcs3m7mgrer47brqe';

const expected: ExpectedUpdate = {
	contractId: CONTRACT,
	name: 'Fernlet: Small Acts, Big Roots',
	description: 'marketplace',
	owner: 'hive:tibfox',
	code: [GOOD_CODE]
};

/** The bundle the Magi deployer returns for a real code update. */
function honestOps(overrides: Record<string, unknown> = {}): DeployerOp[] {
	const payload = {
		net_id: 'placeholder',
		id: CONTRACT,
		name: expected.name,
		description: expected.description,
		runtime: 'go',
		code: GOOD_CODE,
		storage_proof: { hash: GOOD_CODE, signature: { bv: '', sig: '' } },
		...overrides
	};
	return [
		{
			type: 'custom_json',
			data: {
				required_auths: ['{{username}}'],
				required_posting_auths: [],
				id: 'vsc.update_contract',
				json: JSON.stringify(payload)
			}
		},
		{
			type: 'transfer',
			data: { from: '{{username}}', to: 'vsc.gateway', amount: '10.000 HBD', memo: '' }
		}
	] as unknown as DeployerOp[];
}

describe('substituteUpdateOps — the honest path', () => {
	it('passes a real update through, substituting signer and net id', () => {
		const out = substituteUpdateOps(honestOps(), USER, 'vsc-mainnet', expected) as [
			string,
			Record<string, unknown>
		][];
		expect(out).toHaveLength(2);

		const [name, cj] = out[0];
		expect(name).toBe('custom_json');
		expect(cj.id).toBe('vsc.update_contract');
		expect(cj.required_auths).toEqual([USER]);
		const payload = JSON.parse(cj.json as string);
		expect(payload.net_id).toBe('vsc-mainnet');
		expect(payload.id).toBe(CONTRACT);
		expect(payload.code).toBe(GOOD_CODE);

		const [tName, t] = out[1];
		expect(tName).toBe('transfer');
		expect(t.to).toBe('vsc.gateway');
		expect(t.amount).toBe('10.000 HBD');
	});

	it('accepts an owner field that merely restates the current owner', () => {
		// The deployer sends `owner` when it was given one, and the UI gives
		// it the current owner for an ordinary update.
		const out = substituteUpdateOps(
			honestOps({ owner: 'hive:tibfox' }),
			USER,
			'vsc-mainnet',
			expected
		);
		expect(out).toHaveLength(2);
	});

	it('matches the owner regardless of the hive: prefix or case', () => {
		expect(() =>
			substituteUpdateOps(honestOps({ owner: 'TibFox' }), USER, 'vsc-mainnet', expected)
		).not.toThrow();
	});

	it('allows a metadata-only update with no code and no fee', () => {
		const ops = [honestOps({ code: undefined, storage_proof: undefined })[0]];
		const out = substituteUpdateOps(ops, USER, 'vsc-mainnet', {
			...expected,
			code: null
		});
		expect(out).toHaveLength(1);
	});
});

describe('substituteUpdateOps — payload attacks', () => {
	it('refuses an op against a different contract', () => {
		expect(() =>
			substituteUpdateOps(
				honestOps({ id: 'vsc1BZLUrMLF7SBjU7CQptZo7b5t84qUp5APtw' }),
				USER,
				'vsc-mainnet',
				expected
			)
		).toThrow(/asked to update/);
	});

	it('refuses an ownership transfer the caller did not ask for', () => {
		expect(() =>
			substituteUpdateOps(
				honestOps({ owner: 'hive:attacker' }),
				USER,
				'vsc-mainnet',
				expected
			)
		).toThrow(/transfers the contract/);
	});

	it('refuses a blanked name', () => {
		expect(() =>
			substituteUpdateOps(honestOps({ name: '' }), USER, 'vsc-mainnet', expected)
		).toThrow(/sets name/);
	});

	it('refuses a blanked description', () => {
		expect(() =>
			substituteUpdateOps(honestOps({ description: '' }), USER, 'vsc-mainnet', expected)
		).toThrow(/sets description/);
	});

	it('refuses code that is not a build the caller accepts', () => {
		expect(() =>
			substituteUpdateOps(
				honestOps({ code: 'bafkreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
				USER,
				'vsc-mainnet',
				expected
			)
		).toThrow(/unknown provenance/);
	});

	it('refuses a code update whose op carries no code', () => {
		expect(() =>
			substituteUpdateOps(
				honestOps({ code: undefined }),
				USER,
				'vsc-mainnet',
				expected
			)
		).toThrow(/carries no code/);
	});

	it('refuses code smuggled into a metadata-only update', () => {
		expect(() =>
			substituteUpdateOps(honestOps(), USER, 'vsc-mainnet', { ...expected, code: null })
		).toThrow(/metadata-only/);
	});

	it('refuses a payload field it does not understand', () => {
		expect(() =>
			substituteUpdateOps(
				honestOps({ some_future_switch: true }),
				USER,
				'vsc-mainnet',
				expected
			)
		).toThrow(/unrecognised field/);
	});

	it('tolerates an unknown field the caller explicitly allows', () => {
		expect(() =>
			substituteUpdateOps(honestOps({ some_future_switch: true }), USER, 'vsc-mainnet', {
				...expected,
				extraAllowedFields: ['some_future_switch']
			})
		).not.toThrow();
	});

	it('refuses a runtime other than go', () => {
		expect(() =>
			substituteUpdateOps(honestOps({ runtime: 'rust' }), USER, 'vsc-mainnet', expected)
		).toThrow(/runtime/);
	});

	it('refuses a payload that is not a JSON object', () => {
		const ops = honestOps();
		(ops[0] as unknown as { data: { json: string } }).data.json = '"nope"';
		expect(() => substituteUpdateOps(ops, USER, 'vsc-mainnet', expected)).toThrow(
			/not a JSON object/
		);
	});

	it('refuses a bundle with no update op at all', () => {
		// A fee transfer on its own, which would be 10 HBD for nothing.
		const ops = [honestOps()[1]];
		expect(() => substituteUpdateOps(ops, USER, 'vsc-mainnet', expected)).toThrow(
			/no vsc.update_contract op/
		);
	});

	it('skips the check when the caller opts out, and says so by typing', () => {
		// `code: undefined` means "not checked" — the escape hatch for a host
		// that verifies the CID some other way. Documented, and deliberately
		// not the default.
		const { code: _drop, ...noCode } = expected;
		expect(() =>
			substituteUpdateOps(
				honestOps({ code: 'bafkreiwhatever' }),
				USER,
				'vsc-mainnet',
				noCode as ExpectedUpdate
			)
		).not.toThrow();
	});
});

describe('substituteUpdateOps — the envelope checks still apply', () => {
	it('refuses a create op dressed as an update bundle', () => {
		const ops = honestOps();
		(ops[0] as unknown as { data: { id: string } }).data.id = 'vsc.transfer';
		expect(() => substituteUpdateOps(ops, USER, 'vsc-mainnet', expected)).toThrow(
			/no vsc.update_contract op/
		);
	});

	it('refuses an extra custom_json leg beside the update', () => {
		const ops = honestOps();
		ops.push({
			type: 'custom_json',
			data: {
				required_auths: ['{{username}}'],
				required_posting_auths: [],
				id: 'vsc.withdraw',
				json: JSON.stringify({ net_id: 'x', amount: '1000.000', asset: 'hbd' })
			}
		} as unknown as DeployerOp);
		expect(() => substituteUpdateOps(ops, USER, 'vsc-mainnet', expected)).toThrow(
			/not in the allowed-id list/
		);
	});

	it('refuses a fee transfer to anyone but the gateway', () => {
		const ops = honestOps();
		(ops[1] as unknown as { data: { to: string } }).data.to = 'attacker';
		expect(() => substituteUpdateOps(ops, USER, 'vsc-mainnet', expected)).toThrow(
			/allowed-recipient list/
		);
	});

	it('refuses an inflated fee', () => {
		const ops = honestOps();
		(ops[1] as unknown as { data: { amount: string } }).data.amount = '5000.000 HBD';
		expect(() => substituteUpdateOps(ops, USER, 'vsc-mainnet', expected)).toThrow(
			/safety cap/
		);
	});

	it('refuses an update op authored by someone other than the signer', () => {
		const ops = honestOps();
		(ops[0] as unknown as { data: { required_auths: string[] } }).data.required_auths = [
			'someoneelse'
		];
		expect(() => substituteUpdateOps(ops, USER, 'vsc-mainnet', expected)).toThrow(
			/rather than the signing user/
		);
	});
});

describe('UPDATE_CONTRACT_TX_FIELDS', () => {
	it('lists exactly the fields the node reads off an update', () => {
		expect([...UPDATE_CONTRACT_TX_FIELDS]).toEqual([
			'net_id',
			'id',
			'name',
			'description',
			'owner',
			'runtime',
			'code',
			'storage_proof'
		]);
	});
});
