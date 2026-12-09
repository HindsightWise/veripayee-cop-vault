import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import ganache from "ganache";
import { AEVUM_NETWORK } from "../src/kernel/config.mjs";
import { KernelEventBus } from "../src/kernel/events.mjs";
import { compileContracts } from "../src/kernel/compiler.mjs";
import { computeNormalizedNameHash, runPreflightCheck } from "../src/features/payee_registry/index.mjs";
import { buildSessionPolicy, deriveInvoiceId, formatTusd8, parseTusd8 } from "../src/features/payment_vault/index.mjs";
import { probeAevumTestnet } from "../src/features/rpc_client/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

async function runDemo() {
  const bus = new KernelEventBus();
  const { contracts } = compileContracts(projectRoot);
  const gProvider = ganache.provider({
    logging: { quiet: true },
    chain: { chainId: AEVUM_NETWORK.chainId },
    wallet: { totalAccounts: 5, defaultBalance: 10 },
  });
  const provider = new ethers.BrowserProvider(gProvider);
  const [owner, agent, merchant, attacker] = await Promise.all([
    provider.getSigner(0),
    provider.getSigner(1),
    provider.getSigner(2),
    provider.getSigner(3),
  ]);

  const token = await new ethers.ContractFactory(contracts.MockTUSD8.abi, contracts.MockTUSD8.bytecode, owner).deploy();
  await token.waitForDeployment();
  const registry = await new ethers.ContractFactory(
    contracts.AevumPayeeRegistry.abi,
    contracts.AevumPayeeRegistry.bytecode,
    owner,
  ).deploy();
  await registry.waitForDeployment();
  const vault = await new ethers.ContractFactory(
    contracts.AevumScopedPaymentVault.abi,
    contracts.AevumScopedPaymentVault.bytecode,
    owner,
  ).deploy(await token.getAddress(), await registry.getAddress());
  await vault.waitForDeployment();

  // Fund vault with 500 tUSD8
  await (await token.mint(await owner.getAddress(), parseTusd8("500"))).wait();
  await (await token.approve(await vault.getAddress(), parseTusd8("500"))).wait();
  await (await vault.deposit(parseTusd8("500"))).wait();

  // Register verified merchant in ERC-8004 Confirmation of Payee Registry
  const merchantName = "Acme Logistics LLC";
  const merchantHash = computeNormalizedNameHash(merchantName);
  await (
    await registry.registerPayee(
      await merchant.getAddress(),
      merchantName,
      "acme-logistics.example",
      "ipfs://bafybeiaevumcopmerchantcard",
      merchantHash,
    )
  ).wait();

  // Grant scoped agent session: 100 tUSD8 per tx, 250 tUSD8 total budget, 1h TTL
  const latestBlock = await provider.getBlock("latest");
  const policy = buildSessionPolicy({
    label: "ap-agent-nov-2026",
    agent: await agent.getAddress(),
    perTxHuman: "100",
    totalBudgetHuman: "250",
    ttlSeconds: 3600,
    nowEpochSec: Number(latestBlock.timestamp),
  });
  await (
    await vault.createSession(
      policy.sessionId,
      policy.agent,
      policy.perTxCap,
      policy.totalBudgetCap,
      policy.expiresAt,
      policy.label,
    )
  ).wait();

  const goodCheck = await runPreflightCheck(registry, await merchant.getAddress(), "  acme   logistics llc ", bus);
  const badCheck = await runPreflightCheck(registry, await attacker.getAddress(), merchantName, bus);

  // Agent settles verified invoice INV-2026-001 for 75.50 tUSD8
  const invoiceId = deriveInvoiceId("ACME", "INV-2026-001");
  const settleTx = await vault
    .connect(agent)
    .settleInvoice(
      policy.sessionId,
      invoiceId,
      await merchant.getAddress(),
      goodCheck.expectedHash,
      parseTusd8("75.50"),
      "Freight shipment #44005",
    );
  const receipt = await settleTx.wait();

  const summary = {
    mode: "local_evm_demo",
    chainId: AEVUM_NETWORK.chainId,
    contracts: {
      tUSD8Mock: await token.getAddress(),
      AevumPayeeRegistry: await registry.getAddress(),
      AevumScopedPaymentVault: await vault.getAddress(),
    },
    preflightVerifiedMerchant: goodCheck,
    preflightSpoofedAttacker: badCheck,
    settlement: {
      invoiceId,
      txHash: receipt.hash,
      amountTusd8: "75.50",
      merchantBalanceTusd8: formatTusd8(await token.balanceOf(await merchant.getAddress())),
      vaultRemainingTusd8: formatTusd8(await vault.vaultBalance()),
      sessionRemainingTusd8: formatTusd8(await vault.remainingSessionBudget(policy.sessionId)),
    },
    kernelEventsEmitted: bus.history().length,
  };
  await gProvider.disconnect();
  console.log(JSON.stringify(summary, null, 2));
}

const cmd = process.argv[2] || "probe";
if (cmd === "probe") {
  const result = await probeAevumTestnet();
  console.log(JSON.stringify(result, null, 2));
} else if (cmd === "demo") {
  await runDemo();
} else {
  console.error("Usage: node scripts/aevum_cli.mjs <probe|demo>");
  process.exit(2);
}
