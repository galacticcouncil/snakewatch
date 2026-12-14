import ethers from "ethers";
import {juicerSubLoop} from "../config.js";
import {formatAccount} from "../currencies.js";
import {broadcast} from "../discord.js";
import vaultAbi from "../resources/juicer-vault.abi.js";
import {provider, toAccount} from "../utils/evm.js";

const vaultRole = ethers.utils.id('VAULT_ROLE');
const loop = new ethers.Contract(juicerSubLoop, ['function hasRole(bytes32, address) view returns (bool)'], provider);
const tokenAbi = ['function symbol() view returns (string)', 'function decimals() view returns (uint8)'];
const numbers = new Intl.NumberFormat('en-US', {maximumSignificantDigits: 6});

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
  return {symbol, decimals};
}

async function capUsed(vault, at) {
  try {
    return await vault.stayingAssets(at);
  } catch (error) {
    // Earlier implementations used totalAssets() for the deposit check and
    // revert with empty data for the unknown stayingAssets() selector.
    // ethers also wraps transport failures as empty CALL_EXCEPTIONs. Frontier
    // puts the actual EVM revert in the nested JSON-RPC error.
    const cause = error.error?.error ?? error.error;
    const reverted = !cause || (cause.data === '0x' && /revert/i.test(cause.message));
    if (error.code === ethers.errors.CALL_EXCEPTION && error.data === '0x' && reverted) {
      return vault.totalAssets(at);
    }
    throw error;
  }
}

async function notify({event, log: {name, args}, blockNumber}) {
  const address = event.data.log.address.toString();
  const at = {blockTag: blockNumber};
  // Matching an event signature alone doesn't identify a Juicer vault.
  if (!await loop.hasRole(vaultRole, address, at)) return;

  const vault = new ethers.Contract(address, vaultAbi, provider);
  const recipient = args.user ?? args.owner ?? args.receiver;
  const [who, share, collateral, used, cap] = await Promise.all([
    toAccount(recipient).then(formatAccount).catch(() => `\`${recipient}\``),
    vault.symbol(at).catch(() => address),
    collateralMetadata(vault, at).catch(() => ({symbol: 'collateral', decimals: null})),
    capUsed(vault, at).catch(() => null),
    vault.tvlCap(at).catch(() => null),
  ]);

  // Juicer mints and escrows shares on the collateral's scale, including for
  // collateral with fewer decimals than the vault's ERC-20 decimals().
  const amount = value => collateral.decimals === null
    ? value.toString()
    : numbers.format(ethers.utils.formatUnits(value, collateral.decimals));
  const unit = symbol => collateral.decimals === null ? `base units of ${symbol}` : symbol;
  const asset = unit(collateral.symbol);
  let action;
  switch (name) {
    case 'Deposited':
      action = `**${amount(args.assets)} ${asset}** deposited for ${who}`;
      break;
    case 'RedeemRequested':
      action = `${who} requested withdrawal #${args.requestId} of **${amount(args.shares)} ${unit(share)}**`;
      break;
    case 'Claimed':
      action = `withdrawal #${args.requestId} paid **${amount(args.collateral)} ${asset}** to ${who}`;
      break;
  }
  const usage = used === null ? '' : `${amount(used)} / `;
  const limit = cap === null ? 'unavailable' : `**${usage}${amount(cap)} ${asset}**`;
  broadcast(`🧃 **${share}** · ${action} · deposit cap ${limit}`);
}
