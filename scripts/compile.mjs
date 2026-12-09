import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileContracts } from "../src/kernel/compiler.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");

const { contracts, warnings } = compileContracts(projectRoot);
const outDir = path.join(projectRoot, "artifacts");
fs.mkdirSync(outDir, { recursive: true });

for (const [name, artifact] of Object.entries(contracts)) {
  fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(artifact, null, 2));
}

console.log(
  JSON.stringify(
    {
      status: "compiled",
      contracts: Object.keys(contracts).sort(),
      warningsCount: warnings.length,
      artifactsDir: outDir,
    },
    null,
    2,
  ),
);
