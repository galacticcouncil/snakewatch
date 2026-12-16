import ethers from "ethers";
import {api} from "../api.js";
import {getAlerts} from "../utils/alerts.js";
import {analyzeBytecode, attempt, probeContract, probeDeployer} from "../utils/contractIntel.js";

const looperFactory = '0xc9efdc68f8a107a27ab4ac614eb3c5ed25b95522';
const looperImplementation = '0xdae510c0e55d6d6c845366361ed3eb989a064cc0';
const looper = new ethers.utils.Interface([
  'event PositionCreated(uint256 indexed tokenId, address position)',
]);

// Addresses already holding bytecode, so normal calls to them are skipped without a chain
// read. Seeded once at init from evm.accountCodes and extended as new deploys are seen.
const knownContracts = new Set();

// Frontier emits evm.Created only for top-level deploys; contracts deployed through a
// factory / CREATE2 surface as ethereum.Executed + evm.Log with no Created event. Catch
// every deployment by spotting addresses whose bytecode went from empty to non-empty
// within the block — covers factory, CREATE2 and top-level alike.
export default function deploymentHandler(events) {
  if (!getAlerts().deploymentsEnabled()) return; // alert disabled → don't watch anything

  events.on('ethereum', 'Executed', executedHandler);
  seedKnownContracts().catch(e => console.error('deployment alert: failed to seed known contracts', e));
}

async function seedKnownContracts() {
  const keys = await api().query.evm.accountCodes.keys();
  for (const key of keys) knownContracts.add(key.args[0].toString().toLowerCase());
  console.log(`deployment alert: seeded ${knownContracts.size} known contracts`);
}

async function executedHandler({event, siblings, blockNumber, blockHash}) {
  const candidates = candidateAddresses(event, siblings);
  if (!candidates.size) return;

  const {data} = event;
  const deployer = data.from?.toString().toLowerCase();
  const target = data.to?.toString().toLowerCase();
  const txHash = data.transactionHash?.toString();

  let parentHash;
  for (const address of candidates) {
    if (knownContracts.has(address)) continue; // deployed before — not news

    parentHash ??= await api().rpc.chain.getBlockHash(blockNumber - 1);
    const [before, after] = await Promise.all([
      api().query.evm.accountCodes.at(parentHash, address),
      api().query.evm.accountCodes.at(blockHash, address),
    ]);
    if (after.toHex() === '0x') continue; // not a contract (EOA / empty call target)

    knownContracts.add(address); // remember so we never re-check it
    if (before.toHex() === '0x') {
      const intel = await inspectDeployment(address, after.toHex(), deployer, target, siblings);
      if (intel === null) continue;
      await getAlerts().checkDeployment(address, blockNumber, {deployer, txHash, ...intel});
    }
  }
}

// the outer target can be dispatch, and a batch can create several contracts
function openedByLooper(address, siblings) {
  return siblings.some(({section, method, data}) => {
    if (section !== 'evm' || method !== 'Log') return false;
    const log = data?.log;
    if (log?.address?.toString().toLowerCase() !== looperFactory) return false;
    try {
      return looper.parseLog(log.toHuman()).args.position.toLowerCase() === address;
    } catch {
      return false;
    }
  });
}

// only a confirmed position returns null. failed enrichment still sends a bare alert.
async function inspectDeployment(address, codeHex, deployer, target, siblings) {
  try {
    const code = analyzeBytecode(codeHex);
    if (code.minimalProxyImpl === looperImplementation && openedByLooper(address, siblings)) return null;

    // "via" identifies the outer call target, which may forward to a factory
    const factory = target && target !== address ? target : null;
    const [probe, deployerIntel, factoryKnown] = await Promise.all([
      probeContract(address),
      deployer ? probeDeployer(deployer) : null,
      factory ? analyzeKnownFactory(factory) : null,
    ]);
    return {code, probe, deployerIntel, factory, factoryKind: factoryKnown};
  } catch (e) {
    console.error('deployment alert: intel gathering failed for', address, e);
    return {};
  }
}

async function analyzeKnownFactory(factory) {
  const code = await attempt(() => api().query.evm.accountCodes(factory));
  return code ? analyzeBytecode(code.toHex()).kind : null;
}

// EVM addresses touched by this transaction that could be freshly deployed contracts:
// the call target and any log-emitting contracts in the same extrinsic.
function candidateAddresses({data: {to}}, siblings) {
  const addresses = new Set();
  if (to) addresses.add(to.toString().toLowerCase());
  for (const {section, method, data} of siblings) {
    if (section === 'evm' && method === 'Log') {
      const address = data?.log?.address;
      if (address) addresses.add(address.toString().toLowerCase());
    }
  }
  return addresses;
}
