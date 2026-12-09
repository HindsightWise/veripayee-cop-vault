import fs from "node:fs";
import path from "node:path";
import solc from "solc";

const DEFAULT_SOURCES = [
  "contracts/AevumPayeeRegistry.sol",
  "contracts/AevumScopedPaymentVault.sol",
  "contracts/mocks/MockTUSD8.sol",
];

export function buildStandardJsonInput(projectRoot, sourcePaths = DEFAULT_SOURCES) {
  const sources = {};
  for (const relPath of sourcePaths) {
    const abs = path.join(projectRoot, relPath);
    sources[relPath] = { content: fs.readFileSync(abs, "utf8") };
  }

  return {
    language: "Solidity",
    sources,
    settings: {
      optimizer: { enabled: true, runs: 200 },
      evmVersion: "paris",
      outputSelection: {
        "*": {
          "*": ["abi", "evm.bytecode.object"],
        },
      },
    },
  };
}

/**
 * Deterministically compiles the Solidity 0.8.24 contracts using solc-js.
 * Returns { contracts: { [name]: { abi, bytecode } }, errors, warnings }.
 */
export function compileContracts(projectRoot, sourcePaths = DEFAULT_SOURCES) {
  const input = buildStandardJsonInput(projectRoot, sourcePaths);
  const rawOutput = JSON.parse(solc.compile(JSON.stringify(input)));
  const errors = [];
  const warnings = [];
  for (const diag of rawOutput.errors || []) {
    if (diag.severity === "error") {
      errors.push(diag.formattedMessage);
    } else {
      warnings.push(diag.formattedMessage);
    }
  }
  if (errors.length > 0) {
    throw new Error(`Solidity compilation failed:\n${errors.join("\n")}`);
  }

  const compiled = {};
  for (const [, fileContracts] of Object.entries(rawOutput.contracts || {})) {
    for (const [contractName, artifact] of Object.entries(fileContracts)) {
      compiled[contractName] = {
        abi: artifact.abi,
        bytecode: `0x${artifact.evm.bytecode.object}`,
      };
    }
  }
  return { contracts: compiled, errors, warnings };
}
