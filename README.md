# VeriPayee CoP Vault — ERC-8004 Confirmation of Payee & EIP-3009 Scoped Agent tUSD8 Vault

**DoraHacks #2442 — QDay Aevum Builder Challenge #1 (Track #4748: Confirmation of Payee)**

VeriPayee CoP Vault eliminates misdirected stablecoin transfers, address poisoning, and prompt-injected AI agent payouts on **QDay Aevum Testnet (Chain ID `44005`)** by enforcing **ERC-8004 Confirmation of Payee** directly inside a non-custodial `tUSD8` payment vault supporting both **Scoped Agent Sessions** and **EIP-3009 Gasless Authorizations**.

## Live Deployment & Verification (Chain 44005)
- **Live Interactive Console:** https://hindsightwise.github.io/headsup-pulse-even-g2/veripayee-cop-vault/?guest=1
- **Walkthrough Video Page:** https://hindsightwise.github.io/headsup-pulse-even-g2/veripayee-cop-vault/demo.html
- **AevumPayeeRegistry (`verified: true`):** [`0x0d82d46d0041Df3bBd7C6A29232935aC03d42A20`](https://explorer-test.qday.info/address/0x0d82d46d0041Df3bBd7C6A29232935aC03d42A20)
- **AevumScopedPaymentVault (`verified: true`):** [`0x657bFb6a9561FB66b737D8625cDB2A10BCa1c766`](https://explorer-test.qday.info/address/0x657bFb6a9561FB66b737D8625cDB2A10BCa1c766)
- **Official `tUSD8` (ERC-20 + EIP-3009, `6` decimals):** [`0x456569838f1d43009A91ebA4263147Afd7233483`](https://explorer-test.qday.info/address/0x456569838f1d43009A91ebA4263147Afd7233483)
- **Scoped Session CoP Settlement (`0.20 tUSD8`):** [`0xbbaa5ffe1a9d72b4a6fe9ea676b171646cd7be782775d351064353d80e60c31c`](https://explorer-test.qday.info/tx/0xbbaa5ffe1a9d72b4a6fe9ea676b171646cd7be782775d351064353d80e60c31c)
- **EIP-3009 Gasless CoP Settlement (`0.15 tUSD8`):** [`0x705cc6c7c0d98d183c88d5ad11a04f5271b2984f649bfea25b8c15b3c548f694`](https://explorer-test.qday.info/tx/0x705cc6c7c0d98d183c88d5ad11a04f5271b2984f649bfea25b8c15b3c548f694)

## Problem & Solution
Traditional EVM transfers send funds to raw hex addresses without recipient-name verification. When autonomous finance agents parse invoices and settle `tUSD8` bills, one spoofed address or prompt injection drains a treasury.

VeriPayee CoP Vault enforces safety at the smart-contract execution layer:
1. **`AevumPayeeRegistry.sol` (ERC-8004 CoP Directory):** Maps verified payee addresses to canonical normalized legal names, domains, and metadata URIs. `preflightCheck(payee, expectedNormalizedNameHash)` returns deterministic states (`MATCH`, `UNREGISTERED`, `NAME_MISMATCH`, `REVOKED`).
2. **`AevumScopedPaymentVault.sol` (Scoped + EIP-3009 `tUSD8` Vault):** Secures `tUSD8` (`0x456569838f1d43009A91ebA4263147Afd7233483`, `6` decimals) under owner sovereignty. It supports least-privilege agent sessions (`createSession`, `settleInvoice`, `perTxCap`, `totalBudgetCap`, `expiresAt`, `revokeSession`) and gasless EIP-3009 rails (`depositWithAuthorization`, `settleWithAuthorization`). Both paths verify CoP before moving `tUSD8`, enforce `invoiceId` replay protection, and use Checks-Effects-Interactions non-reentrancy.

## Architecture

```mermaid
flowchart LR
  Payer["Owner / EIP-3009 Payer"] -->|"deposit / depositWithAuthorization / settleWithAuthorization"| Vault["AevumScopedPaymentVault"]
  Verifier["Registry Verifier"] -->|"registerPayee / revokePayee"| Reg["AevumPayeeRegistry (ERC-8004 CoP)"]
  Agent["AI Finance Agent / UI"] -->|"1. preflightCheck(payee, nameHash)"| Reg
  Agent -->|"2. settleInvoice or settleWithAuthorization"| Vault
  Vault -->|"3. On-chain CoP Guard"| Reg
  Vault -->|"4. Safe tUSD8 Transfer (6 decimals)"| Payee["Verified Payee"]
```

## QDay Aevum Testnet Configuration
- **Network:** QDay Aevum Testnet (`chainId = 44005` / `0xabe5`)
- **RPC URL:** `https://rpc-test.qday.info`
- **Block Explorer:** `https://explorer-test.qday.info`
- **Gas Token:** `tQDAY`
- **Official `tUSD8` Contract (`6` decimals):** `0x456569838f1d43009A91ebA4263147Afd7233483`

## Quickstart & Verification

```bash
npm install --no-audit --no-fund
npm run compile   # Compiles Solidity 0.8.24 contracts via solc-js into artifacts/
npm test          # Runs EVM CoP, Scoped Vault, and EIP-3009 tests + vertical-slice checks
npm run probe     # Read-only RPC check against live QDay Aevum Testnet (44005)
npm run demo      # Full local EVM Confirmation-of-Payee + Scoped Vault demo
```

Foundry users can also run `forge test` directly against `test/AevumCoPVault.t.sol` (`foundry.toml` included).

## Deploying on Aevum Testnet (44005)
```bash
# 1. Claim 5 tQDAY + 1 tUSD8 from https://faucet.qday.info/en
# 2. Export deployer private key in your shell (never commit keys):
export AEVUM_DEPLOYER_PRIVATE_KEY="0x..."
npm run deploy:aevum
```

## Vertical-Slice Layout
- `contracts/`: `AevumPayeeRegistry.sol`, `AevumScopedPaymentVault.sol`, `mocks/MockTUSD8.sol`
- `src/kernel/`: immutable Aevum network config, frozen event bus, Solidity `0.8.24` compiler wrapper
- `src/features/payee_registry/`: name normalization, hash derivation, pre-flight CoP helpers
- `src/features/payment_vault/`: invoice IDs, session policy builder, `tUSD8` `6`-decimal formatting
- `src/features/rpc_client/`: read-only JSON-RPC client for Aevum Testnet `44005`
- `web/index.html`: live Chain `44005` web console with EIP-6963 MetaMask support, EIP-3085 network add, and on-chain CoP preflight checks
- `docs/`: GitHub Pages static bundle (`index.html`, `demo.html`, `demo_walkthrough.mp4`, `erc8004/*.json`)

## Third-Party Dependencies & Licenses
- `ethers` (`^6.13.5`) — MIT License
- `solc` (`0.8.24`) — MIT License
- `ganache` (`^7.9.2`, devDependency for local EVM testing) — MIT License

## License
MIT License — see [LICENSE](./LICENSE).
