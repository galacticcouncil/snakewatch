// CollateralVault events and views used by the activity feed.
export default [
  'event Deposited(address indexed user, uint256 assets, uint256 shares)',
  'event RedeemRequested(uint256 indexed requestId, address indexed owner, uint256 shares)',
  'event Claimed(uint256 indexed requestId, address indexed receiver, uint256 collateral)',
  'function symbol() view returns (string)',
  'function asset() view returns (address)',
  'function tvlCap() view returns (uint256)',
  'function stayingAssets() view returns (uint256)',
  'function totalAssets() view returns (uint256)',
];
