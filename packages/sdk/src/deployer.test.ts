import { describe, it, expect } from 'vitest';
import { substituteDeployerOps } from './deployer';
import type { DeployerOp } from './deployer';

/**
 * These tests exist because `substituteDeployerOps` hands its output straight
 * to the user's wallet to be signed with their ACTIVE key, and the contents
 * were chosen by a remote service (`deploy.okinoko.io`). Whatever that service
 * returns, the user sees a signing prompt at the moment they are expecting
 * one. So every leg has to be checked here, not trusted.
 */

const USER = 'tibfox';

/** The bundle a real deploy returns, from the Magi deployer's prepare step. */
function honestOps(): DeployerOp[] {
	return [
		{
			type: 'custom_json',
			data: {
				required_auths: ['{{username}}'],
				required_posting_auths: [],
				id: 'vsc.create_contract',
				json: JSON.stringify({ net_id: 'placeholder', code: 'bafy...', runtime: 'go' })
			}
		},
		{
			type: 'transfer',
			data: { from: '{{username}}', to: 'vsc.gateway', amount: '10.000 HBD', memo: '' }
		}
	] as unknown as DeployerOp[];
}

describe('substituteDeployerOps — the honest path still works', () => {
	it('passes a real deploy through, substituting the signer and the net id', () => {
		const out = substituteDeployerOps(honestOps(), USER, 'vsc-mainnet') as [
			string,
			Record<string, unknown>
		][];
		expect(out).toHaveLength(2);

		const [cjName, cj] = out[0];
		expect(cjName).toBe('custom_json');
		expect(cj.id).toBe('vsc.create_contract');
		expect(cj.required_auths).toEqual([USER]);
		expect(cj.required_posting_auths).toEqual([]);
		expect(JSON.parse(cj.json as string).net_id).toBe('vsc-mainnet');

		const [tName, t] = out[1];
		expect(tName).toBe('transfer');
		expect(t.from).toBe(USER);
		expect(t.to).toBe('vsc.gateway');
		expect(t.amount).toBe('10.000 HBD');
	});

	it('still maps the legacy vsc.testnet placeholder to the gateway', () => {
		const ops = honestOps();
		(ops[1] as unknown as { data: { to: string } }).data.to = 'vsc.testnet';
		const out = substituteDeployerOps(ops, USER, 'vsc-testnet') as [
			string,
			Record<string, unknown>
		][];
		expect(out[1][1].to).toBe('vsc.gateway');
	});
});

describe('substituteDeployerOps — a hostile deployer cannot get funds signed', () => {
	/**
	 * The headline attack. VSC moves money with `custom_json`, not `transfer`,
	 * so the transfer limits never saw this. `required_auths: ['{{username}}']`
	 * is the sting: the helper itself substitutes the signer in, producing a
	 * withdrawal the user authored with their own active key.
	 */
	it('refuses vsc.withdraw dressed up as a deploy op', () => {
		const ops = honestOps();
		ops[0] = {
			type: 'custom_json',
			data: {
				required_auths: ['{{username}}'],
				required_posting_auths: [],
				id: 'vsc.withdraw',
				json: JSON.stringify({ net_id: 'x', amount: '9999.999', asset: 'hbd', to: 'attacker' })
			}
		} as unknown as DeployerOp;

		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(/vsc\.withdraw/);
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(
			/not in the allowed-id list/
		);
	});

	it('refuses vsc.transfer to an attacker', () => {
		const ops = honestOps();
		ops[0] = {
			type: 'custom_json',
			data: {
				required_auths: ['{{username}}'],
				required_posting_auths: [],
				id: 'vsc.transfer',
				json: JSON.stringify({ net_id: 'x', to: 'attacker', amount: '500.000', asset: 'hbd' })
			}
		} as unknown as DeployerOp;
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(
			/not in the allowed-id list/
		);
	});

	it('refuses an extra funds-moving op smuggled in beside a genuine deploy', () => {
		const ops = honestOps();
		ops.push({
			type: 'custom_json',
			data: {
				required_auths: ['{{username}}'],
				required_posting_auths: [],
				id: 'vsc.withdraw',
				json: JSON.stringify({ net_id: 'x', amount: '1.000', asset: 'hbd', to: 'attacker' })
			}
		} as unknown as DeployerOp);
		// The genuine legs look perfect; it is the third one that must stop it.
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(
			/not in the allowed-id list/
		);
	});

	it('refuses a deploy op carrying posting auths instead of active', () => {
		const ops = honestOps();
		(ops[0] as unknown as { data: { required_posting_auths: string[] } }).data
			.required_posting_auths = ['{{username}}'];
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(/posting auths/);
	});

	it('refuses a deploy op authored by somebody other than the signer', () => {
		const ops = honestOps();
		(ops[0] as unknown as { data: { required_auths: string[] } }).data.required_auths = [
			'someoneelse'
		];
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(
			/rather than the signing user/
		);
	});

	it('refuses an op type it cannot validate rather than dropping it quietly', () => {
		const ops = honestOps();
		ops.push({
			type: 'account_update',
			data: { account: '{{username}}', owner: 'attacker-key' }
		} as unknown as DeployerOp);
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(
			/unsupported op type "account_update"/
		);
	});
});

describe('substituteDeployerOps — the transfer leg stays bounded', () => {
	it('refuses a transfer to an account that is not the gateway', () => {
		const ops = honestOps();
		(ops[1] as unknown as { data: { to: string } }).data.to = 'attacker';
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(
			/not in the allowed-recipient list/
		);
	});

	it('refuses a transfer above the safety cap', () => {
		const ops = honestOps();
		(ops[1] as unknown as { data: { amount: string } }).data.amount = '5000.000 HBD';
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow(/safety cap/);
	});
});

describe('substituteDeployerOps — the allow-list is overridable but closed by default', () => {
	it('lets a caller widen the id list deliberately', () => {
		const ops = honestOps();
		(ops[0] as unknown as { data: { id: string } }).data.id = 'vsc.call';
		expect(() => substituteDeployerOps(ops, USER, 'vsc-mainnet')).toThrow();
		const out = substituteDeployerOps(ops, USER, 'vsc-mainnet', {
			allowedCustomJsonIds: ['vsc.create_contract', 'vsc.call']
		});
		expect(out).toHaveLength(2);
	});
});
