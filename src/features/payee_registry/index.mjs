import { ethers } from "ethers";
import { MATCH_STATUS_LABELS } from "../../kernel/config.mjs";

/**
 * Canonicalizes a legal/merchant name before hashing so minor case or whitespace
 * differences do not break Confirmation of Payee, while homoglyph/name swaps still fail.
 */
export function normalizeLegalName(rawName) {
  const cleaned = String(rawName || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
  if (!cleaned) {
    throw new Error("Legal name must be non-empty");
  }
  return cleaned;
}

export function computeNormalizedNameHash(rawName) {
  const canonical = normalizeLegalName(rawName);
  return ethers.keccak256(ethers.toUtf8Bytes(canonical));
}

export function formatPreflightResult(rawTuple) {
  const [ok, statusCode, agentId, legalName, domain] = rawTuple;
  const code = Number(statusCode);
  return Object.freeze({
    ok: Boolean(ok),
    statusCode: code,
    status: MATCH_STATUS_LABELS[code] || "UNKNOWN",
    agentId: Number(agentId),
    legalName: String(legalName || ""),
    domain: String(domain || ""),
  });
}

export async function runPreflightCheck(registryContract, payeeAddress, expectedLegalName, bus = null) {
  const expectedHash = computeNormalizedNameHash(expectedLegalName);
  const tuple = await registryContract.preflightCheck(payeeAddress, expectedHash);
  const result = formatPreflightResult(tuple);
  if (bus) {
    bus.emit("cop.preflight_checked", {
      payee: payeeAddress,
      expectedLegalName: normalizeLegalName(expectedLegalName),
      status: result.status,
      ok: result.ok,
      agentId: result.agentId,
    });
  }
  return { ...result, expectedHash };
}
