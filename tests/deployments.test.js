import {jest} from '@jest/globals';
import ethers from 'ethers';

const factory = '0xc9Efdc68F8a107A27aB4ac614Eb3c5eD25B95522';
const position = '0xf0f87058e6c7962bc9e5deee534ab9db199a0ab3';
const clone = '0x363d3d373d3d3d363d73dae510c0e55d6d6c845366361ed3eb989a064cc05af43d82803e903d91602b57fd5bf3';
const dispatch = '0x0000000000000000000000000000000000000401';
const sender = '0x553f022201fa7c88e6cc10d1c688b157d6fa7775';
const other = '0x' + 'ab'.repeat(20);
const createdTopic = '0x6f23ba7c56b927709c898587fada36e2b38dc221747050eebf0113236beb7aac';
const log = (address, fields = {}) => ({
  section: 'evm', method: 'Log', data: {log: {address, toHuman: () => ({address, ...fields})}},
});
const opened = (address, emitter = factory, id = 1) => log(emitter, {
  topics: [createdTopic, ethers.utils.hexZeroPad(ethers.utils.hexlify(id), 32)],
  data: ethers.utils.hexZeroPad(address, 32),
});

const checkDeployment = jest.fn();
const probeContract = jest.fn();
const accountCodes = Object.assign(jest.fn(), {keys: async () => [], at: jest.fn()});
jest.unstable_mockModule('../src/api.js', () => ({
  api: () => ({query: {evm: {accountCodes}}, rpc: {chain: {getBlockHash: async () => 'parent'}}}),
}));
jest.unstable_mockModule('../src/utils/alerts.js', () => ({
  getAlerts: () => ({deploymentsEnabled: () => true, checkDeployment}),
}));
const {analyzeBytecode, attempt} = await import('../src/utils/contractIntel.js');
jest.unstable_mockModule('../src/utils/contractIntel.js', () => ({
  analyzeBytecode, attempt, probeContract, probeDeployer: jest.fn(),
}));

let execute;
beforeEach(async () => {
  jest.resetModules();
  jest.clearAllMocks();
  const {default: deploymentHandler} = await import('../src/handlers/deployments.js');
  deploymentHandler({on: (section, method, callback) => { execute = callback; }});
});

async function deploy(codes, logs, to = dispatch) {
  accountCodes.at.mockImplementation((hash, address) => ({
    toHex: () => hash === 'parent' ? '0x' : codes[address] ?? '0x',
  }));
  await execute({
    blockNumber: 18199384, blockHash: 'current', event: {data: {from: sender, to}},
    siblings: [...Object.keys(codes).map(address => log(address)), ...logs],
  });
}

it('skips the mainnet Looper position through dispatch before probing and remembers it', async () => {
  await deploy({[position]: clone}, [log(factory, {topics: [], data: '0x'}), opened(position)]);
  await deploy({[position]: clone}, []);
  expect(probeContract).not.toHaveBeenCalled();
  expect(checkDeployment).not.toHaveBeenCalled();
});

it('skips multiple positions opened directly at the factory', async () => {
  await deploy({[position]: clone, [other]: clone}, [opened(position), opened(other, factory, 2)], factory);
  expect(checkDeployment).not.toHaveBeenCalled();
});

it('still alerts for an identical clone in the same batch without its own factory event', async () => {
  await deploy({[position]: clone, [other]: clone}, [opened(position)]);
  expect(checkDeployment).toHaveBeenCalledTimes(1);
  expect(checkDeployment).toHaveBeenCalledWith(other, 18199384, expect.objectContaining({deployer: sender}));
});

it.each([
  ['missing event', clone, []],
  ['untrusted emitter', clone, [opened(position, other)]],
  ['malformed factory log', clone, [log(factory, {topics: [createdTopic, ethers.constants.HashZero], data: '0x'})]],
  ['different implementation', clone.replace('dae510c0', 'deadbeef'), [opened(position)]],
  ['ordinary contract', '0x60806040', [opened(position)]],
])('keeps the deployment alert (%s)', async (_, code, logs) => {
  await deploy({[position]: code}, logs);
  expect(checkDeployment).toHaveBeenCalledWith(position, 18199384, expect.any(Object));
});
