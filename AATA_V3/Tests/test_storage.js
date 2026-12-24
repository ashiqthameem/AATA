import { core } from "./module_specifiers.js";
const { AATA_AI, AATAStorage } = core;
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

class StorageMock {
  constructor() {
    this.values = new Map();
  }
  getItem(key) {
    return this.values.has(key) ? this.values.get(key) : null;
  }
  setItem(key, value) {
    this.values.set(key, String(value));
  }
  removeItem(key) {
    this.values.delete(key);
  }
  clear() {
    this.values.clear();
  }
}

globalThis.localStorage = new StorageMock();
const originalAuthenticatedFetch = AATA_AI.fetchWithBackendAuth;
const originalFetch = globalThis.fetch;

try {
  const storage = new AATAStorage("http://backend.test");
  AATA_AI.fetchWithBackendAuth = async () => {
    throw new Error("offline");
  };
  const first = await storage.save("tasks", { version: 2, tasks: [{ id: "local-1", title: "Keep me" }] });
  assert(first.status === "local_unsynced", "offline save should report an unsynced local write");
  assert(storage.getPendingWrite("tasks")?.data?.tasks?.[0]?.id === "local-1", "offline save should retain an outbox entry");

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ version: 2, tasks: [{ id: "stale-backend", title: "Old" }] })
  });
  const stillLocal = await storage.load("tasks", { version: 2, tasks: [] });
  assert(stillLocal.tasks[0].id === "local-1", "a pending write must beat stale backend data during load");
  assert(storage.getPendingWrite("tasks")?.data?.tasks?.[0]?.id === "local-1", "failed outbox flush should remain queued");

  let posted = null;
  AATA_AI.fetchWithBackendAuth = async (_url, options) => {
    posted = JSON.parse(options.body).data;
    return { ok: true, status: 200, json: async () => ({ status: "saved" }) };
  };
  const flushed = await storage.load("tasks", { version: 2, tasks: [] });
  assert(flushed.tasks[0].id === "local-1", "successful outbox flush should return the queued value");
  assert(posted.tasks[0].id === "local-1", "outbox flush should post the queued value");
  assert(storage.getPendingWrite("tasks") === null, "successful outbox flush should clear the queue entry");

  const saved = await storage.save("settings", { version: 2, agentMode: "automatic" });
  assert(saved.status === "saved", "online save should report success");
  assert(storage.getPendingWrite("settings") === null, "online save should not leave a queue entry");

  AATA_AI.fetchWithBackendAuth = async () => { throw new Error("offline"); };
  const studyResult = await storage.save("study", { version: 1, activeFiles: [{ fileId:"file-1" }], weakTopics: [] });
  assert(studyResult.status === "failed" && studyResult.error === "STUDY_BACKEND_UNAVAILABLE", "backend-owned study state should fail explicitly when its owner is unavailable");
  assert(storage.getPendingWrite("study") === null, "study state should not create a second durable local owner");
  assert(localStorage.getItem("AATA_StudyCache_v1") === null, "study state should never be copied into localStorage");

  const orderedStorage = new AATAStorage("http://backend.test");
  const postedStudyModes = [];
  let releaseFirstStudyWrite;
  const firstStudyWriteGate = new Promise(resolve => { releaseFirstStudyWrite = resolve; });
  AATA_AI.fetchWithBackendAuth = async (_url, options) => {
    const mode = JSON.parse(options.body).data.resumeState?.mode || "none";
    postedStudyModes.push(mode);
    if (postedStudyModes.length === 1) await firstStudyWriteGate;
    return { ok:true, status:200, json:async () => ({ status:"saved" }) };
  };
  const migrationSave = orderedStorage.save("study", { version:2, activeFiles:[], weakTopics:[], learningAttempts:[], resumeState:null });
  const quizSave = orderedStorage.save("study", { version:2, activeFiles:[], weakTopics:[], learningAttempts:[], resumeState:{ mode:"quiz" } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert(postedStudyModes.join(",") === "none", "a later study save should wait for the in-flight snapshot instead of racing it");
  releaseFirstStudyWrite();
  await Promise.all([migrationSave, quizSave]);
  assert(postedStudyModes.join(",") === "none,quiz", "study saves should commit in call order so the newest resume state wins");

  AATA_AI.fetchWithBackendAuth = async () => { throw new Error("offline"); };
  const siResult = await storage.save("si", { version: 4, outcomeHistory: [{ id:"outcome-1" }], routePerformance: {} });
  assert(siResult.status === "failed" && siResult.error === "SI_BACKEND_UNAVAILABLE", "backend-owned SI state should fail explicitly when its owner is unavailable");
  assert(storage.getPendingWrite("si") === null, "SI state should not create a second durable local owner");
  assert(localStorage.getItem("AATA_SI_BackendOwned_v1") === null, "SI state should never be copied into localStorage");
} finally {
  AATA_AI.fetchWithBackendAuth = originalAuthenticatedFetch;
  globalThis.fetch = originalFetch;
  delete globalThis.localStorage;
}

console.log("AATA storage tests passed.");
