import { ethers } from "ethers";
import { AEVUM_NETWORK } from "../../kernel/config.mjs";

export function deriveInvoiceId(merchantCode, invoiceNumber) {
  const key = `${String(merchantCode).trim().toUpperCase()}::${String(invoiceNumber).trim()}`;
  return ethers.keccak256(ethers.toUtf8Bytes(key));
}

export function deriveSessionId(sessionLabel, nonce = 1) {
  const key = `AEVUM_SESSION::${String(sessionLabel).trim()}::${Number(nonce)}`;
  return ethers.keccak256(ethers.toUtf8Bytes(key));
}

export function parseTusd8(humanAmount) {
  return ethers.parseUnits(String(humanAmount), AEVUM_NETWORK.tusd8Decimals);
}

export function formatTusd8(rawUnits) {
  return ethers.formatUnits(rawUnits, AEVUM_NETWORK.tusd8Decimals);
}

export function buildSessionPolicy({ label, agent, perTxHuman, totalBudgetHuman, ttlSeconds, nowEpochSec }) {
  const now = Number(nowEpochSec ?? Math.floor(Date.now() / 1000));
  const perTxCap = parseTusd8(perTxHuman);
  const totalBudgetCap = parseTusd8(totalBudgetHuman);
  if (perTxCap <= 0n || totalBudgetCap <= 0n || perTxCap > totalBudgetCap) {
    throw new Error("Invalid session caps: require 0 < perTxCap <= totalBudgetCap");
  }
  const expiresAt = BigInt(now + Number(ttlSeconds));
  return Object.freeze({
    sessionId: deriveSessionId(label),
    label: String(label),
    agent: ethers.getAddress(agent),
    perTxCap,
    totalBudgetCap,
    expiresAt,
  });
}
