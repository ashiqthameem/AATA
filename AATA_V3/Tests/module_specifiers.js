// Resolve AATA_Core.js / AATA_Widgets.js to the SAME specifiers AATA_App.js uses.
//
// The app's imports carry a `?v=` cache-busting query so the browser cannot serve a stale
// module. Node, however, treats each distinct query string as a separate module instance
// with its own module-level state. A test that imported `AATA_Core.js?v=3.11.0` while
// AATA_App.js imported `?v=3.13.0` therefore got a *different copy* of the module: mocks
// applied to one were invisible to the other. That is exactly what silently broke
// test_pdf_mastery.js, whose fetch mock patched an AATA_AI the real code never touched.
//
// Hardcoding the current version in each test just moves the breakage to the next bump —
// it drifted to 3.11.0 vs 3.13.0 in a single session. Reading AATA_App.js's own import
// line keeps every test pinned to whatever the app actually loads, permanently.

import { readFileSync } from "node:fs";

const APP_SOURCE = readFileSync(new URL("../App/AATA_App.js", import.meta.url), "utf8");

function specifierFor(moduleName) {
  const match = APP_SOURCE.match(new RegExp(`["']\\./${moduleName}\\.js(\\?v=[^"']+)?["']`));
  if (!match) {
    throw new Error(
      `Could not find AATA_App.js's own import of ${moduleName}.js. ` +
      `If that import was renamed or removed, update Tests/module_specifiers.js to match.`
    );
  }
  return `../App/${moduleName}.js${match[1] || ""}`;
}

export const CORE_SPECIFIER = specifierFor("AATA_Core");
export const WIDGETS_SPECIFIER = specifierFor("AATA_Widgets");

// Every versioned reference across the frontend, as {file, module, version}. Modules import
// each other, not just the entry points: AATA_Widgets.js imports AATA_Core.js on its own
// line. That line once drifted to 3.11.0 while AATA_App.js reached 3.18.1, so the browser —
// which keys a module by its full URL, query string included — loaded two separate copies of
// AATA_Core. AATA_AI is `new AIEngine()`, one instance per copy, so each copy held its own
// backend session token.
export function versionReferences() {
  const files = ["AATA.html", "AATA_App.js", "AATA_Widgets.js", "AATA_Screens.js"];
  const refs = [];
  for (const file of files) {
    const source = readFileSync(new URL(`../App/${file}`, import.meta.url), "utf8");
    for (const match of source.matchAll(/(AATA_[A-Za-z]+)\.js\?v=([0-9.]+)/g)) {
      refs.push({ file, module: match[1], version: match[2] });
    }
  }
  return refs;
}

export const core = await import(CORE_SPECIFIER);
export const widgets = await import(WIDGETS_SPECIFIER);
