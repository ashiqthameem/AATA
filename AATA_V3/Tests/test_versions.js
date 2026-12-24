import { versionReferences } from "./module_specifiers.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

// One version per module, app-wide. Two copies of AATA_Core means two AATA_AI singletons.
const byModule = new Map();
for (const ref of versionReferences()) {
  if (!byModule.has(ref.module)) byModule.set(ref.module, new Map());
  byModule.get(ref.module).set(ref.version, ref.file);
}
for (const [moduleName, versions] of byModule) {
  assert(
    versions.size === 1,
    `${moduleName}.js is imported at ${versions.size} different versions ` +
    `(${[...versions].map(([v, f]) => `${v} in ${f}`).join(", ")}). ` +
    `The browser keys modules by full URL, so this loads that many separate copies ` +
    `— and AATA_Core's AATA_AI is a singleton. Run App/bump_version.sh.`
  );
}

console.log(`AATA module version tests passed (${byModule.size} modules checked).`);
