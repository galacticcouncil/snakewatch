import {formatAccount, formatAsset, loadCurrency, symbol} from "../currencies.js";
import {broadcast} from "../discord.js";
import poolAbi from "../resources/aave-pool.abi.js";
import oracleAbi from "../resources/dia-oracle.abi.js";
import ERC20Mapping from "../utils/erc20mapping.js";
import {toAccount} from "../utils/evm.js";
import Borrowers from "../utils/borrowers.js";
import {notInRouter} from "./router.js";
import {getAlerts} from "../utils/alerts.js";
import ethers from "ethers";
import {borrowMarketFlag, isGigaHdxLiquidation, isGigaHdxLiquidationFunding, liquidatedAssetId} from "../markets.js";
import {isBilPool} from "./bil-depositor.js";

const borrowers = new Borrowers();

const notDusted = ({siblings}) => siblings.find(({section, method}) =>
  section === 'duster' && method === 'Dusted') === undefined;

export default function borrowingHandler(events) {
  borrowers.init();
  events
    // BIL-pool uBIL supplies/withdraws are vault mechanics already narrated by
    // the BIL feed's deposit/redemption messages — skip them here to avoid a
    // duplicate "supplied/withdrew uBIL" line.
    .onLog('Supply', poolAbi, borrowers.handler(supply), e => notInRouter(e) && !isBilPool(e))
    .onLog('Withdraw', poolAbi, borrowers.handler(withdraw), e => notInRouter(e) && notDusted(e) && !isBilPool(e))
    .onLog('Borrow', poolAbi, borrowers.handler(borrow))
    .onLog('Repay', poolAbi, borrowers.handler(repay))
    .onLog('LiquidationCall', poolAbi, borrowers.handler(liquidationCall))
    .onLog('ReserveDataUpdated', poolAbi, reserveDataUpdated)
    .onLog('OracleUpdate', oracleAbi, oracleUpdate);
}

async function supply({log: {args: {reserve, amount, onBehalfOf}}}) {
  const supplied = {currencyId: ERC20Mapping.decodeEvmAddress(reserve), amount}
  const account = await toAccount(onBehalfOf);
  const message = `${formatAccount(account)} supplied ${await formatAsset(supplied)}`;
  broadcast(message);
}

async function withdraw({log: {args: {reserve, amount, to}}}) {
  const withdrew = {currencyId: ERC20Mapping.decodeEvmAddress(reserve), amount}
  const account = await toAccount(to);
  const message = `${formatAccount(account)} withdrew ${await formatAsset(withdrew)}`;
  broadcast(message);
}

async function borrow(payload) {
  const {log: {args: {reserve, amount, onBehalfOf}}} = payload;
  if (isGigaHdxLiquidationFunding(payload, onBehalfOf)) return;
  const borrowed = {currencyId: ERC20Mapping.decodeEvmAddress(reserve), amount}
  const account = await toAccount(onBehalfOf);
  const address = payload.event.data.log.address;
  const message = `${formatAccount(account)}${borrowMarketFlag(address)} borrowed ${await formatAsset(borrowed)}`;
  broadcast(message);
}

async function repay(payload) {
  const {log: {args: {reserve, amount, user}}} = payload;
  if (isGigaHdxLiquidationFunding(payload, user)) return;
  const repaid = {currencyId: ERC20Mapping.decodeEvmAddress(reserve), amount}
  const account = await toAccount(user);
  const message = `${formatAccount(account)} repaid ${await formatAsset(repaid)}`;
  broadcast(message);
}

async function liquidationCall(payload) {
  const {log: {args}} = payload;
  const currencyId = liquidatedAssetId(ERC20Mapping.decodeEvmAddress(args.collateralAsset));
  if (currencyId != null) await loadCurrency(currencyId);
  const collateral = {currencyId, amount: args.liquidatedCollateralAmount}
  const [liquidator, user] = await Promise.all([toAccount(args.liquidator), toAccount(args.user)]);
  if (isGigaHdxLiquidation(payload)) {
    const debt = {currencyId: ERC20Mapping.decodeEvmAddress(args.debtAsset), amount: args.debtToCover};
    broadcast(`${formatAccount(liquidator)} took over ${await formatAsset(collateral)} with ${await formatAsset(debt)} debt from ${formatAccount(user)}`);
    return;
  }
  const message = `${formatAccount(liquidator)} liquidated ${await formatAsset(collateral)} of ${formatAccount(user)}`;
  broadcast(message);
}

async function reserveDataUpdated({log: {args: {reserve, liquidityRate, stableBorrowRate, variableBorrowRate}}}) {
  const currencyId = ERC20Mapping.decodeEvmAddress(reserve);
  await loadCurrency(currencyId);
  const reserveSymbol = symbol(currencyId);

  if (reserveSymbol) {
    // AAVE rates are in Ray format (27 decimals) and represent annual rates (APR)
    // Convert from Ray to decimal percentage, then calculate APY using continuous compounding
    const supplyAPR = Number(ethers.utils.formatUnits(liquidityRate, 27));
    const borrowAPR = Number(ethers.utils.formatUnits(variableBorrowRate, 27));

    // Convert APR to APY using continuous compounding: APY = e^(APR) - 1
    // This accounts for AAVE's block-by-block compounding
    const supplyAPY = Math.exp(supplyAPR) - 1;
    const borrowAPY = Math.exp(borrowAPR) - 1;

    const alerts = getAlerts();
    await alerts.checkInterestRate(reserveSymbol, 'supply', supplyAPY);
    await alerts.checkInterestRate(reserveSymbol, 'borrow', borrowAPY);
  }
}

function oracleUpdate({blockNumber}) {
  borrowers.updateAll(blockNumber);
}
