import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { AEVUM_NETWORK } from "../src/kernel/config.mjs";
import { compileContracts } from "../src/kernel/compiler.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

const privateKey = process.env.AEVUM_DEPLOYER_PRIVATE_KEY;
if (!privateKey) {
  console.error(
    "ERROR: Set AEVUM_DEPLOYER_PRIVATE_KEY in your shell environment (never commit private keys to files).\n" +
      `Claim 1 tQDAY + 5 tUSD8 first in QDay Discord #faucet: /faucet ${AEVUM_NETWORK.payoutRailAddress}`,
  );
  process.exit(1);
}

const rpcUrl = process.env.AEVUM_RPC_URL || AEVUM_NETWORK.rpcUrl;
if (!rpcUrl.startsWith("https://")) {
  throw new Error(`AEVUM_RPC_URL must use https:// scheme: ${rpcUrl}`);
}
const provider = new ethers.JsonRpcProvider(rpcUrl, AEVUM_NETWORK.chainId);
const wallet = new ethers.Wallet(privateKey, provider);

const network = await provider.getNetwork();
if (Number(network.chainId) !== AEVUM_NETWORK.chainId) {
  throw new Error(`Expected Aevum chainId ${AEVUM_NETWORK.chainId}, got ${network.chainId}`);
}

const balanceWei = await provider.getBalance(wallet.address);
if (balanceWei === 0n) {
  throw new Error(
    `Deployer ${wallet.address} has 0 tQDAY on Aevum Testnet. Claim gas via Discord /faucet ${wallet.address} first.`,
  );
}

const { contracts } = compileContracts(projectRoot);
console.log(`Deploying from ${wallet.address} (balance=${ethers.formatEther(balanceWei)} tQDAY) to Aevum 44005...`);

const registryFactory = new ethers.ContractFactory(
  contracts.AevumPayeeRegistry.abi,
  contracts.AevumPayeeRegistry.bytecode,
  wallet,
);
const registry = await registryFactory.deploy();
await registry.waitForDeployment();
const registryAddr = await registry.getAddress();

const vaultFactory = new ethers.ContractFactory(
  contracts.AevumScopedPaymentVault.abi,
  contracts.AevumScopedPaymentVault.bytecode,
  wallet,
);
const vault = await vaultFactory.deploy(AEVUM_NETWORK.tusd8Address, registryAddr);
await vault.waitForDeployment();
const vaultAddr = await vault.getAddress();

const deployment = {
  network: AEVUM_NETWORK.name,
  chainId: AEVUM_NETWORK.chainId,
  rpcUrl,
  explorerUrl: AEVUM_NETWORK.explorerUrl,
  deployer: wallet.address,
  tusd8Address: AEVUM_NETWORK.tusd8Address,
  contracts: {
    AevumPayeeRegistry: registryAddr,
    AevumScopedPaymentVault: vaultAddr,
  },
  explorerLinks: {
    AevumPayeeRegistry: `${AEVUM_NETWORK.explorerUrl}/address/${registryAddr}`,
    AevumScopedPaymentVault: `${AEVUM_NETWORK.explorerUrl}/address/${vaultAddr}`,
  },
  deployedAtUtc: new Date().toISOString(),
};

const outPath = path.join(projectRoot, "deployment_aevum_44005.json");
fs.writeFileSync(outPath, JSON.stringify(deployment, null, 2));
console.log(JSON.stringify(deployment, null, 2));
