import { core } from "./module_specifiers.js";
const { AATARouter } = core;
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const corpusPath = fileURLToPath(new URL("./behavior_corpus.json", import.meta.url));
const corpus = JSON.parse(fs.readFileSync(corpusPath, "utf8"));

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function valueAt(object, path) {
  return String(path).split(".").reduce((value, key) => value?.[key], object);
}

function stateFor(setup = {}) {
  const activeFile = setup.activeFile || null;
  return {
    webMode: Boolean(setup.webMode),
    agentMode: setup.agentMode || "automatic",
    activeTimers: Number(setup.activeTimers || 0),
    weatherProvider: setup.weatherProvider || null,
    defaultWeatherLocation: setup.defaultWeatherLocation || null,
    lastRouteContext: setup.lastRouteContext || null,
    tasks: Array.isArray(setup.tasks) ? setup.tasks : [],
    recentMessages: setup.recentAssistant
      ? [{ role: "assistant", content: setup.recentAssistant, ts: 1 }]
      : [],
    sci: activeFile ? { activeFile, activeFiles: [activeFile] } : null,
    widgetContext: setup.activeWidget ? { activeWidget: setup.activeWidget } : null
  };
}

assert(corpus.version === 1, "Behavior corpus version must be 1");
assert(Array.isArray(corpus.cases) && corpus.cases.length >= 25, "Behavior corpus must contain a meaningful router baseline");
const ids = corpus.cases.map(item => item.id);
assert(new Set(ids).size === ids.length, "Behavior corpus IDs must be unique");

const failures = [];
const targetMatrix = new Map();
let passedCases = 0;
for (const testCase of corpus.cases) {
  const state = stateFor(testCase.setup);
  const route = new AATARouter(() => state).route(testCase.input);
  const before = failures.length;
  for (const [path, expected] of Object.entries(testCase.expected || {})) {
    const actual = valueAt(route, path);
    if (!Object.is(actual, expected)) {
      failures.push(`${testCase.id}: ${path} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
  if (failures.length === before) passedCases += 1;
  const expectedTarget = testCase.expected?.routeTarget;
  if (expectedTarget) {
    const key = `${expectedTarget}->${route.routeTarget || "NONE"}`;
    targetMatrix.set(key, (targetMatrix.get(key) || 0) + 1);
  }
}

if (failures.length) {
  throw new Error(`Behavior corpus failed (${failures.length} assertions):\n${failures.join("\n")}`);
}

const structuralPaths = ["handledLocally", "type", "action.kind", "action.seconds", "action.fileId", "action.scope.chapter", "action.scope.pageStart", "action.scope.pageEnd", "routeTarget", "agentMode", "toolMode", "intent.category", "intent.subtype"];
const variants = [
  { label:"uppercase", input:value => value.toUpperCase() },
  { label:"wake", input:value => `AATA, ${value}` },
  { label:"spacing", input:value => `  ${value.replace(/\s+/g, "   ")}  ` },
  { label:"punctuation", input:value => /[?.!]$/.test(value) ? value : `${value}.` }
];
const variantFailures = [];
let variantProbeCount = 0;
for (const testCase of corpus.cases) {
  for (const variant of variants) {
    const route = new AATARouter(() => stateFor(testCase.setup)).route(variant.input(testCase.input));
    variantProbeCount += 1;
    for (const path of structuralPaths) {
      if (!Object.prototype.hasOwnProperty.call(testCase.expected || {}, path)) continue;
      const expected = testCase.expected[path];
      const actual = valueAt(route, path);
      if (!Object.is(actual, expected)) variantFailures.push(`${testCase.id}/${variant.label}: ${path} expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
  }
}
if (variantFailures.length) throw new Error(`Behavior variant benchmark failed (${variantFailures.length} assertions):\n${variantFailures.slice(0, 40).join("\n")}`);

const accuracy = passedCases / corpus.cases.length;
assert(accuracy >= 0.9, `Canonical route accuracy must remain at least 90%, got ${Math.round(accuracy * 100)}%`);
const matrix = [...targetMatrix.entries()].sort().map(([pair, count]) => `${pair}:${count}`).join(", ");
console.log(`Behavior corpus passed (${corpus.cases.length + variantProbeCount} probes; ${corpus.cases.length} canonical; ${Math.round(accuracy * 100)}% accuracy).`);
console.log(`Route target matrix: ${matrix}`);
