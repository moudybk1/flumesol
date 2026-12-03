/**
 * Extracts exact 8-byte discriminators, account lists, argument layouts,
 * and struct fields from @pm-amm/sdk so FlumeRouter can perform
 * zero-dependency Raw CPIs without Cargo version conflicts.
 *
 * Usage: node extract_predict_idl.cjs
 */
const fs = require("fs");
const path = require("path");

function findJsonFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findJsonFiles(full));
    } else if (entry.name.endsWith(".json")) {
      results.push(full);
    }
  }
  return results;
}

const sdkPkgPath = require.resolve("@pm-amm/sdk/package.json");
const sdkDir = path.dirname(sdkPkgPath);
const jsonCandidates = findJsonFiles(sdkDir).filter((p) => {
  try {
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    return Array.isArray(raw.instructions) && (raw.accounts || raw.types);
  } catch {
    return false;
  }
});

if (jsonCandidates.length === 0) {
  console.error("No Anchor IDL JSON found inside @pm-amm/sdk. Check dist/ or src/idl/.");
  process.exit(1);
}

const idlPath = jsonCandidates[0];
const idl = JSON.parse(fs.readFileSync(idlPath, "utf8"));
console.log("Loaded IDL:", idlPath);
console.log("Program address in IDL:", idl.address || idl.metadata?.address);

const targetInstructions = [
  "initialize_market",
  "initializeMarket",
  "swap",
  "resolve_market",
  "resolveMarket",
  "deposit_liquidity",
  "depositLiquidity",
];

console.log("\n==================== INSTRUCTIONS ====================");
for (const ix of idl.instructions) {
  if (targetInstructions.includes(ix.name)) {
    console.log(`\n[IX] ${ix.name}`);
    console.log("  Discriminator:", JSON.stringify(ix.discriminator));
    console.log("  Accounts (EXACT ORDER FOR RAW CPI):");
    ix.accounts.forEach((acc, i) => {
      const w = acc.writable ?? acc.isMut ?? false;
      const s = acc.signer ?? acc.isSigner ?? false;
      const opt = acc.optional ? " [OPTIONAL]" : "";
      console.log(`    ${String(i).padStart(2, "0")}. ${acc.name} (writable:${w}, signer:${s})${opt}`);
    });
    console.log("  Args:", JSON.stringify(ix.args));
  }
}

console.log("\n==================== ACCOUNT STRUCTS ====================");
const allTypes = [...(idl.types || []), ...(idl.accounts || [])];
for (const name of ["Market", "LpPosition"]) {
  const entry = allTypes.find((t) => t.name === name && t.type?.fields);
  if (entry) {
    console.log(`\n[STRUCT] ${name}`);
    entry.type.fields.forEach((f, i) => {
      console.log(`    ${String(i).padStart(2, "0")}. ${f.name}: ${JSON.stringify(f.type)}`);
    });
  }
}
