import {
  BIL_MONEY_MARKET_POOL_ADDRESS,
  borrowMarketFlag,
  isGigaHdxLiquidation,
  isGigaHdxLiquidationFunding,
  liquidatedAssetId,
} from "../src/markets.js";

describe("borrow market flag", () => {
  it("marks the checksummed BIL pool address", () => {
    const address = {toString: () => "0x69310FdA58c819aD82df7d2Cb61841C853337a53"};
    expect(borrowMarketFlag(address)).toBe(" 🇧🇷");
  });

  it("marks the lowercase BIL pool address", () => {
    expect(borrowMarketFlag(BIL_MONEY_MARKET_POOL_ADDRESS)).toBe(" 🇧🇷");
  });

  it("does not mark another money-market pool", () => {
    expect(borrowMarketFlag("0x" + "77".repeat(20))).toBe("");
  });
});

describe("GIGAHDX liquidations", () => {
  const treasury = "0x6d6F646c70792f74727372790000000000000000";
  const liquidation = {siblings: [{section: "evm", method: "Log"}, {section: "liquidation", method: "GigaHdxLiquidated"}]};

  it("shows stHDX collateral as GIGAHDX and leaves other assets alone", () => {
    expect(liquidatedAssetId(670)).toBe(67);
    expect(liquidatedAssetId(19)).toBe(19);
    expect(liquidatedAssetId(null)).toBe(null);
  });

  it("tells takeovers from ordinary liquidations", () => {
    expect(isGigaHdxLiquidation(liquidation)).toBe(true);
    expect(isGigaHdxLiquidation({siblings: [{section: "liquidation", method: "Liquidated"}]})).toBe(false);
  });

  it("recognises the Treasury funding leg", () => {
    expect(isGigaHdxLiquidationFunding(liquidation, treasury)).toBe(true);
  });

  it("keeps ordinary Treasury borrows and other borrowers", () => {
    const ordinary = {siblings: [{section: "evm", method: "Log"}, {section: "liquidation", method: "Liquidated"}]};
    expect(isGigaHdxLiquidationFunding(ordinary, treasury)).toBe(false);
    expect(isGigaHdxLiquidationFunding(liquidation, "0x" + "11".repeat(20))).toBe(false);
  });
});
