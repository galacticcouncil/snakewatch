import ethers from "ethers";
import {juicerSubLoop} from "../config.js";
import {formatAccount, formatTokenAmount} from "../currencies.js";
import {broadcast} from "../discord.js";
import vaultAbi from "../resources/juicer-vault.abi.js";
import {provider, toAccount} from "../utils/evm.js";

const vaultRole = ethers.utils.id('VAULT_ROLE');
const loop = new ethers.Contract(juicerSubLoop, ['function hasRole(bytes32, address) view returns (bool)'], provider);
const tokenAbi = ['function symbol() view returns (string)', 'function decimals() view returns (uint8)'];
const juicerLabel = '🍊 Juicer';

export default function juicerHandler(events) {
  events
    .onLog('Deposited', vaultAbi, notify)
    .onLog('RedeemRequested', vaultAbi, notify)
    .onLog('Claimed', vaultAbi, notify);
}

async function collateralMetadata(vault, at) {
  const address = await vault.asset(at);
  const token = new ethers.Contract(address, tokenAbi, provider);
  const [symbol, decimals] = await Promise.all([
    token.symbol(at).catch(() => address),
    token.decimals(at).catch(() => null),
  ]);
  // Show tBTC amounts in BTC. Unscaled base units keep the token's own symbol.
  return {symbol: symbol === 'tBTC' && decimals !== null ? 'BTC' : symbol, decimals};
}

async function capUsage(vault, at) {
  try {
    // Queued exits already free room on vaults that count only staying assets.
    return {used: await vault.stayingAssets(at), releaseEvent: 'RedeemRequested'};
  } catch (error) {
    // Earlier implementations used totalAssets() for the deposit check and
    // revert with empty data for the unknown stayingAssets() selector.
    // ethers also wraps transport failures as empty CALL_EXCEPTIONs. Frontier
    // puts the actual EVM revert in the nested JSON-RPC error.
    const cause = error.error?.error ?? error.error;
    const reverted = !cause || (cause.data === '0x' && /revert/i.test(cause.message));
    if (error.code === ethers.errors.CALL_EXCEPTION && error.data === '0x' && reverted) {
      return {used: await vault.totalAssets(at), releaseEvent: 'Claimed'};
    }
    throw error;
  }
}

function formatCapacity(name, cap, usage, amount) {
  if (cap === null || usage === null) return '(remaining capacity unavailable)';
  const {used, releaseEvent} = usage;
  const hasRoom = cap.gt(used);
  const remaining = amount(hasRoom ? cap.sub(used) : 0);
  if (name === 'Deposited') return `lowering capacity to ${remaining}`;
  if (name === releaseEvent && hasRoom) return `increasing capacity to ${remaining}`;
  return `(${remaining} remaining)`;
}

async function notify({event, log: {name, args}, blockNumber}) {
  const address = event.data.log.address.toString();
  const at = {blockTag: blockNumber};
  // Matching an event signature alone doesn't identify a Juicer vault.
  if (!await loop.hasRole(vaultRole, address, at)) return;

  const vault = new ethers.Contract(address, vaultAbi, provider);
  const recipient = args.user ?? args.owner ?? args.receiver;
  const [who, share, collateral, usage, cap] = await Promise.all([
    toAccount(recipient).then(formatAccount).catch(() => `\`${recipient}\``),
    name === 'RedeemRequested' ? vault.symbol(at).catch(() => address) : null,
    collateralMetadata(vault, at).catch(() => ({symbol: 'collateral', decimals: null})),
    capUsage(vault, at).catch(() => null),
    vault.tvlCap(at).catch(() => null),
  ]);

  // Juicer mints and escrows shares on the collateral's scale, including for
  // collateral with fewer decimals than the vault's ERC-20 decimals().
  const amount = (value, symbol = collateral.symbol) => collateral.decimals === null
    ? `${value} base units of ${symbol}`
    : formatTokenAmount(value, collateral.decimals, symbol);
  const capacity = formatCapacity(name, cap, usage, amount);
  let action;
  switch (name) {
    case 'Deposited':
      action = `deposited **${amount(args.assets)}** to ${juicerLabel}`;
      break;
    case 'RedeemRequested':
      action = `requested a withdrawal of **${amount(args.shares, share)}** from ${juicerLabel}`;
      break;
    case 'Claimed':
      action = `has withdrawn **${amount(args.collateral)}** from ${juicerLabel}`;
      break;
  }
  broadcast(`${who} ${action} ${capacity}`);
}
