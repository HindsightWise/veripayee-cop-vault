export const AEVUM_NETWORK = Object.freeze({
  name: "QDay Aevum",
  chainId: 44005,
  chainIdHex: "0xabe5",
  rpcUrl: "https://rpc-test.qday.info",
  explorerUrl: "https://explorer-test.qday.info",
  nativeCurrency: Object.freeze({
    name: "Test QDay",
    symbol: "tQDAY",
    decimals: 18,
  }),
  tusd8Address: "0x456569838f1d43009A91ebA4263147Afd7233483",
  tusd8Decimals: 6,
  tusd8Symbol: "tUSD8",
  payoutRailAddress: "0xAE09ff9b881bD73796a2DEf85e1688aC4d3cA84B",
});

export const MATCH_STATUS_LABELS = Object.freeze({
  0: "UNREGISTERED",
  1: "MATCH",
  2: "NAME_MISMATCH",
  3: "REVOKED",
});
