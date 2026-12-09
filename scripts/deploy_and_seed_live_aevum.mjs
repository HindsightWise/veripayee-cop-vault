import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";
import { AEVUM_NETWORK } from "../src/kernel/config.mjs";
import { buildStandardJsonInput, compileContracts } from "../src/kernel/compiler.mjs";
import { computeNormalizedNameHash } from "../src/features/payee_registry/index.mjs";
import { buildSessionPolicy, deriveInvoiceId } from "../src/features/payment_vault/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

const PROD_SOURCES = [
  "contracts/AevumPayeeRegistry.sol",
  "contracts/AevumScopedPaymentVault.sol",
];

const ERC20_EIP3009_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function transfer(address to, uint256 amount) returns (bool)",
];

function createAevumProvider(rpcUrl) {
  const req = new ethers.FetchRequest(rpcUrl);
  req.setHeader("User-Agent", "Mozilla/5.0");
  req.timeout = 20000;
  return new ethers.JsonRpcProvider(req, AEVUM_NETWORK.chainId, { staticNetwork: true });
}

async function verifyOnBlockscout({
  explorerUrl,
  address,
  contractName,
  sourcePath,
  constructorArgsHex = "",
  standardJsonObj,
  projectRootDir,
}) {
  const endpoint = `${explorerUrl}/api/v2/smart-contracts/${address}/verification/via/standard-input`;
  const form = new FormData();
  form.set("compiler_version", "v0.8.24+commit.e11b9ed9");
  form.set("license_type", "mit");
  form.set("contract_name", `${sourcePath}:${contractName}`);
  form.set("autodetect_constructor_args", "false");
  form.set("constructor_args", constructorArgsHex.replace(/^0x/i, ""));
  form.set(
    "files[0]",
    new Blob([JSON.stringify(standardJsonObj)], { type: "application/json" }),
    "standard-input.json",
  );

  let submitStatus = 0;
  let submitBody = "";
  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "User-Agent": "Mozilla/5.0" },
      body: form,
      signal: AbortSignal.timeout(30000),
    });
    submitStatus = resp.status;
    submitBody = await resp.text();
  } catch (err) {
    submitBody = String(err.message || err);
  }

  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 2500));
    try {
      const checkResp = await fetch(`${explorerUrl}/api/v2/smart-contracts/${address}`, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(10000),
      });
      if (checkResp.ok) {
        const info = await checkResp.json();
        if (info.is_verified) {
          return {
            verified: true,
            method: "standard-input",
            submitStatus,
            name: info.name || contractName,
          };
        }
      }
    } catch {
      // Retry poll
    }
  }

  // Fallback: single-file flattened-code endpoint when contract has zero imports or flattened dependency
  let flatSource = fs.readFileSync(path.join(projectRootDir, sourcePath), "utf8");
  if (flatSource.includes('import "./AevumPayeeRegistry.sol";')) {
    const regSrc = fs
      .readFileSync(path.join(projectRootDir, "contracts/AevumPayeeRegistry.sol"), "utf8")
      .replace(/^\/\/ SPDX-License-Identifier:.*\n/m, "")
      .replace(/^pragma solidity.*;\n/m, "");
    flatSource = flatSource.replace('import "./AevumPayeeRegistry.sol";', regSrc);
  }
  const flatUrl = `${explorerUrl}/api/v2/smart-contracts/${address}/verification/via/flattened-code`;
  let flatStatus = 0;
  let flatBody = "";
  try {
    const flatResp = await fetch(flatUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Mozilla/5.0",
      },
      body: JSON.stringify({
        compiler_version: "v0.8.24+commit.e11b9ed9",
        license_type: "mit",
        contract_name: contractName,
        is_optimization_enabled: true,
        optimization_runs: 200,
        evm_version: "paris",
        source_code: flatSource,
        autodetect_constructor_args: false,
        constructor_args: constructorArgsHex.replace(/^0x/i, ""),
      }),
      signal: AbortSignal.timeout(30000),
    });
    flatStatus = flatResp.status;
    flatBody = await flatResp.text();
  } catch (err) {
    flatBody = String(err.message || err);
  }

  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    try {
      const checkResp = await fetch(`${explorerUrl}/api/v2/smart-contracts/${address}`, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(10000),
      });
      if (checkResp.ok) {
        const info = await checkResp.json();
        if (info.is_verified) {
          return {
            verified: true,
            method: "flattened-code",
            submitStatus: flatStatus,
            name: info.name || contractName,
          };
        }
      }
    } catch {
      // Retry poll
    }
  }

  return {
    verified: false,
    method: "standard-input+flattened-code",
    submitStatus,
    submitBody: submitBody.slice(0, 400),
    flatStatus,
    flatBody: flatBody.slice(0, 400),
  };
}

function patchProjectFiles(deployment) {
  const regAddr = deployment.contracts.AevumPayeeRegistry;
  const vaultAddr = deployment.contracts.AevumScopedPaymentVault;
  const revokedAddr = deployment.merchants.revokedVendor;

  // 1. Update web/index.html live constants & preset values
  const webPath = path.join(projectRoot, "web/index.html");
  let webHtml = fs.readFileSync(webPath, "utf8");
  webHtml = webHtml
    .replace(/const DEPLOYED_REGISTRY = "[^"]*";/, `const DEPLOYED_REGISTRY = "${regAddr}";`)
    .replace(/const DEPLOYED_VAULT = "[^"]*";/, `const DEPLOYED_VAULT = "${vaultAddr}";`)
    .replace(/revoked: "0x[a-fA-F0-9]{40}"/, `revoked: "${revokedAddr}"`)
    .replace(/>Pending deploy</g, ">Live on Chain 44005<");
  fs.writeFileSync(webPath, webHtml, "utf8");

  // 2. Append verified addresses block to README.md, SUBMISSION_RUNBOOK.md, submission/BUILD_DRAFT.md
  const liveSection = [
    "",
    "## Live Aevum Testnet Deployment (Chain 44005)",
    `- **AevumPayeeRegistry:** [\`${regAddr}\`](${deployment.explorerLinks.AevumPayeeRegistry}) (Verified: \`${deployment.verification.AevumPayeeRegistry.verified}\`)`,
    `- **AevumScopedPaymentVault:** [\`${vaultAddr}\`](${deployment.explorerLinks.AevumScopedPaymentVault}) (Verified: \`${deployment.verification.AevumScopedPaymentVault.verified}\`)`,
    `- **tUSD8 ERC-20 + EIP-3009:** [\`${deployment.tusd8Address}\`](${deployment.explorerUrl}/address/${deployment.tusd8Address})`,
    `- **Scoped Session CoP Settlement Tx (\`0.20 tUSD8\`):** [\`${deployment.transactions.settleSessionTx}\`](${deployment.explorerUrl}/tx/${deployment.transactions.settleSessionTx})`,
    `- **EIP-3009 Gasless CoP Settlement Tx (\`0.15 tUSD8\`):** [\`${deployment.transactions.settleAuthorizationTx}\`](${deployment.explorerUrl}/tx/${deployment.transactions.settleAuthorizationTx})`,
    "",
  ].join("\n");

  for (const rel of ["README.md", "SUBMISSION_RUNBOOK.md", "submission/BUILD_DRAFT.md"]) {
    const abs = path.join(projectRoot, rel);
    if (!fs.existsSync(abs)) continue;
    let md = fs.readFileSync(abs, "utf8");
    const marker = "## Live Aevum Testnet Deployment (Chain 44005)";
    const idx = md.indexOf(marker);
    if (idx !== -1) {
      md = md.slice(0, idx).trimEnd() + "\n" + liveSection;
    } else {
      md = md.trimEnd() + "\n" + liveSection;
    }
    fs.writeFileSync(abs, md, "utf8");
  }
}

async function main() {
  const privateKey = process.env.AEVUM_DEPLOYER_PRIVATE_KEY;
  if (!privateKey || !/^0x[a-fA-F0-9]{64}$/.test(privateKey.trim())) {
    console.error("ERROR: Inject AEVUM_DEPLOYER_PRIVATE_KEY via secret-exec (never commit or echo keys).");
    process.exit(1);
  }

  const rpcUrl = process.env.AEVUM_RPC_URL || AEVUM_NETWORK.rpcUrl;
  const provider = createAevumProvider(rpcUrl);
  const deployer = new ethers.Wallet(privateKey.trim(), provider);

  const network = await provider.getNetwork();
  if (Number(network.chainId) !== AEVUM_NETWORK.chainId) {
    throw new Error(`Expected chainId ${AEVUM_NETWORK.chainId}, got ${network.chainId}`);
  }

  const tusd8 = new ethers.Contract(AEVUM_NETWORK.tusd8Address, ERC20_EIP3009_ABI, deployer);
  const [tqdayBal, tusd8Bal, domainSep] = await Promise.all([
    provider.getBalance(deployer.address),
    tusd8.balanceOf(deployer.address),
    tusd8.DOMAIN_SEPARATOR(),
  ]);

  if (tqdayBal < ethers.parseEther("0.2")) {
    throw new Error(`Deployer ${deployer.address} needs >= 0.2 tQDAY (has ${ethers.formatEther(tqdayBal)})`);
  }
  if (tusd8Bal < 400000n) {
    throw new Error(`Deployer ${deployer.address} needs >= 0.40 tUSD8 (has ${Number(tusd8Bal) / 1e6})`);
  }

  const eip3009Domain = {
    name: "tUSD8",
    version: "2",
    chainId: AEVUM_NETWORK.chainId,
    verifyingContract: AEVUM_NETWORK.tusd8Address,
  };
  const computedDomainSep = ethers.TypedDataEncoder.hashDomain(eip3009Domain);
  if (computedDomainSep.toLowerCase() !== String(domainSep).toLowerCase()) {
    throw new Error(`DOMAIN_SEPARATOR mismatch: local=${computedDomainSep} live=${domainSep}`);
  }

  console.log(`Compiling production contracts with solc 0.8.24 (paris, optimizer=200)...`);
  const standardJson = buildStandardJsonInput(projectRoot, PROD_SOURCES);
  const { contracts } = compileContracts(projectRoot, PROD_SOURCES);

  console.log(`Deploying from ${deployer.address} (tQDAY=${ethers.formatEther(tqdayBal)}, tUSD8=${Number(tusd8Bal) / 1e6})...`);
  const registryFactory = new ethers.ContractFactory(
    contracts.AevumPayeeRegistry.abi,
    contracts.AevumPayeeRegistry.bytecode,
    deployer,
  );
  const registry = await registryFactory.deploy();
  const regDeployTx = registry.deploymentTransaction().hash;
  await registry.waitForDeployment();
  const registryAddr = await registry.getAddress();
  console.log("AevumPayeeRegistry deployed:", registryAddr, "tx:", regDeployTx);

  const vaultFactory = new ethers.ContractFactory(
    contracts.AevumScopedPaymentVault.abi,
    contracts.AevumScopedPaymentVault.bytecode,
    deployer,
  );
  const vault = await vaultFactory.deploy(AEVUM_NETWORK.tusd8Address, registryAddr);
  const vaultDeployTx = vault.deploymentTransaction().hash;
  await vault.waitForDeployment();
  const vaultAddr = await vault.getAddress();
  const vaultConstructorHex = ethers.AbiCoder.defaultAbiCoder().encode(
    ["address", "address"],
    [AEVUM_NETWORK.tusd8Address, registryAddr],
  );
  console.log("AevumScopedPaymentVault deployed:", vaultAddr, "tx:", vaultDeployTx);

  // Derive deterministic testnet-only secondary agent and revoked vendor addresses in memory
  const agentWallet = new ethers.Wallet(ethers.keccak256(ethers.toUtf8Bytes(`${privateKey.trim()}:agent`)), provider);
  const revokedWallet = new ethers.Wallet(ethers.keccak256(ethers.toUtf8Bytes(`${privateKey.trim()}:revoked`)));
  const verifiedMerchant = AEVUM_NETWORK.payoutRailAddress; // 0xAE09...A84B

  console.log("Funding scoped agent gas:", agentWallet.address);
  const fundAgentTx = await (await deployer.sendTransaction({ to: agentWallet.address, value: ethers.parseEther("0.05") })).wait();

  const setVerTx = await (await registry.setVerifier(verifiedMerchant, true)).wait();
  const acmeHash = computeNormalizedNameHash("Acme Logistics LLC");
  const regAcmeTx = await (
    await registry.registerPayee(
      verifiedMerchant,
      "Acme Logistics LLC",
      "acme-logistics.example",
      "https://hindsightwise.github.io/veripayee-cop-vault/erc8004/acme-logistics.json",
      acmeHash,
    )
  ).wait();

  const legacyHash = computeNormalizedNameHash("Legacy Vendor Inc");
  const regRevTx = await (
    await registry.registerPayee(
      revokedWallet.address,
      "Legacy Vendor Inc",
      "legacy-vendor.example",
      "https://hindsightwise.github.io/veripayee-cop-vault/erc8004/legacy-vendor.json",
      legacyHash,
    )
  ).wait();
  const revokeTx = await (await registry.revokePayee(revokedWallet.address, "Compromised vendor key")).wait();

  // Fund vault via Standard ERC-20 deposit (0.20 tUSD8)
  const approveTx = await (await tusd8.approve(vaultAddr, 200000n)).wait();
  const depositTx = await (await vault.deposit(200000n)).wait();

  // Sign & fund vault via Gasless EIP-3009 depositWithAuthorization (0.20 tUSD8)
  const latestBlk = await provider.getBlock("latest");
  const nowTs = Number(latestBlk.timestamp);
  const authTypes = {
    ReceiveWithAuthorization: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "validAfter", type: "uint256" },
      { name: "validBefore", type: "uint256" },
      { name: "nonce", type: "bytes32" },
    ],
  };
  const signEip3009 = async (value, tag) => {
    const nonce = ethers.keccak256(ethers.toUtf8Bytes(`veripayee-${nowTs}-${tag}`));
    const validAfter = 0;
    const validBefore = nowTs + 7 * 86400;
    const sig = await deployer.signTypedData(eip3009Domain, authTypes, {
      from: deployer.address,
      to: vaultAddr,
      value,
      validAfter,
      validBefore,
      nonce,
    });
    const p = ethers.Signature.from(sig);
    return { validAfter, validBefore, nonce, v: p.v, r: p.r, s: p.s };
  };

  const depAuth = await signEip3009(200000n, "dep-auth-1");
  const depAuthTx = await (await vault.connect(agentWallet).depositWithAuthorization(deployer.address, 200000n, depAuth)).wait();

  // Create scoped agent session (0.25 per tx, 0.40 total, 7 days TTL)
  const policy = buildSessionPolicy({
    label: "veripayee-agent-44005",
    agent: agentWallet.address,
    perTxHuman: "0.25",
    totalBudgetHuman: "0.40",
    ttlSeconds: 7 * 86400,
    nowEpochSec: nowTs,
  });
  const createSessTx = await (
    await vault.createSession(
      policy.sessionId,
      policy.agent,
      policy.perTxCap,
      policy.totalBudgetCap,
      policy.expiresAt,
      policy.label,
    )
  ).wait();

  // Settle INV-2026-001 (0.20 tUSD8) via scoped session -> pays 0xAE09...A84B
  const inv1 = deriveInvoiceId("ACME", `INV-${nowTs}-001`);
  const settleSessionReceipt = await (
    await vault
      .connect(agentWallet)
      .settleInvoice(
        policy.sessionId,
        inv1,
        verifiedMerchant,
        acmeHash,
        200000n,
        "INV-2026-001 Scoped Session CoP Settlement",
      )
  ).wait();

  // Settle INV-2026-002 (0.15 tUSD8) via EIP-3009 settleWithAuthorization -> pays 0xAE09...A84B
  const inv2 = deriveInvoiceId("ACME", `INV-${nowTs}-002`);
  const settleAuth = await signEip3009(150000n, "settle-auth-2");
  const settleAuthReceipt = await (
    await vault
      .connect(agentWallet)
      .settleWithAuthorization(
        inv2,
        deployer.address,
        verifiedMerchant,
        acmeHash,
        150000n,
        "INV-2026-002 EIP-3009 Gasless CoP Settlement",
        settleAuth,
      )
  ).wait();

  // Verify all 4 live CoP preflight states on-chain
  const spoofHash = computeNormalizedNameHash("Evil Spoof Corp");
  const unregisteredAddr = "0xBEEF00000000000000000000000000000000BEEF";
  const [chkMatch, chkMismatch, chkUnreg, chkRevoked] = await Promise.all([
    registry.preflightCheck(verifiedMerchant, acmeHash),
    registry.preflightCheck(verifiedMerchant, spoofHash),
    registry.preflightCheck(unregisteredAddr, acmeHash),
    registry.preflightCheck(revokedWallet.address, legacyHash),
  ]);

  console.log("Submitting Blockscout source verification for AevumPayeeRegistry and AevumScopedPaymentVault...");
  const [regVerify, vaultVerify] = await Promise.all([
    verifyOnBlockscout({
      explorerUrl: AEVUM_NETWORK.explorerUrl,
      address: registryAddr,
      contractName: "AevumPayeeRegistry",
      sourcePath: "contracts/AevumPayeeRegistry.sol",
      constructorArgsHex: "",
      standardJsonObj: standardJson,
      projectRootDir: projectRoot,
    }),
    verifyOnBlockscout({
      explorerUrl: AEVUM_NETWORK.explorerUrl,
      address: vaultAddr,
      contractName: "AevumScopedPaymentVault",
      sourcePath: "contracts/AevumScopedPaymentVault.sol",
      constructorArgsHex: vaultConstructorHex,
      standardJsonObj: standardJson,
      projectRootDir: projectRoot,
    }),
  ]);

  const deployment = {
    project: "VeriPayee CoP Vault",
    network: AEVUM_NETWORK.name,
    chainId: AEVUM_NETWORK.chainId,
    rpcUrl,
    explorerUrl: AEVUM_NETWORK.explorerUrl,
    deployer: deployer.address,
    agentExecutor: agentWallet.address,
    tusd8Address: AEVUM_NETWORK.tusd8Address,
    contracts: {
      AevumPayeeRegistry: registryAddr,
      AevumScopedPaymentVault: vaultAddr,
    },
    merchants: {
      verifiedMerchant,
      revokedVendor: revokedWallet.address,
    },
    explorerLinks: {
      AevumPayeeRegistry: `${AEVUM_NETWORK.explorerUrl}/address/${registryAddr}`,
      AevumScopedPaymentVault: `${AEVUM_NETWORK.explorerUrl}/address/${vaultAddr}`,
    },
    transactions: {
      deployRegistryTx: regDeployTx,
      deployVaultTx: vaultDeployTx,
      fundAgentTx: fundAgentTx.hash,
      setVerifierTx: setVerTx.hash,
      registerAcmeTx: regAcmeTx.hash,
      registerRevokedTx: regRevTx.hash,
      revokeVendorTx: revokeTx.hash,
      approveTx: approveTx.hash,
      depositTx: depositTx.hash,
      depositWithAuthorizationTx: depAuthTx.hash,
      createSessionTx: createSessTx.hash,
      settleSessionTx: settleSessionReceipt.hash,
      settleAuthorizationTx: settleAuthReceipt.hash,
    },
    livePreflightMatrix: {
      matchStatus: Number(chkMatch.status),
      mismatchStatus: Number(chkMismatch.status),
      unregisteredStatus: Number(chkUnreg.status),
      revokedStatus: Number(chkRevoked.status),
    },
    vaultTotalsAfterSeed: {
      totalSettledVolumeUnits: (await vault.totalSettledVolume()).toString(),
      totalSettlementCount: (await vault.totalSettlementCount()).toString(),
      vaultRemainingUnits: (await vault.vaultBalance()).toString(),
      payoutRailTusd8Units: (await tusd8.balanceOf(verifiedMerchant)).toString(),
    },
    verification: {
      AevumPayeeRegistry: regVerify,
      AevumScopedPaymentVault: vaultVerify,
    },
    deployedAtUtc: new Date().toISOString(),
  };

  const outPath = path.join(projectRoot, "deployment_aevum_44005.json");
  fs.writeFileSync(outPath, JSON.stringify(deployment, null, 2), "utf8");
  patchProjectFiles(deployment);
  console.log("DEPLOYMENT_COMPLETE:", outPath);
  console.log(JSON.stringify(deployment, null, 2));
}

main().catch((err) => {
  console.error("DEPLOY_ERROR:", err);
  process.exit(1);
});
