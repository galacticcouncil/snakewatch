// Dedicated Aave V3 BIL money-market pool on Hydration.
export const BIL_MONEY_MARKET_POOL_ADDRESS = '0x69310fda58c819ad82df7d2cb61841c853337a53';

// Includes its own leading space for insertion after the account marker.
export function borrowMarketFlag(address) {
  return address.toString().toLowerCase() === BIL_MONEY_MARKET_POOL_ADDRESS ? ' 🇧🇷' : '';
}

const ST_HDX = 670;
const GIGAHDX = 67;
// Treasury doubles as the GIGAHDX liquidation account (runtime GigaHdxLiquidationSupport).
const TREASURY_EVM_ADDRESS = '0x6d6f646c70792f74727372790000000000000000';

// GIGAHDX is the aToken of stHDX: Aave logs the underlying as collateral, but what
// the position holds and the liquidator receives is GIGAHDX, 1:1 in amount.
export const liquidatedAssetId = currencyId => currencyId === ST_HDX ? GIGAHDX : currencyId;

// Treasury takes over the seized GIGAHDX and the HOLLAR debt instead of selling it.
export const isGigaHdxLiquidation = ({siblings}) =>
  siblings.some(({section, method}) => section === 'liquidation' && method === 'GigaHdxLiquidated');

// GIGAHDX liquidations are funded by Treasury borrowing HOLLAR (and repaying any
// surplus) within the same extrinsic. That is plumbing, not a Treasury loan.
export const isGigaHdxLiquidationFunding = (payload, address) =>
  address.toLowerCase() === TREASURY_EVM_ADDRESS && isGigaHdxLiquidation(payload);
