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
  [ethVault, 'jETH', '2-Pool-GETH', 18, '2-Pool-GETH'],
  [btcVault, 'jBTC', 'tBTC', 18, 'BTC'],
  [newVault, 'jNEW', 'NEW', 6, 'NEW'],
])('reports a deposit from registered vault %s at the event block', async (vault, share, asset, decimals, displayAsset) => {
  const {reads, units} = chain(vault, {share, asset, decimals});
  await emit(vault, 'Deposited', [alice, units('0.025'), units('0.02')]);
  expect(broadcast).toHaveBeenCalledTimes(1);
  expect(broadcast).toHaveBeenCalledWith(
    `${formatAccount(alice)} deposited **0.025 ${displayAsset}** to 🍊 Juicer lowering capacity to 0.945 ${displayAsset}`,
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
    `${formatAccount(alice)} requested a withdrawal of **0.5 jNEW** from 🍊 Juicer increasing capacity to 0.945 NEW`,
    `${formatAccount(bob)} has withdrawn **0.125 NEW** from 🍊 Juicer (0.945 NEW remaining)`,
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
])('reports a capacity increase only on payout for a legacy vault (%s)', async (_, stayingAssets) => {
  chain(ethVault, {share: 'jETH', asset: 'GETH', decimals: 6, cap: '2',
    overrides: {stayingAssets, totalAssets: 1500000}});
  await emit(ethVault, 'RedeemRequested', [3, alice, 250000]);
  chain(ethVault, {share: 'jETH', asset: 'GETH', decimals: 6, cap: '2',
    overrides: {stayingAssets, totalAssets: 1250000}});
  await emit(ethVault, 'Claimed', [3, alice, 250000]);
  expect(broadcast.mock.calls.map(([message]) => message)).toEqual([
    `${formatAccount(alice)} requested a withdrawal of **0.25 jETH** from 🍊 Juicer (0.5 GETH remaining)`,
    `${formatAccount(alice)} has withdrawn **0.25 GETH** from 🍊 Juicer increasing capacity to 0.75 GETH`,
  ]);
});

it.each(['0', '1', '1.5'])('shows zero remaining when usage meets or exceeds a cap of %s', async cap => {
  chain(btcVault, {share: 'jBTC', asset: 'tBTC', used: '1.5', cap});
  await emit(btcVault, 'RedeemRequested', [8, alice, 1]);
  expect(broadcast).toHaveBeenCalledWith(expect.stringContaining('(0 BTC remaining)'));
});

it('subtracts in base units before applying the feed’s amount precision and grouping', async () => {
  const {units} = chain(newVault, {share: 'jNEW', asset: 'NEW', decimals: 6,
    used: '9007199254.740992', cap: '9007199254.740993'});
  await emit(newVault, 'Claimed', [4, bob, units('12345.6789')]);
  expect(broadcast).toHaveBeenCalledWith(
    `${formatAccount(bob)} has withdrawn **12 350 NEW** from 🍊 Juicer (0.000001 NEW remaining)`,
  );
});

it('still reports activity when the cap read fails', async () => {
  chain(btcVault, {share: 'jBTC', asset: 'tBTC', overrides: {tvlCap: new Error('RPC unavailable')}});
  await emit(btcVault, 'Deposited', [alice, 1, 1]);
  expect(broadcast).toHaveBeenCalledWith(expect.stringContaining('to 🍊 Juicer (remaining capacity unavailable)'));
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
  chain(btcVault, {share: 'jBTC', asset: 'tBTC', decimals: 18, overrides: {decimals: null}});
  await emit(btcVault, 'Deposited', [alice, 123, 123]);
  expect(broadcast).toHaveBeenCalledWith(
    `${formatAccount(alice)} deposited **123 base units of tBTC** to 🍊 Juicer lowering capacity to 945000000000000000 base units of tBTC`,
  );
});
