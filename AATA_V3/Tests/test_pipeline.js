import { runInNewContext } from "node:vm";
import { core, widgets } from "./module_specifiers.js";
const { AATA_AI, AATAStorage, AATARouter, validateActionClaim, buildStudyResultWidget, ROUTE_CONTRACT_VERSION, ROUTE_AUTHORITY } = core;
const { isAllowedWidgetType, validateWidgetContent, WIDGET_TEMPLATE_REGISTRY, WIDGET_CONTRACT_VERSION, hasWidgetContentSchema, WidgetManager, decideWidgetRendering } = widgets;
import { authoritativeRouteMetadata, isSuccessfulToolResult } from "../App/AATA_App.js";
import { readFileSync } from "node:fs";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const state = {
  webMode: false,
  agentMode: "automatic",
  activeTimers: 0,
  weatherProvider: null,
  defaultWeatherLocation: null,
  lastRouteContext: null
};

const router = new AATARouter(() => state);

const selectedWebContract = authoritativeRouteMetadata({ routeTarget:"WIDGET_RENDER", toolMode:"web_search", agentMode:"sage_only", confidence:0.9 });
assert(selectedWebContract.agentMode === "sage_only" && selectedWebContract.toolMode === "web_search", "selected agent and protected tool must share one authoritative request contract");

AATA_AI.clearHistory();
let capturedPayload = null;
const originalFetch = AATA_AI.fetchJsonWithRetry.bind(AATA_AI);
AATA_AI.fetchJsonWithRetry = async (_url, options) => {
  capturedPayload = JSON.parse(options.body);
  return { response: "Direct answer." };
};

const directRoute = router.route("explain recursion");
await AATA_AI.sendMessage("explain recursion", {
  agentMode: directRoute.agentMode,
  routeMetadata: directRoute.routeMetadata,
  contextFlags: directRoute.contextFlags,
  // Left over in settings saved by older versions, which could use an online AI.
  providerMode: "online_preferred",
  cloudContextAllowed: true
});

assert(!Object.keys(capturedPayload).some(key => /provider|cloud/i.test(key)), "old online settings must not reach the backend");
assert(capturedPayload.input === "explain recursion", "current input should be sent as payload input");
assert(capturedPayload.request_id, "message requests should carry a stable idempotency ID");
assert(!capturedPayload.history.some(item => item.role === "user" && item.content === "explain recursion"), "current input should not be duplicated into history before request");
assert(AATA_AI.getRecentHistory().filter(item => item.role === "user" && item.content === "explain recursion").length === 1, "current input should be stored exactly once after response");

const routeMetadata = authoritativeRouteMetadata({
  contractVersion: ROUTE_CONTRACT_VERSION,
  authority: ROUTE_AUTHORITY,
  executionId: "execution-study-quiz-1",
  type: "study.quiz",
  category: "study.quiz",
  intent: "study.quiz",
  action: "ai_request",
  handledLocally: false,
  routeTarget: "WIDGET_RENDER",
  agentMode: "vera_only",
  toolMode: "none",
  confidence: 0.92,
  contextFlags: { includeHistory: true, includeJournal: true, includeActiveFile: true }
});
capturedPayload = null;
await AATA_AI.sendMessage("quiz me on the uploaded file", {
  routeMetadata,
  contextFlags: routeMetadata.contextFlags,
  contextJournal: { summary: "file:calc.pdf | quiz:calc.pdf:diagnostic", entries: [] },
  capabilityGrant: "one-use-grant"
});
AATA_AI.fetchJsonWithRetry = originalFetch;

assert(capturedPayload.route?.category === "study.quiz", "route metadata should be sent to backend");
assert(capturedPayload.route?.contractVersion === ROUTE_CONTRACT_VERSION, "message payloads should carry the shared route contract version");
assert(capturedPayload.route?.authority === ROUTE_AUTHORITY, "message payloads should name the frontend as route authority");
assert(capturedPayload.context_flags?.includeActiveFile, "context flags should be sent to backend");
assert(/calc\.pdf/.test(capturedPayload.context_journal?.summary || ""), "context journal summary should be sent to backend");
assert(capturedPayload.capability_grant === "one-use-grant", "one-use capability grants should be transported separately from route metadata");

let route = router.route("pull up a youtube video on AI vibe coding");
let claim = validateActionClaim("Outcome: AATA V3 is searching for YouTube videos about AI vibe coding.", route, {});
assert(!claim.ok, "unproven external action claim should be rejected");

state.webMode = true;
route = router.route("pull up a youtube video on AI vibe coding");
claim = validateActionClaim("Web search opened.", route, { widget: { type: "web_search" } });
assert(claim.ok, "validated web widget should satisfy external action evidence");
claim = validateActionClaim("I searched the web for AI vibe coding.", route, { widget: { type: "search_enhanced" } });
assert(!claim.ok, "explicit tool claims should be rejected without toolProof");
claim = validateActionClaim("I searched the web for AI vibe coding.", route, { widget: { type: "search_enhanced" }, action_evidence: { toolProof: { provider: "wikipedia" } } });
assert(claim.ok, "toolProof should satisfy explicit web search claims");

route = router.route("explain recursion");
claim = validateActionClaim("I added the task to your todo list.", route, {});
assert(!claim.ok, "unproven task action claim should be rejected");
claim = validateActionClaim("I added the task to your todo list.", route, { widget: { type: "task_added" } });
assert(claim.ok, "task widget should satisfy task action evidence");

claim = validateActionClaim("I opened the graph for sin(x).", route, {});
assert(!claim.ok, "unproven graph action claim should be rejected");
claim = validateActionClaim("I opened the graph for sin(x).", route, { widget: { type: "graph_widget" } });
assert(claim.ok, "graph widget should satisfy graph action evidence");

claim = validateActionClaim("I ran your code and fixed the bug.", route, {});
assert(!claim.ok, "unproven code execution/fix claim should be rejected");
claim = validateActionClaim("I ran your code and fixed the bug.", { routeTarget: "CODE_ACTION" }, { widget: { type: "result" } });
assert(claim.ok, "code widget evidence should satisfy code action claims");
claim = validateActionClaim("I ran your code and fixed the bug.", { routeTarget: "CODE_ACTION" }, { widget: { type: "code_review" } });
assert(!claim.ok, "code review output should not be mistaken for code execution evidence");

claim = validateActionClaim("I added the task to your todo list.", route, { widget: { type: "tasks" } });
assert(!claim.ok, "a generic task list should not prove that a task mutation completed");

claim = validateActionClaim("I saved that memory.", route, { widget: { type: "memory_candidate" } });
assert(!claim.ok, "a memory candidate should not be mistaken for a saved memory");

route = router.route("make me a quiz on recursion");
const studyWidget = buildStudyResultWidget(route, "Quiz: What is the base case?");
assert(studyWidget?.type === "study_result", "study routes should produce a study_result widget when backend returns text only");
assert(studyWidget.content.response.includes("base case"), "study widget should preserve response text");

claim = validateActionClaim("I quizzed you on recursion.", route, {});
assert(!claim.ok, "unproven study action claim should be rejected");
claim = validateActionClaim("I quizzed you on recursion.", route, { widget: studyWidget });
assert(claim.ok, "study_result widget should satisfy study action evidence");

assert(isAllowedWidgetType("study_result"), "study_result should be a registered widget template");
for (const removed of ["browser_frame", "browser_task_report"]) assert(!isAllowedWidgetType(removed), `${removed} was removed with the browser helper`);
assert(!isAllowedWidgetType("random_model_widget"), "unregistered widget templates should be rejected");
assert([...WIDGET_TEMPLATE_REGISTRY].every(hasWidgetContentSchema), "every registered widget template should have an explicit content schema");
assert(!validateWidgetContent("random_model_widget", {}).valid, "missing widget schemas should fail closed");
assert(validateWidgetContent("study_result", { topic: "Recursion", subtype: "quiz", response: "Question" }).valid, "valid study_result content should pass schema");
assert(!validateWidgetContent("study_result", { topic: "Recursion", subtype: "quiz", response: "" }).valid, "empty study_result response should fail schema");
assert(!validateWidgetContent("file_workspace", { fileName: "calc.pdf" }).valid, "file_workspace without fileId should fail schema");
assert(validateWidgetContent("graph_widget", {}).valid, "graph widget should repair empty content to default expressions");
assert(isAllowedWidgetType("location_globe"), "location globe should be a registered widget template");
assert(validateWidgetContent("location_globe", { location:"Tokyo", query:"where is Tokyo?" }).valid, "location globe content should pass its typed schema");
assert(isAllowedWidgetType("search_enhanced"), "search_enhanced should be a registered widget template");
assert(validateWidgetContent("search_enhanced", { query: "AP CSA guide", results: [] }).valid, "search_enhanced content should pass schema");
assert(validateWidgetContent("permission_gate", { actionLabel: "Read example.com", capability: "dom_read" }).valid, "permission_gate content should pass schema");
const researchContent = { schemaVersion:WIDGET_CONTRACT_VERSION, query:"DHT studies", synthesis:"Evidence-backed synthesis [S1].", sources:[{ sourceId:"S1", title:"Paper", url:"https://example.com/paper", snippet:"Abstract", evidenceStatus:"content_extracted" }] };
assert(validateWidgetContent("deep_research", researchContent).valid, "deep research widgets should require versioned source records");
assert(!validateWidgetContent("deep_research", { ...researchContent, schemaVersion:2 }).valid, "unknown research contract versions should fail closed");
assert(!validateWidgetContent("deep_research", { ...researchContent, sources:[{ title:"Paper", url:"https://example.com/paper" }] }).valid, "research sources without provenance identity should fail closed");
assert(!validateWidgetContent("deep_research", { ...researchContent, sources:[] }).valid, "research synthesis without sources should fail closed");
const widgetSource = readFileSync(new URL("../App/AATA_Widgets.js", import.meta.url), "utf8");
const coreSource = readFileSync(new URL("../App/AATA_Core.js", import.meta.url), "utf8");
const appSource = readFileSync(new URL("../App/AATA_App.js", import.meta.url), "utf8");
const globeSource = readFileSync(new URL("../App/AATA_Globe.js", import.meta.url), "utf8");
for (const fabricatedMetric of ["42.8k", "7.2s", "87%", "wttr.in"]) {
  assert(!appSource.includes(fabricatedMetric), `template graphs and weather must not contain fabricated fallback metric ${fabricatedMetric}`);
}
assert(/sandbox="allow-scripts"/.test(widgetSource), "generated previews should run in an opaque-origin script sandbox");
assert(!/sandbox="allow-scripts allow-same-origin"/.test(widgetSource), "generated previews must never combine scripts with same-origin privilege");
assert(/data-permission-action/.test(widgetSource), "permission widgets should dispatch explicit permission decisions instead of chat follow-ups");
assert(/AATAGlobe\.resolvePlace\s*=\s*resolvePlace/.test(globeSource), "globe engine should expose deterministic local place resolution");
assert(!/aata-globe-demo/.test(globeSource), "embedded globe engine should not include the standalone demo harness");
const globeWindow = {};
runInNewContext(globeSource, { window: globeWindow });
const findPlace = globeWindow.AATAGlobe.resolvePlace;
for (const [typed, code] of [["USA", "USA"], ["UK", "GBR"], ["U.K.", "GBR"], ["the UK", "GBR"], ["Korea", "KOR"], ["South Korea", "KOR"], ["Czech Republic", "CZE"], ["Czechia", "CZE"],
  ["Ivory Coast", "CIV"], ["Türkiye", "TUR"], ["DR Congo", "COD"], ["Congo", "COG"], ["France", "FRA"], ["NO", "NOR"], ["Kosovo", "KOS"], ["Somaliland", "SOL"], ["N. Cyprus", "CYN"]]) {
  assert(findPlace(typed)?.iso === code, `the globe should find ${typed} as ${code}, got ${findPlace(typed)?.iso}`);
}
assert(findPlace("London, UK")?.label === "London, United Kingdom", "a short country name should work after a city");
const drawnCountries = JSON.parse(globeSource.match(/^var WORLD_TOPO = (.*?);?$/m)[1]).objects.countries.geometries;
for (const { properties: { name } } of drawnCountries) {
  const found = findPlace(name);
  assert(name === "Antarctica" ? found?.type === "continent" : /^[A-Z]{3}$/.test(found?.iso || ""), `every country on the globe needs an entry: ${name}`);
}
assert(new Set(drawnCountries.map(({ properties }) => findPlace(properties.name).iso)).size === drawnCountries.length, "no two countries on the globe may share an entry");
assert(/activeControllers\s*=\s*new Map/.test(coreSource), "message cancellation should be isolated from health and status requests");
for (const field of ["lastRouteContext=null", "lastActionEvidence=null", "contextJournal=[]", "routeAuditLog=[]"]) {
  assert(appSource.includes(field), `clear chat should reset ${field.split("=")[0]}`);
}
assert(!isSuccessfulToolResult({ ok:false, widget:{ type:"system_fix", content:{ summary:"Provider unavailable" } }, action_evidence:{ toolProof:{ error:"no_provider" } } }), "provider failures must not be relabeled as fetched page content");
assert(isSuccessfulToolResult({ ok:true, widget:{ type:"tool_result", content:{ text:"Page text" } }, action_evidence:{ toolProof:{ provider:"web-page" } } }), "verified page reads should be accepted as fetched content");

const originalGlobalFetch = globalThis.fetch;
const tokenFetchCalls = [];
function fakeJsonResponse(data) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    async json() { return data; }
  };
}
globalThis.fetch = async (url, options = {}) => {
  tokenFetchCalls.push({ url: String(url), options: { ...options, headers: { ...(options.headers || {}) } } });
  if (String(url).endsWith("/health")) return fakeJsonResponse({ session_token: "test-token" });
  return fakeJsonResponse({ ok: true });
};
AATA_AI.backendToken = "";
await AATA_AI.fetchJsonWithTimeout("http://127.0.0.1:8000/message", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{}"
}, 1000);
globalThis.fetch = originalGlobalFetch;
assert(tokenFetchCalls.length === 2, "POST requests should fetch a backend token before sending");
assert(tokenFetchCalls[1].options.headers["X-AATA-Token"] === "test-token", "POST requests should include the backend session token");

const staleTokenCalls = [];
let protectedPostAttempts = 0;
globalThis.fetch = async (url, options = {}) => {
  staleTokenCalls.push({ url: String(url), options: { ...options, headers: { ...(options.headers || {}) } } });
  if (String(url).endsWith("/health")) return fakeJsonResponse({ session_token: "fresh-token" });
  protectedPostAttempts += 1;
  if (protectedPostAttempts === 1) {
    return { ok: false, status: 401, statusText: "Unauthorized", async json() { return {}; } };
  }
  return fakeJsonResponse({ ok: true });
};
AATA_AI.backendToken = "stale-token";
await AATA_AI.fetchJsonWithTimeout("http://127.0.0.1:8000/message", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{}"
}, 1000);
globalThis.fetch = originalGlobalFetch;
assert(protectedPostAttempts === 2, "stale backend tokens should trigger one authenticated retry");
assert(staleTokenCalls[0].options.headers["X-AATA-Token"] === "stale-token", "first protected request should use the stored token");
assert(staleTokenCalls[2].options.headers["X-AATA-Token"] === "fresh-token", "retry should use the refreshed backend token");

const expiringTokenCalls = [];
globalThis.fetch = async (url, options = {}) => {
  expiringTokenCalls.push({ url: String(url), options: { ...options, headers: { ...(options.headers || {}) } } });
  if (String(url).endsWith("/health")) return fakeJsonResponse({ session_token: "rotated-token", session_token_expires_at: Date.now() + 60000 });
  return fakeJsonResponse({ ok: true });
};
AATA_AI.backendToken = "nearly-expired-token";
AATA_AI.backendTokenExpiresAt = Date.now() + 1000;
await AATA_AI.fetchJsonWithTimeout("http://127.0.0.1:8000/message", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: "{}"
}, 1000);
globalThis.fetch = originalGlobalFetch;
assert(expiringTokenCalls.length === 2, "nearly expired tokens should refresh before a protected request");
assert(expiringTokenCalls[1].options.headers["X-AATA-Token"] === "rotated-token", "proactive refresh should use the newly issued token");

const storageCalls = [];
globalThis.localStorage = {
  values: new Map(),
  getItem(key) { return this.values.get(key) || null; },
  setItem(key, value) { this.values.set(key, String(value)); }
};
globalThis.fetch = async (url, options = {}) => {
  storageCalls.push({ url: String(url), options: { ...options, headers: { ...(options.headers || {}) } } });
  if (String(url).endsWith("/health")) return fakeJsonResponse({ session_token: "storage-token" });
  return fakeJsonResponse({ ok: true, status: "saved" });
};
AATA_AI.backendToken = "";
const storage = new AATAStorage();
const storageResult = await storage.save("calendar", { version: 2, events: [] });
globalThis.fetch = originalGlobalFetch;
delete globalThis.localStorage;
assert(storageResult.status === "saved", "backend storage writes should return the server result");
assert(storageCalls.length === 2, "storage writes should acquire a backend token before POSTing");
assert(storageCalls[1].options.headers["X-AATA-Token"] === "storage-token", "storage writes should use the protected backend transport");

// Cards pinned before the browser helper was removed must not come back as error cards at startup.
const savedPins = { widgets: [
  { id:"old-1", type:"browser_frame", pinned:true, content:{ url:"https://example.com" } },
  { id:"old-2", type:"browser_task_report", pinned:true, content:{} },
  { id:"old-3", type:"calendar", pinned:true, content:{} },
  { id:"old-4", type:"notes", pinned:true, content:{} },
  { id:"keep", type:"diagnostics", pinned:true, content:{} }
] };
const pinManager = new WidgetManager({ storage:{ getWidgets: () => savedPins } });
const restoredPins = [];
pinManager.create = data => restoredPins.push(data.id);
pinManager.restorePinned();
assert(restoredPins.join() === "keep", "only card types that still exist should be restored");
const pageHtml = pinManager.renderToolResult({ content:{ title:"Title <b>", url:"https://example.com", text:"Line one\nLine two <script>" } });
assert(pageHtml.includes("Title &lt;b&gt;") && pageHtml.includes('href="https://example.com/"') && pageHtml.includes("Line one\nLine two &lt;script&gt;"), "a page read from a link should show its title, link and text, escaped");

const pageCard = { type:"tool_result", content:{ title:"Title", url:"https://example.com", text:"Page text" } };
const pageRoute = { routeTarget:"BROWSER_ACTION", originalInput:"read https://example.com" };
for (const open of [[], [{ id:"first", type:"tool_result" }]]) assert(decideWidgetRendering(pageCard, pageRoute, { widgets:open }).action !== "prose", "a page the user asked to read should appear, also the second time");

console.log("AATA pipeline tests passed.");
