import {jest} from '@jest/globals';
import ethers from 'ethers';
import vaultAbi from '../src/resources/juicer-vault.abi.js';
import {juicerSubLoop} from '../src/config.js';

const broadcast = jest.fn();
const call = jest.fn();
const eventsAt = jest.fn();
jest.unstable_mockModule('../src/api.js', () => ({
  api: () => ({query: {system: {events: {at: eventsAt}}}}),
  sdk: jest.fn(),
}));
jest.unstable_mockModule('../src/utils/evm.js', () => ({
  provider: {_isProvider: true, call, resolveName: async address => address},
  toAccount: async address => address,
  fromAccount: () => null,
}));
jest.unstable_mockModule('../src/utils/assethub.js', () => ({metadata: jest.fn()}));
jest.unstable_mockModule('../src/discord.js', () => ({broadcast}));
const {formatAccount} = await import('../src/currencies.js');
const {Events} = await import('../src/events.js');
const {default: juicer} = await import('../src/handlers/juicer.js');

const iface = new ethers.utils.Interface([
  ...vaultAbi,
  'function hasRole(bytes32 role, address vault) view returns (bool)',
  'function decimals() view returns (uint8)',
  'event RedeemSettled(uint256 indexed requestId, uint256 collateral)',
]);
const ethVault = '0x98db179d65b8abc53946bd89b3433a4fd3bfb60c';
const btcVault = '0x507b64e0f1b2044be9971bb3112349f79e796ee9';
const newVault = '0x' + '33'.repeat(20);
const token = '0x' + '44'.repeat(20);
const alice = '0x' + '11'.repeat(20);
const bob = '0x' + '22'.repeat(20);
const height = 12345;
const events = new Events();
events.addHandler(juicer);

function chain(vault, {share, asset, decimals = 18, used = '1.275', cap = '2.22', overrides = {}}) {
  const units = value => ethers.utils.parseUnits(value, decimals);
  const reads = [];
  call.mockImplementation(async ({to, data}, blockTag) => {
    const {name, args} = iface.parseTransaction({data});
    reads.push({name, blockTag, to: to.toLowerCase()});
    const values = {
      hasRole: to.toLowerCase() === juicerSubLoop.toLowerCase() && args[0] === ethers.utils.id('VAULT_ROLE')
        && args[1].toLowerCase() === vault,
      symbol: to.toLowerCase() === token ? asset : share,
      decimals, asset: token, stayingAssets: units(used), tvlCap: units(cap),
      ...overrides,
    };
    const result = values[name];
    if (result instanceof Error) throw result;
    if (result === null) return '0x'; // empty return / missing selector
    return iface.encodeFunctionResult(name, [result]);
  });
  return {reads, units};
}

function emit(address, name, values) {
  const log = iface.encodeEventLog(iface.getEvent(name), values);
  eventsAt.mockResolvedValue([{
    phase: {isInitialization: true},
    event: {section: 'evm', method: 'Log', data: {log: {address, toHuman: () => log}}},
  }]);
  return events.emit('block-hash', height);
}

beforeEach(() => jest.clearAllMocks());

it.each([
  [ethVault, 'jETH', '2-Pool-GETH', 18],
  [btcVault, 'jBTC', 'tBTC', 18],
  [newVault, 'jNEW', 'NEW', 6],
])('reports a deposit from registered vault %s at the event block', async (vault, share, asset, decimals) => {
  const {reads, units} = chain(vault, {share, asset, decimals});
  await emit(vault, 'Deposited', [alice, units('0.025'), units('0.02')]);
  expect(broadcast).toHaveBeenCalledTimes(1);
  expect(broadcast).toHaveBeenCalledWith(
    `${formatAccount(alice)} received **0.02 ${share}** for a **0.025 ${asset}** deposit into the 🧃 ${share} vault (0.945 ${asset} remaining)`,
  );
  expect(reads.every(read => read.blockTag === height)).toBe(true);
  expect(reads.map(read => read.name)).not.toContain('totalAssets');
});

it('distinguishes the request owner from the recipient of a partial payout', async () => {
  const {units} = chain(newVault, {share: 'jNEW', asset: 'NEW', decimals: 8});
  await emit(newVault, 'RedeemRequested', [7, alice, units('0.5')]);
  await emit(newVault, 'RedeemSettled', [7, units('0.4')]);
  await emit(newVault, 'Claimed', [7, bob, units('0.125')]);
  expect(broadcast.mock.calls.map(([message]) => message)).toEqual([
    `${formatAccount(alice)} requested a withdrawal of **0.5 jNEW** from the 🧃 jNEW vault (0.945 NEW remaining)`,
    `${formatAccount(bob)} received **0.125 NEW** from a 🧃 jNEW withdrawal (0.945 NEW remaining)`,
  ]);
});

it('ignores a matching log from an unregistered contract', async () => {
  const {reads} = chain(ethVault, {share: 'jETH', asset: 'GETH'});
  await emit(newVault, 'Deposited', [alice, 100, 100]);
  expect(broadcast).not.toHaveBeenCalled();
  expect(reads.map(read => read.name)).toEqual(['hasRole']);
});

it.each([
  ['empty return data', null],
  ['Frontier revert', Object.assign(new Error('missing revert data'), {
    code: ethers.errors.CALL_EXCEPTION, data: '0x',
    error: {code: 'SERVER_ERROR', error: {code: -32603, message: 'VM Exception while processing transaction: revert', data: '0x'}},
  })],
])('uses total assets to calculate remaining room on a legacy %s', async (_, stayingAssets) => {
  chain(ethVault, {share: 'jETH', asset: 'GETH', decimals: 6, cap: '2',
    overrides: {stayingAssets, totalAssets: 1250000}});
  await emit(ethVault, 'Claimed', [3, alice, 250000]);
  expect(broadcast).toHaveBeenCalledWith(expect.stringContaining('(0.75 GETH remaining)'));
});

it.each(['0', '1', '1.5'])('shows zero remaining when usage meets or exceeds a cap of %s', async cap => {
  chain(btcVault, {share: 'jBTC', asset: 'tBTC', used: '1.5', cap});
  await emit(btcVault, 'RedeemRequested', [8, alice, 1]);
  expect(broadcast).toHaveBeenCalledWith(expect.stringContaining('(0 tBTC remaining)'));
});

it('subtracts in base units before applying the feed’s amount precision and grouping', async () => {
  const {units} = chain(newVault, {share: 'jNEW', asset: 'NEW', decimals: 6,
    used: '9007199254.740992', cap: '9007199254.740993'});
  await emit(newVault, 'Claimed', [4, bob, units('12345.6789')]);
  expect(broadcast).toHaveBeenCalledWith(
    `${formatAccount(bob)} received **12 350 NEW** from a 🧃 jNEW withdrawal (0.000001 NEW remaining)`,
  );
});

it('still reports activity when the cap read fails', async () => {
  chain(btcVault, {share: 'jBTC', asset: 'tBTC', overrides: {tvlCap: new Error('RPC unavailable')}});
  await emit(btcVault, 'Deposited', [alice, 1, 1]);
  expect(broadcast).toHaveBeenCalledWith(expect.stringContaining('deposit into the 🧃 jBTC vault (remaining capacity unavailable)'));
});

it('marks remaining room unknown when the RPC cannot read usage', async () => {
  const rpcError = Object.assign(new Error('missing revert data'), {
    code: ethers.errors.CALL_EXCEPTION, data: '0x', error: new Error('RPC timed out'),
  });
  const {reads} = chain(btcVault, {share: 'jBTC', asset: 'tBTC', overrides: {stayingAssets: rpcError}});
  await emit(btcVault, 'Claimed', [4, bob, 1]);
  expect(broadcast).toHaveBeenCalledWith(expect.stringContaining('(remaining capacity unavailable)'));
  expect(reads.map(read => read.name)).not.toContain('totalAssets');
});

it('labels raw amounts when collateral decimals are unavailable', async () => {
  chain(newVault, {share: 'jNEW', asset: 'NEW', decimals: 6, overrides: {decimals: null}});
  await emit(newVault, 'Deposited', [alice, 123, 123]);
  expect(broadcast).toHaveBeenCalledWith(expect.stringContaining('**123 base units of NEW** deposit'));
  expect(broadcast).toHaveBeenCalledWith(expect.stringContaining('(945000 base units of NEW remaining)'));
});
