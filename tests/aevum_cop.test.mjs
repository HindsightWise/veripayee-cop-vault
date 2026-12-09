import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import ganache from "ganache";
import { AEVUM_NETWORK } from "../src/kernel/config.mjs";
import { KernelEventBus } from "../src/kernel/events.mjs";
import { compileContracts } from "../src/kernel/compiler.mjs";
import {
  computeNormalizedNameHash,
  normalizeLegalName,
  runPreflightCheck,
} from "../src/features/payee_registry/index.mjs";
import {
  buildSessionPolicy,
  deriveInvoiceId,
  parseTusd8,
} from "../src/features/payment_vault/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

const { contracts } = compileContracts(projectRoot);

async function deployFixture() {
  const gProvider = ganache.provider({
    logging: { quiet: true },
    chain: { chainId: AEVUM_NETWORK.chainId },
    wallet: { totalAccounts: 5, defaultBalance: 10 },
  });
  const provider = new ethers.BrowserProvider(gProvider);
  const [owner, agent, merchant, attacker, treasury] = await Promise.all([
    provider.getSigner(0),
    provider.getSigner(1),
    provider.getSigner(2),
    provider.getSigner(3),
    provider.getSigner(4),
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

  await (await token.mint(await owner.getAddress(), parseTusd8("1000"))).wait();
  await (await token.approve(await vault.getAddress(), parseTusd8("1000"))).wait();
  await (await vault.deposit(parseTusd8("1000"))).wait();

  const latestBlock = await provider.getBlock("latest");
  const nowTs = Number(latestBlock.timestamp);

  return { gProvider, provider, owner, agent, merchant, attacker, treasury, token, registry, vault, nowTs };
}

const INJECT_COP_FAULT = process.env.CORRUPT_GATE_CONTROL === "1";

test("vertical-slice architecture boundary: zero cross-feature sibling imports and zero hardcoded secrets", () => {
  const featuresRoot = path.join(projectRoot, "src", "features");
  const features = fs.readdirSync(featuresRoot).filter((d) => fs.statSync(path.join(featuresRoot, d)).isDirectory());
  assert.deepEqual(features.sort(), ["payee_registry", "payment_vault", "rpc_client"]);

  const siblingImportRe = /from\s+["']\.\.\/(payee_registry|payment_vault|rpc_client)\b/;
  const secretRe = /\b0x[a-fA-F0-9]{64}\b/;

  for (const feat of features) {
    const file = path.join(featuresRoot, feat, "index.mjs");
    const content = fs.readFileSync(file, "utf8");
    assert.equal(siblingImportRe.test(content), false, `Sibling import forbidden in ${feat}/index.mjs`);
    assert.equal(secretRe.test(content), false, `Hardcoded 64-hex secret forbidden in ${feat}/index.mjs`);
  }

  if (projectRoot.includes(`${path.sep}subprojects${path.sep}`) || projectRoot.includes(`${path.sep}projects${path.sep}`)) {
    assert.equal(fs.existsSync(path.join(projectRoot, ".git")), false, "Zero nested .git allowed inside subprojects/ or projects/");
  }
});

test("ERC-8004 Confirmation of Payee preflight resolves MATCH, NAME_MISMATCH, UNREGISTERED, and REVOKED", async () => {
  const fx = await deployFixture();
  try {
    const bus = new KernelEventBus();
    const merchantAddr = await fx.merchant.getAddress();
    const attackerAddr = await fx.attacker.getAddress();
    const nameHash = computeNormalizedNameHash("Acme Logistics LLC");

    assert.equal(normalizeLegalName("  ACME   Logistics   LLC "), "acme logistics llc");

    // Unregistered before onboarding
    const pre = await runPreflightCheck(fx.registry, merchantAddr, "Acme Logistics LLC", bus);
    assert.equal(pre.ok, false);
    assert.equal(pre.status, "UNREGISTERED");

    // Register verified payee
    await (
      await fx.registry.registerPayee(
        merchantAddr,
        "Acme Logistics LLC",
        "acme-logistics.example",
        "ipfs://bafybeicopcard",
        nameHash,
      )
    ).wait();

    // Exact match (case & whitespace insensitive normalization); under CORRUPT_GATE_CONTROL=1 inject a real CoP name fault
    const probeName = INJECT_COP_FAULT ? "Corrupted Spoof Payee LLC" : "  acme logistics   LLC";
    const matched = await runPreflightCheck(fx.registry, merchantAddr, probeName, bus);
    assert.equal(matched.ok, true);
    assert.equal(matched.status, "MATCH");
    assert.equal(matched.agentId, 1);

    // Name mismatch (address poisoning / wrong beneficiary)
    const mismatched = await runPreflightCheck(fx.registry, merchantAddr, "Evil Spoof Corp", bus);
    assert.equal(mismatched.ok, false);
    assert.equal(mismatched.status, "NAME_MISMATCH");

    // Unregistered attacker address
    const unknown = await runPreflightCheck(fx.registry, attackerAddr, "Acme Logistics LLC", bus);
    assert.equal(unknown.ok, false);
    assert.equal(unknown.status, "UNREGISTERED");

    // Revocation immediately blocks preflight
    await (await fx.registry.revokePayee(merchantAddr, "Compromised merchant key")).wait();
    const revoked = await runPreflightCheck(fx.registry, merchantAddr, "Acme Logistics LLC", bus);
    assert.equal(revoked.ok, false);
    assert.equal(revoked.status, "REVOKED");
    assert.equal(bus.history().length, 5);
  } finally {
    await fx.gProvider.disconnect();
  }
});

test("AevumScopedPaymentVault enforces CoP, per-tx cap, total budget, duplicate invoice guard, revocation, and owner withdrawal", async () => {
  const fx = await deployFixture();
  try {
    const merchantAddr = await fx.merchant.getAddress();
    const attackerAddr = await fx.attacker.getAddress();
    const treasuryAddr = await fx.treasury.getAddress();
    const agentAddr = await fx.agent.getAddress();
    const merchantHash = computeNormalizedNameHash("Acme Logistics LLC");

    await (
      await fx.registry.registerPayee(
        merchantAddr,
        "Acme Logistics LLC",
        "acme-logistics.example",
        "ipfs://bafybeicopcard",
        merchantHash,
      )
    ).wait();

    const policy = buildSessionPolicy({
      label: "finance-bot-session-1",
      agent: agentAddr,
      perTxHuman: "100",
      totalBudgetHuman: "150",
      ttlSeconds: 3600,
      nowEpochSec: fx.nowTs,
    });

    await (
      await fx.vault.createSession(
        policy.sessionId,
        policy.agent,
        policy.perTxCap,
        policy.totalBudgetCap,
        policy.expiresAt,
        policy.label,
      )
    ).wait();

    const inv1 = deriveInvoiceId("ACME", "INV-001");
    const inv2 = deriveInvoiceId("ACME", "INV-002");
    const inv3 = deriveInvoiceId("ACME", "INV-003");

    // 1. Happy path: verified payee within cap settles cleanly
    await (
      await fx.vault
        .connect(fx.agent)
        .settleInvoice(policy.sessionId, inv1, merchantAddr, merchantHash, parseTusd8("80"), "Shipment 1")
    ).wait();
    assert.equal(await fx.token.balanceOf(merchantAddr), parseTusd8("80"));
    assert.equal(await fx.vault.remainingSessionBudget(policy.sessionId), parseTusd8("70"));
    assert.equal(await fx.vault.settledInvoices(inv1), true);

    // 2. Duplicate invoice replay MUST revert
    await assert.rejects(
      fx.vault
        .connect(fx.agent)
        .settleInvoice(policy.sessionId, inv1, merchantAddr, merchantHash, parseTusd8("10"), "Replay"),
    );

    // 3. Prompt-injected payout to unregistered attacker MUST revert (CoP enforcement)
    await assert.rejects(
      fx.vault
        .connect(fx.agent)
        .settleInvoice(policy.sessionId, inv2, attackerAddr, merchantHash, parseTusd8("10"), "Injected"),
    );

    // 4. Per-tx cap exceeded (101 > 100) MUST revert
    await assert.rejects(
      fx.vault
        .connect(fx.agent)
        .settleInvoice(policy.sessionId, inv2, merchantAddr, merchantHash, parseTusd8("101"), "Over per-tx"),
    );

    // 5. Total session budget exceeded (80 + 75 > 150) MUST revert
    await assert.rejects(
      fx.vault
        .connect(fx.agent)
        .settleInvoice(policy.sessionId, inv2, merchantAddr, merchantHash, parseTusd8("75"), "Over total"),
    );

    // 6. Unauthorized caller MUST revert
    await assert.rejects(
      fx.vault
        .connect(fx.attacker)
        .settleInvoice(policy.sessionId, inv2, merchantAddr, merchantHash, parseTusd8("10"), "Unauthorized"),
    );

    // 7. Pause circuit breaker blocks settlement, unpause restores
    await (await fx.vault.setPaused(true)).wait();
    await assert.rejects(
      fx.vault
        .connect(fx.agent)
        .settleInvoice(policy.sessionId, inv2, merchantAddr, merchantHash, parseTusd8("20"), "While paused"),
    );
    await (await fx.vault.setPaused(false)).wait();

    // 8. Second valid payment within remaining budget succeeds
    await (
      await fx.vault
        .connect(fx.agent)
        .settleInvoice(policy.sessionId, inv2, merchantAddr, merchantHash, parseTusd8("50"), "Shipment 2")
    ).wait();
    assert.equal(await fx.token.balanceOf(merchantAddr), parseTusd8("130"));
    assert.equal(await fx.vault.totalSettlementCount(), 2n);

    // 9. Instant session revocation blocks any further agent spend
    await (await fx.vault.revokeSession(policy.sessionId)).wait();
    assert.equal(await fx.vault.remainingSessionBudget(policy.sessionId), 0n);
    await assert.rejects(
      fx.vault
        .connect(fx.agent)
        .settleInvoice(policy.sessionId, inv3, merchantAddr, merchantHash, parseTusd8("5"), "After revoke"),
    );

    // 10. Owner sovereignty: withdraw unused tUSD8 back to treasury
    await (await fx.vault.withdrawUnused(treasuryAddr, parseTusd8("870"))).wait();
    assert.equal(await fx.token.balanceOf(treasuryAddr), parseTusd8("870"));
    assert.equal(await fx.vault.vaultBalance(), 0n);
  } finally {
    await fx.gProvider.disconnect();
  }
});

test("EIP-3009 gasless depositWithAuthorization and settleWithAuthorization enforce atomic CoP checks", async () => {
  const fx = await deployFixture();
  try {
    const merchantAddr = await fx.merchant.getAddress();
    const attackerAddr = await fx.attacker.getAddress();
    const payerSigner = ethers.Wallet.createRandom(fx.provider);
    const payerAddr = payerSigner.address;
    const vaultAddr = await fx.vault.getAddress();
    const tokenAddr = await fx.token.getAddress();
    const merchantHash = computeNormalizedNameHash("Acme Logistics LLC");

    await (await fx.treasury.sendTransaction({ to: payerAddr, value: ethers.parseEther("0.1") })).wait();
    await (await fx.token.mint(payerAddr, parseTusd8("200"))).wait();
    await (
      await fx.registry.registerPayee(
        merchantAddr,
        "Acme Logistics LLC",
        "acme-logistics.example",
        "ipfs://bafybeicopcard",
        merchantHash,
      )
    ).wait();

    const net = await fx.provider.getNetwork();
    const domain = {
      name: "tUSD8",
      version: "2",
      chainId: Number(net.chainId),
      verifyingContract: tokenAddr,
    };
    const types = {
      ReceiveWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    };

    const signAuth = async (value, nonceSeed) => {
      const nonce = ethers.keccak256(ethers.toUtf8Bytes(nonceSeed));
      const validAfter = 0;
      const validBefore = fx.nowTs + 3600;
      const sig = await payerSigner.signTypedData(domain, types, {
        from: payerAddr,
        to: vaultAddr,
        value,
        validAfter,
        validBefore,
        nonce,
      });
      const parsed = ethers.Signature.from(sig);
      return { validAfter, validBefore, nonce, v: parsed.v, r: parsed.r, s: parsed.s };
    };

    // 1. Gasless vault deposit via EIP-3009
    const depAmount = parseTusd8("40");
    const depAuth = await signAuth(depAmount, "nonce-dep-1");
    await (
      await fx.vault.connect(fx.agent).depositWithAuthorization(payerAddr, depAmount, depAuth)
    ).wait();
    assert.equal(await fx.vault.vaultBalance(), parseTusd8("1040"));

    // 2. Gasless atomic CoP settlement happy path
    const settleAmt = parseTusd8("60");
    const invAuth1 = deriveInvoiceId("ACME", "AUTH-INV-001");
    const auth1 = await signAuth(settleAmt, "nonce-settle-1");
    await (
      await fx.vault
        .connect(fx.agent)
        .settleWithAuthorization(
          invAuth1,
          payerAddr,
          merchantAddr,
          merchantHash,
          settleAmt,
          "EIP-3009 CoP invoice settlement",
          auth1,
        )
    ).wait();
    assert.equal(await fx.token.balanceOf(merchantAddr), settleAmt);
    assert.equal(await fx.token.balanceOf(payerAddr), parseTusd8("100"));
    assert.equal(await fx.vault.settledInvoices(invAuth1), true);

    // 3. Reused EIP-3009 nonce or invoice MUST revert even with new invoice ID
    const invAuthDup = deriveInvoiceId("ACME", "AUTH-INV-002");
    await assert.rejects(
      fx.vault
        .connect(fx.agent)
        .settleWithAuthorization(
          invAuthDup,
          payerAddr,
          merchantAddr,
          merchantHash,
          settleAmt,
          "Nonce replay",
          auth1,
        ),
    );

    // 4. Spoofed / unregistered payee reverts BEFORE pulling payer tokens
    const badAmt = parseTusd8("25");
    const invBad = deriveInvoiceId("ACME", "AUTH-INV-SPOOF");
    const authBad = await signAuth(badAmt, "nonce-settle-spoof");
    await assert.rejects(
      fx.vault
        .connect(fx.agent)
        .settleWithAuthorization(
          invBad,
          payerAddr,
          attackerAddr,
          merchantHash,
          badAmt,
          "Spoofed payee",
          authBad,
        ),
    );
    assert.equal(await fx.token.balanceOf(payerAddr), parseTusd8("100"));
  } finally {
    await fx.gProvider.disconnect();
  }
});
