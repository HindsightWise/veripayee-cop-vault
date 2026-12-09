import { ethers } from "ethers";
import { AEVUM_NETWORK } from "../../kernel/config.mjs";

const ERC20_READ_ABI = [
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address) view returns (uint256)",
];

async function jsonRpc(rpcUrl, method, params = []) {
  if (!String(rpcUrl || "").startsWith("https://")) {
    throw new Error(`RPC URL must use https:// scheme: ${rpcUrl}`);
  }
  const resp = await fetch(rpcUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    throw new Error(`RPC HTTP ${resp.status} from ${rpcUrl}`);
  }
  const body = await resp.json();
  if (body.error) {
    throw new Error(`RPC error ${body.error.code}: ${body.error.message}`);
  }
  return body.result;
}

/**
 * Read-only probe against live QDay Aevum Testnet (Chain 44005).
 * Never signs or broadcasts transactions.
 */
export async function probeAevumTestnet({
  rpcUrl = AEVUM_NETWORK.rpcUrl,
  accountAddress = AEVUM_NETWORK.payoutRailAddress,
} = {}) {
  const [chainIdHex, blockHex] = await Promise.all([
    jsonRpc(rpcUrl, "eth_chainId"),
    jsonRpc(rpcUrl, "eth_blockNumber"),
  ]);
  const chainId = Number.parseInt(chainIdHex, 16);
  const blockNumber = Number.parseInt(blockHex, 16);

  const iface = new ethers.Interface(ERC20_READ_ABI);
  const [symbolHex, decimalsHex, balHex, nativeBalHex] = await Promise.all([
    jsonRpc(rpcUrl, "eth_call", [{ to: AEVUM_NETWORK.tusd8Address, data: iface.encodeFunctionData("symbol") }, "latest"]),
    jsonRpc(rpcUrl, "eth_call", [{ to: AEVUM_NETWORK.tusd8Address, data: iface.encodeFunctionData("decimals") }, "latest"]),
    jsonRpc(rpcUrl, "eth_call", [{ to: AEVUM_NETWORK.tusd8Address, data: iface.encodeFunctionData("balanceOf", [accountAddress]) }, "latest"]),
    jsonRpc(rpcUrl, "eth_getBalance", [accountAddress, "latest"]),
  ]);

  const [symbol] = iface.decodeFunctionResult("symbol", symbolHex);
  const [decimals] = iface.decodeFunctionResult("decimals", decimalsHex);
  const [tusd8Balance] = iface.decodeFunctionResult("balanceOf", balHex);

  return Object.freeze({
    network: AEVUM_NETWORK.name,
    rpcUrl,
    explorerUrl: AEVUM_NETWORK.explorerUrl,
    chainId,
    chainIdExpected: AEVUM_NETWORK.chainId,
    chainMatch: chainId === AEVUM_NETWORK.chainId,
    blockNumber,
    tusd8Address: AEVUM_NETWORK.tusd8Address,
    tusd8Symbol: String(symbol),
    tusd8Decimals: Number(decimals),
    accountAddress,
    nativeBalanceTqday: ethers.formatEther(BigInt(nativeBalHex)),
    tusd8BalanceFormatted: ethers.formatUnits(tusd8Balance, Number(decimals)),
  });
}
