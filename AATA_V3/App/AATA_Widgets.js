import { uid, dateKey, parseDateKey, safeStorageSet } from "./AATA_Core.js?v=4.4.2";

export const WIDGET_CONTRACT_VERSION = 1;

export const WIDGET_TEMPLATE_REGISTRY = new Set([
  "timer", "pomodoro", "focus", "tasks", "task_queue", "location_globe",
  "sci_dashboard", "memory_inbox", "memory_candidate",
  "memory_saved", "input_history", "priority_focus", "strict_plan",
  "file_workspace", "file_teach", "file_quiz", "file_answer", "file_mastery", "quick_query", "deep_research", "study_route", "study_result", "concept_graph", "graph_widget", "claim_verifier", "comparison_matrix", "metric_graph",
  "sci_confirmation", "error_card", "check_in", "task_added", "focus_started",
  "formula_scratchpad", "study_session_summary", "diagnostics", "startup_diagnostics", "clarification",
  "web_required", "weather_location_required", "weather_provider_missing",
  "weather", "web_search", "search_enhanced", "permission_gate", "tool_result", "code_review", "result", "preview",
  "system_recovery", "system_fix", "text", "schedule_review", "concept_visual"
]);

export function isAllowedWidgetType(type) {
  return WIDGET_TEMPLATE_REGISTRY.has(String(type || ""));
}

const WIDGET_CONTROL_GROUPS = {
  memory: ["memory_inbox", "memory_candidate", "memory_saved"],
  study_result: ["study_result", "study_route", "file_teach", "file_quiz", "file_answer", "file_mastery", "concept_graph"],
  file_workspace: ["file_workspace", "file_teach", "file_quiz", "file_answer", "file_mastery", "study_route"],
  web_search: ["web_search", "search_enhanced", "web_required", "tool_result"],
  diagnostics: ["diagnostics", "startup_diagnostics"],
  timer: ["timer", "pomodoro", "focus", "focus_started"],
  focus: ["focus", "focus_started", "timer", "pomodoro"],
  location_globe: ["location_globe"]
};

export function widgetTypesForControl(type) {
  const normalized = String(type || "");
  return WIDGET_CONTROL_GROUPS[normalized] || [normalized];
}

function matchesWidgetControlType(recordType, controlType) {
  return widgetTypesForControl(controlType).includes(String(recordType || ""));
}

const WIDGET_CONTENT_SCHEMAS = {
  calendar(content = {}) {
    const c = asObject(content);
    const errors = [];
    if (c.selectedDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(c.selectedDate))) errors.push("selectedDate must be YYYY-MM-DD");
    if (c.view !== undefined && typeof c.view !== "string") errors.push("view must be a string");
    return { content: c, errors };
  },
  timer(content = {}) {
    const c = asObject(content);
    const seconds = Number(c.remaining_seconds ?? c.duration_seconds);
    if (!Number.isFinite(seconds)) c.duration_seconds = 300;
    return { content: c, errors: requirePositiveNumber(c, c.remaining_seconds !== undefined ? "remaining_seconds" : "duration_seconds") };
  },
  pomodoro(content = {}) { return normalizeFocusContent(content); },
  focus(content = {}) { return normalizeFocusContent(content); },
  tasks(content = {}) { return { content: asObject(content), errors: [] }; },
  task_queue(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.tasks)) c.tasks = [];
    c.tasks = c.tasks.filter(item => item && typeof item === "object").map(normalizeTaskEntity);
    return { content: c, errors: requireArray(c, "tasks") };
  },
  sci_dashboard(content = {}) {
    const c = asObject(content);
    if (!c.decision || typeof c.decision !== "object") c.decision = {};
    if (!c.snapshot || typeof c.snapshot !== "object") c.snapshot = {};
    if (!Array.isArray(c.rankedTasks)) c.rankedTasks = [];
    return { content: c, errors: [...requireObject(c, "decision"), ...requireObject(c, "snapshot"), ...requireArray(c, "rankedTasks")] };
  },
  memory_inbox(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.candidates)) c.candidates = [];
    c.candidates = c.candidates.filter(item => item && typeof item === "object");
    return { content: c, errors: requireArray(c, "candidates") };
  },
  memory_candidate(content = {}) {
    const c = asObject(content);
    const candidate = asObject(c.candidate || c);
    if (!Array.isArray(candidate.conflicts)) candidate.conflicts = [];
    c.candidate = candidate;
    return { content: c, errors: [...requireString(candidate, "id", { nonEmpty: true }), ...requireAnyString(candidate, ["title", "summary", "text"])] };
  },
  memory_saved(content = {}) {
    const c = asObject(content);
    c.node = asObject(c.node);
    return { content: c, errors: requireAnyString(c.node, ["title", "summary"]) };
  },
  input_history(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.inputs)) c.inputs = [];
    c.inputs = c.inputs.filter(item => typeof item === "string");
    return { content: c, errors: requireArray(c, "inputs") };
  },
  priority_focus(content = {}, data = {}) { return normalizeAnalysisContent(content, data); },
  strict_plan(content = {}, data = {}) { return normalizeAnalysisContent(content, data); },
  study_result(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.topic) c.topic = data.title || "Study output";
    if (!c.subtype) c.subtype = "study";
    if (typeof c.response !== "string") c.response = "";
    return {
      content: c,
      errors: [
        ...requireString(c, "topic"),
        ...requireString(c, "subtype"),
        ...requireString(c, "response", { nonEmpty: true })
      ]
    };
  },
  file_workspace(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.fileName) c.fileName = data.title || "Uploaded file";
    return { content: c, errors: [...requireString(c, "fileId"), ...requireString(c, "fileName")] };
  },
  file_teach(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.fileName) c.fileName = data.title || "Uploaded file";
    if (!Array.isArray(c.sections)) c.sections = [];
    if (!Array.isArray(c.weakTopics)) c.weakTopics = [];
    if (!Array.isArray(c.citations)) c.citations = [];
    const citationErrors = c.sourceGrounded === true ? requireArray(c, "citations", { nonEmpty: true }) : requireArray(c, "citations");
    return {
      content: c,
      errors: [
        ...requireString(c, "fileId"),
        ...requireString(c, "fileName"),
        ...requireArray(c, "sections", { nonEmpty: true }),
        ...citationErrors
      ]
    };
  },
  file_quiz(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.fileName) c.fileName = data.title || "Uploaded file";
    if (!Array.isArray(c.questions)) c.questions = [];
    c.questions = c.questions.map((q, index) => ({
      id: q.id || `q_${index + 1}`,
      topic: q.topic || "General",
      type: q.type || "short_answer",
      difficulty: q.difficulty || "medium",
      question: q.question || "",
      answer: q.answer || "",
      citation: q.citation || "",
      rubric: q.rubric || "",
      userAnswer: q.userAnswer || "",
      feedback: q.feedback || "",
      keyPoints: Array.isArray(q.keyPoints) ? q.keyPoints.slice(0, 12) : [],
      missedKeyPoints: Array.isArray(q.missedKeyPoints) ? q.missedKeyPoints.slice(0, 12) : [],
      misconception: q.misconception || "",
      remediation: q.remediation || "",
      source: q.source || "",
      correction: q.correction || "",
      status: q.status || "unanswered",
      markedBy: q.markedBy || "",
      score: typeof q.score === "number" ? q.score : null
    }));
    const questionErrors = c.questions.flatMap((question, index) => [
      ...requireString(question, "question", { nonEmpty: true }).map(error => `questions[${index}].${error}`),
      ...requireString(question, "answer", { nonEmpty: true }).map(error => `questions[${index}].${error}`),
      ...(c.sourceGrounded === true ? requireString(question, "citation", { nonEmpty: true }).map(error => `questions[${index}].${error}`) : [])
    ]);
    return { content: c, errors: [...requireString(c, "fileId"), ...requireString(c, "fileName"), ...requireArray(c, "questions", { nonEmpty: c.writing !== true }), ...questionErrors] };
  },
  file_answer(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.fileName) c.fileName = data.title || "Uploaded file";
    if (!Array.isArray(c.citations)) c.citations = [];
    const citationErrors = c.notFound === true ? requireArray(c, "citations") : requireArray(c, "citations", { nonEmpty: true });
    return { content:c, errors:[...requireString(c, "fileId"), ...requireString(c, "fileName"), ...requireString(c, "response", { nonEmpty:true }), ...citationErrors] };
  },
  file_mastery(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.fileName) c.fileName = data.title || "Uploaded file";
    for (const key of ["stats", "bars", "reviewSchedule", "actions"]) if (!Array.isArray(c[key])) c[key] = [];
    return { content: c, errors: [...requireString(c, "fileId"), ...requireString(c, "fileName"), ...requireArray(c, "stats"), ...requireArray(c, "bars"), ...requireArray(c, "reviewSchedule"), ...requireArray(c, "actions")] };
  },
  concept_visual(content = {}, data = {}) {
    const c = asObject(content);
    const variants = new Set(["timeline", "motion", "vectors", "structure3d", "sequence"]);
    c.variant = variants.has(c.variant) ? c.variant : "";
    if (!c.title) c.title = data.title || "";
    const num = (value, fallback) => { const n = Number(value); return Number.isFinite(n) ? n : fallback; };
    c.events = (Array.isArray(c.events) ? c.events : []).map(item => {
      const e = asObject(item);
      return { label: String(e.label || ""), date: String(e.date || ""), detail: String(e.detail || "") };
    }).filter(e => e.label && e.date);
    c.steps = (Array.isArray(c.steps) ? c.steps : []).map(item => {
      const s = asObject(item);
      return { label: String(s.label || ""), detail: String(s.detail || ""), note: String(s.note || "") };
    }).filter(s => s.label);
    c.vectors = (Array.isArray(c.vectors) ? c.vectors : []).map(item => {
      const v = asObject(item);
      return { label: String(v.label || ""), magnitude: num(v.magnitude, NaN), angle: num(v.angle, NaN), color: safeMetricColor(v.color) };
    }).filter(v => v.label && Number.isFinite(v.magnitude) && Number.isFinite(v.angle));
    c.points3d = (Array.isArray(c.points3d) ? c.points3d : []).map(item => {
      const p = asObject(item);
      return { x: num(p.x, NaN), y: num(p.y, NaN), z: num(p.z, NaN), label: String(p.label || "") };
    }).filter(p => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
    c.edges3d = (Array.isArray(c.edges3d) ? c.edges3d : [])
      .map(pair => Array.isArray(pair) ? [num(pair[0], -1), num(pair[1], -1)] : null)
      .filter(pair => pair && pair.every(i => Number.isInteger(i) && i >= 0 && i < c.points3d.length));
    // Motion is real kinematics, so an unusable launch spec must not silently become a
    // default trajectory that looks like an answer.
    const motion = asObject(c.motion);
    const speed = num(motion.speed, NaN), angle = num(motion.angle, NaN), gravity = num(motion.gravity, 9.81);
    c.motion = (Number.isFinite(speed) && speed > 0 && Number.isFinite(angle) && gravity > 0)
      ? { speed, angle, gravity, height: Math.max(0, num(motion.height, 0)) }
      : null;
    const errors = [...requireString(c, "variant", { nonEmpty: true })];
    const dataByVariant = { timeline: c.events, sequence: c.steps, vectors: c.vectors, structure3d: c.points3d, motion: c.motion ? [c.motion] : [] };
    if (c.variant && !(dataByVariant[c.variant] || []).length) errors.push(`${c.variant} needs at least one valid data entry`);
    return { content: c, errors };
  },
  schedule_review(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.fileName) c.fileName = data.title || "Schedule screenshot";
    const validDays = new Set(["MO", "TU", "WE", "TH", "FR", "SA", "SU"]);
    c.events = (Array.isArray(c.events) ? c.events : []).map((event, index) => {
      const e = asObject(event);
      return {
        id: e.id || `cand_${index}`,
        title: String(e.title || "Untitled class"),
        days: (Array.isArray(e.days) ? e.days : []).filter(d => validDays.has(d)),
        startTime: String(e.start_time ?? e.startTime ?? ""),
        endTime: String(e.end_time ?? e.endTime ?? ""),
        room: String(e.room || ""),
        teacher: String(e.teacher || ""),
        period: String(e.period || ""),
        termStart: String(e.term_start ?? e.termStart ?? ""),
        termEnd: String(e.term_end ?? e.termEnd ?? ""),
        sourceRow: String(e.source_row ?? e.sourceRow ?? ""),
        confidence: Math.max(0, Math.min(1, Number(e.confidence ?? 1))),
        warnings: Array.isArray(e.warnings) ? e.warnings.filter(w => typeof w === "string") : [],
        status: ["pending", "added", "rejected"].includes(e.status) ? e.status : "pending"
      };
    });
    return { content: c, errors: [...requireString(c, "fileName"), ...requireArray(c, "events")] };
  },
  quick_query(content = {}) {
    const c = asObject(content);
    const answer = firstString(c, ["answer", "response", "shortAnswer", "text"]);
    if (answer && !c.answer) c.answer = answer;
    return { content: c, errors: [...requireString(c, "query", { nonEmpty: true }), ...requireString(c, "answer", { nonEmpty: true })] };
  },
  deep_research(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.sources)) c.sources = [];
    c.sources = normalizeSourceEntities(c.sources);
    if (typeof c.synthesis !== "string") c.synthesis = "";
    const sourceIds = c.sources.map(item => item.sourceId).filter(Boolean);
    const sourceErrors = c.sources.some(item => !item.sourceId || !["content_extracted", "search_snippet_only"].includes(item.evidenceStatus))
      ? ["every research source requires sourceId and evidenceStatus"]
      : [];
    if (sourceIds.length !== new Set(sourceIds).size) sourceErrors.push("research sourceId values must be unique");
    return {
      content: c,
      errors: [
        ...(Number(c.schemaVersion) === WIDGET_CONTRACT_VERSION ? [] : [`schemaVersion must equal ${WIDGET_CONTRACT_VERSION}`]),
        ...requireString(c, "query", { nonEmpty: true }),
        ...requireString(c, "synthesis", { nonEmpty: true }),
        ...requireArray(c, "sources", { nonEmpty: true }),
        ...sourceErrors
      ]
    };
  },
  study_route(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.topic && !c.course) c.topic = data.title || "Study session";
    if (!Array.isArray(c.next)) c.next = c.next ? [c.next] : [];
    if (!Array.isArray(c.completed)) c.completed = [];
    return { content: c, errors: [...requireAnyString(c, ["topic", "course"]), ...requireArray(c, "next"), ...requireArray(c, "completed")] };
  },
  concept_graph(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.bars)) c.bars = [];
    if (!Array.isArray(c.actions)) c.actions = [];
    return { content: c, errors: [...requireString(c, "concept", { nonEmpty: true }), ...requireString(c, "summary", { nonEmpty: true }), ...requireArray(c, "bars"), ...requireArray(c, "actions")] };
  },
  web_search(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.results)) c.results = [];
    const resultCount = c.results.length;
    c.results = normalizeSourceEntities(c.results);
    const resultErrors = resultCount !== c.results.length ? ["every web result requires a valid http/https URL"] : [];
    return { content: c, errors: [...requireString(c, "query", { nonEmpty: true }), ...requireArray(c, "results"), ...resultErrors] };
  },
  search_enhanced(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.results)) c.results = [];
    const resultCount = c.results.length;
    c.results = normalizeSourceEntities(c.results);
    const resultErrors = resultCount !== c.results.length ? ["every enhanced result requires a valid http/https URL"] : [];
    return { content: c, errors: [...requireString(c, "query", { nonEmpty: true }), ...requireArray(c, "results"), ...resultErrors] };
  },
  permission_gate(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.actions)) c.actions = [
      { label: "Allow once", value: "allow_once" },
      { label: "Block", value: "block" }
    ];
    return { content: c, errors: [...requireString(c, "actionLabel", { nonEmpty: true }), ...requireString(c, "capability", { nonEmpty: true }), ...requireArray(c, "actions", { nonEmpty: true })] };
  },
  tool_result(content = {}) {
    const c = asObject(content);
    return { content: c, errors: Object.keys(c).length ? [] : ["tool_result content must not be empty"] };
  },
  graph_widget(content = {}) {
    const c = asObject(content);
    c.expressions = normalizeGraphExpressions(c.expressions).filter(item => item.text);
    return { content: c, errors: requireArray(c, "expressions") };
  },
  code_review(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.files)) c.files = [];
    c.files = c.files.filter(file => file && typeof file === "object").map(file => ({ name: String(file.name || ""), content: String(file.content || "") }));
    if (!c.entry && c.files[0]?.name) c.entry = c.files[0].name;
    if (!c.language) c.language = "text";
    const fileErrors = c.files.some(file => !file.name.trim()) ? ["every code file requires a name"] : [];
    return { content: c, errors: [...requireArray(c, "files", { nonEmpty: true }), ...requireString(c, "entry", { nonEmpty: true }), ...requireString(c, "language", { nonEmpty: true }), ...fileErrors] };
  },
  claim_verifier(content = {}) {
    const c = asObject(content);
    if (!c.verdict) c.verdict = "needs evidence";
    if (!Array.isArray(c.evidence)) c.evidence = [];
    if (!Array.isArray(c.actions)) c.actions = [];
    return { content: c, errors: [...requireString(c, "claim", { nonEmpty: true }), ...requireString(c, "verdict", { nonEmpty: true }), ...requireArray(c, "evidence"), ...requireArray(c, "actions")] };
  },
  comparison_matrix(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.columns)) c.columns = [];
    if (!Array.isArray(c.rows)) c.rows = [];
    if (!Array.isArray(c.actions)) c.actions = [];
    return { content: c, errors: [...requireArray(c, "columns", { nonEmpty: true }), ...requireArray(c, "rows", { nonEmpty: true }), ...requireArray(c, "actions")] };
  },
  metric_graph(content = {}, data = {}) {
    const c = asObject(content);
    if (!c.title) c.title = data.title || "Metric";
    if (!c.variant) c.variant = "line";
    if (!Array.isArray(c.stats)) c.stats = [];
    const variantKey = { line: "points", bar: "bars", donut: "segments", dependency: "nodes" }[c.variant];
    if (variantKey && !Array.isArray(c[variantKey])) c[variantKey] = [];
    const variantErrors = variantKey ? requireArray(c, variantKey, { nonEmpty: true }) : ["variant must be line, bar, donut, or dependency"];
    return { content: c, errors: [...requireString(c, "title", { nonEmpty: true }), ...requireString(c, "variant", { nonEmpty: true }), ...variantErrors] };
  },
  sci_confirmation(content = {}) {
    const c = asObject(content);
    c.route = asObject(c.route);
    c.decision = asObject(c.decision);
    return { content: c, errors: [...requireObject(c, "route"), ...requireString(c, "original", { nonEmpty: true }), ...requireString(c, "question", { nonEmpty: true })] };
  },
  error_card(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.actions)) c.actions = [];
    return { content: c, errors: [...requireString(c, "code", { nonEmpty: true }), ...requireString(c, "message", { nonEmpty: true }), ...requireArray(c, "actions")] };
  },
  check_in(content = {}) {
    const c = asObject(content);
    c.options = Array.isArray(c.options)
      ? c.options
          .filter(option => option && typeof option === "object" && String(option.label || "").trim())
          .slice(0, 5)
          .map(option => ({ label: String(option.label).trim().slice(0, 40), value: String(option.value || option.label).trim().slice(0, 40) }))
      : [];
    return { content: c, errors: requireString(c, "prompt", { nonEmpty: true }) };
  },
  task_added(content = {}) {
    const c = asObject(content);
    c.task = asObject(c.task);
    return { content: c, errors: [...requireString(c.task, "id", { nonEmpty: true }), ...requireString(c.task, "title", { nonEmpty: true })] };
  },
  focus_started(content = {}) {
    const c = asObject(content);
    return { content: c, errors: [...requireAnyString(c, ["goal", "title"]), ...requirePositiveNumber(c, "work_minutes")] };
  },
  formula_scratchpad(content = {}) {
    const c = asObject(content);
    if (typeof c.latex !== "string") c.latex = "";
    // Saved versions have their own place in the browser. Only a card from an older version carries them.
    if (c.history !== undefined) c.history = Array.isArray(c.history) ? c.history.filter(item => typeof item === "string") : [];
    return { content:c, errors:requireString(c, "latex") };
  },
  study_session_summary(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.notes)) c.notes = [];
    const counters = ["interruptions","awaySeconds"].flatMap(key => Number.isFinite(Number(c[key])) && Number(c[key]) >= 0 ? [] : [`${key} must be a non-negative number`]);
    return { content:c, errors:[...requireString(c, "timerId", { nonEmpty:true }), ...requireString(c, "title", { nonEmpty:true }), ...requirePositiveNumber(c, "plannedSeconds"), ...counters, ...requireString(c, "nextAction", { nonEmpty:true })] };
  },
  diagnostics(content = {}) {
    const c = asObject(content);
    return { content: c, errors: Object.keys(c).length ? [] : ["diagnostics content must not be empty"] };
  },
  startup_diagnostics(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.issues)) c.issues = [];
    if (!c.statuses || typeof c.statuses !== "object") c.statuses = {};
    return { content: c, errors: [...requireArray(c, "issues"), ...requireObject(c, "statuses")] };
  },
  clarification(content = {}) {
    const c = asObject(content);
    if (!Array.isArray(c.options)) c.options = [];
    return { content: c, errors: [...requireString(c, "question", { nonEmpty: true }), ...requireArray(c, "options")] };
  },
  web_required(content = {}) {
    const c = asObject(content);
    return { content: c, errors: requireString(c, "query", { nonEmpty: true }) };
  },
  weather_location_required(content = {}) {
    const c = asObject(content);
    return { content: c, errors: requireString(c, "query", { nonEmpty: true }) };
  },
  weather_provider_missing(content = {}) {
    const c = asObject(content);
    return { content: c, errors: [...requireString(c, "query", { nonEmpty: true }), ...requireString(c, "location", { nonEmpty: true })] };
  },
  weather(content = {}) {
    const c = asObject(content);
    c.current = asObject(c.current);
    if (!Array.isArray(c.forecast)) c.forecast = [];
    return { content: c, errors: [...requireString(c, "location", { nonEmpty: true }), ...requireString(c, "source", { nonEmpty: true }), ...requireObject(c, "current"), ...requireString(c.current, "temperature", { nonEmpty: true }), ...requireArray(c, "forecast")] };
  },
  location_globe(content = {}) {
    const c = asObject(content);
    c.location = typeof c.location === "string" ? c.location.trim().slice(0, 160) : "";
    c.query = typeof c.query === "string" ? c.query.trim().slice(0, 500) : "";
    if (c.label !== undefined) c.label = String(c.label).trim().slice(0, 160);
    if (c.caption !== undefined) c.caption = String(c.caption).trim().slice(0, 240);
    if (c.lat !== undefined && !Number.isFinite(Number(c.lat))) delete c.lat;
    if (c.lon !== undefined && !Number.isFinite(Number(c.lon))) delete c.lon;
    return { content: c, errors: [] };
  },
  result(content = {}) {
    const c = asObject(content);
    return { content: c, errors: requireAnyPresent(c, ["run_id", "stdout", "stderr", "files", "message", "error"]) };
  },
  preview(content = {}) {
    const c = asObject(content);
    return { content: c, errors: [...requireString(c, "run_id", { nonEmpty: true }), ...requireString(c, "preview_url", { nonEmpty: true })] };
  },
  system_recovery(content = {}) { return normalizeSystemMessageContent(content); },
  system_fix(content = {}) { return normalizeSystemMessageContent(content); },
  text(content = {}) {
    const c = asObject(content);
    return { content: c, errors: requireString(c, "text", { nonEmpty: true }) };
  }
};

export function validateWidgetContent(type, content = {}, data = {}) {
  const schema = WIDGET_CONTENT_SCHEMAS[String(type || "")];
  if (!schema) return { valid: false, content: asObject(content), errors: [`No schema registered for widget type "${String(type || "")}"`] };
  const result = schema(content, data);
  return { valid: result.errors.length === 0, content: result.content, errors: result.errors };
}

export function hasWidgetContentSchema(type) {
  return typeof WIDGET_CONTENT_SCHEMAS[String(type || "")] === "function";
}

// Structure per widget type, in one place. This lived in three Sets inside
// decideWidgetRendering, and a type in none of them silently became "prose", scoring -30 -
// low enough that even an explicit request (+40) could not reach the threshold of 50. So a
// supported, renderable type was dropped without a trace. "what is a derivative" routes to
// a concept_visual carrying points and an equation, and it scored 10 and never appeared.
// A test asserts this map covers the registry, so a new widget type has to declare what it
// is rather than defaulting into invisibility.
export const WIDGET_STRUCTURE = {
  // Things the learner operates.
  timer: "interactive", pomodoro: "interactive", focus: "interactive", tasks: "interactive",
  task_queue: "interactive", location_globe: "interactive",
  file_workspace: "interactive", file_teach: "interactive", file_quiz: "interactive",
  file_answer: "interactive", file_mastery: "interactive", graph_widget: "interactive",
  concept_graph: "interactive", memory_inbox: "interactive",
  claim_verifier: "interactive", comparison_matrix: "interactive",
  permission_gate: "interactive", clarification: "interactive", code_review: "interactive",
  result: "interactive", preview: "interactive", formula_scratchpad: "interactive",
  // Things that answer by being looked at.
  metric_graph: "visual", weather: "visual", sci_dashboard: "visual",
  priority_focus: "visual", strict_plan: "visual", search_enhanced: "visual",
  web_search: "visual", tool_result: "visual", concept_visual: "visual",
  // Things that answer by being read down.
  study_result: "list", study_route: "list", deep_research: "list", input_history: "list",
  diagnostics: "list", startup_diagnostics: "list", system_fix: "list",
  system_recovery: "list", error_card: "list",
  quick_query: "list", schedule_review: "list",
  study_session_summary: "list", memory_candidate: "list", memory_saved: "list",
  sci_confirmation: "list", check_in: "list", task_added: "list", focus_started: "list",
  web_required: "list", weather_location_required: "list", weather_provider_missing: "list",
  // The deliberate prose fallback: a plain answer is a sentence, not a card.
  text: "prose",
};

export function scoreWidgetUtility(input = {}) {
  const structure = String(input.outputStructure || "prose");
  const dataSize = Math.max(0, Number(input.dataSize || 0));
  // An empty card is worse than a sentence: a "visual" type used to score 50 on structure
  // alone and render a shell with nothing in it. Explicit requests and interactive tools are
  // exempt -- asking to "open the graph" should still open an empty grapher to type into.
  if (input.contentEmpty && !input.userExplicitRequest && !input.interactionRequired) return 0;
  let score = 0;
  if (structure === "list" && dataSize >= 3) score += 30;
  if (structure === "table") score += 40;
  if (structure === "visual") score += 50;
  if (structure === "interactive") score += 60;
  if (structure === "scalar") score -= 20;
  if (structure === "prose") score -= 30;
  if (input.userExplicitRequest) score += 40;
  if (input.interactionRequired) score += 20;
  if (input.activeWidgetOfType) score -= 10;
  if (dataSize === 1 && structure !== "visual" && structure !== "interactive") score -= 20;
  return Math.max(0, Math.min(100, score));
}

const WEATHER_GLYPHS = [
  [/thunder|storm|lightning/i, "⛈"],
  [/snow|sleet|flurr|ice|freez/i, "❄"],
  [/rain|shower|drizzle/i, "☔"],
  [/fog|mist|haze/i, "☁"],
  [/overcast|cloud/i, "☁"],
  [/partly|partial|few/i, "⛅"],
  [/clear|sun|fair/i, "☀"],
];

export function weatherGlyph(description) {
  const text = String(description || "");
  for (const [pattern, glyph] of WEATHER_GLYPHS) if (pattern.test(text)) return glyph;
  return "○";
}

export function weatherPercent(value) {
  const match = String(value ?? "").match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : -1;
}

export function weatherDayLabel(value) {
  const text = String(value || "").trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(`${text}T12:00:00`) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) return text || "--";
  const today = new Date();
  const sameDay = parsed.toDateString() === today.toDateString();
  return sameDay ? "Today" : parsed.toLocaleDateString(undefined, { weekday: "short" });
}

export function isWidgetContentEmpty(content = {}) {
  const values = Object.values(content && typeof content === "object" ? content : {});
  if (!values.length) return true;
  return !values.some(value => {
    if (Array.isArray(value)) return value.length > 0;
    if (value && typeof value === "object") return Object.keys(value).length > 0;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value === "boolean") return true;
    return String(value ?? "").trim().length > 0;
  });
}

export function decideWidgetRendering(widget = {}, route = {}, widgetContext = {}) {
  const type = String(widget.type || "text");
  const content = widget.content && typeof widget.content === "object" ? widget.content : {};
  const arrays = Object.values(content).filter(Array.isArray);
  const dataSize = arrays.length ? Math.max(...arrays.map(items => items.length), 1) : Object.keys(content).length ? 1 : 0;
  const outputStructure = WIDGET_STRUCTURE[type] || "prose";
  const originalInput = String(route?.routeMetadata?.userInput || route?.originalInput || "");
  const userExplicitRequest = /\b(widget|graph|calendar|timer|quiz|dashboard|show|open|plot)\b/i.test(originalInput) || ["WIDGET_RENDER", "FILE_ACTION", "TASK_ACTION", "FOCUS_SESSION", "WEATHER_REQUEST", "WEB_REQUEST", "BROWSER_ACTION", "CODE_ACTION"].includes(route?.routeTarget);
  const visibleWidgets = Array.isArray(widgetContext?.widgets) ? widgetContext.widgets.filter(item => !item?.minimized) : [];
  const activeWidgetOfType = visibleWidgets.find(item => item?.type === type)?.id || null;
  const contentEmpty = isWidgetContentEmpty(content);
  const score = scoreWidgetUtility({ outputStructure, dataSize, userExplicitRequest, interactionRequired: outputStructure === "interactive", activeWidgetOfType, contentEmpty });
  return { score, action: score >= 50 ? (activeWidgetOfType ? "update" : "create") : "prose", outputStructure, dataSize, activeWidgetOfType, contentEmpty };
}

export class WidgetManager {
  constructor(app) {
    this.app = app;
    this.widgets = new Map();
    this.timers = new Map();
    this.dropZonesReady = false;
    this.activeWidgetId = null;
    this.lastClosedWidget = null;
    this.lifecycleEvidence = [];
  }

  create(data) {
    data = data && typeof data === "object" ? data : { type: "text", content: data };
    data.size = normalizeWidgetSize(data.size);
    this.ensureDropZones();
    const id = data.id || uid("widget");
    let type = data.type || "text";
    if (data.spec && type === "system_fix") data.content = data.spec;
    if (!isAllowedWidgetType(type)) {
      data = {
        type: "system_fix",
        title: "Card not available",
        preferred_zone: "right",
        content: {
          summary: "AATA does not have a card for this.",
          commands: [],
          notes: [`Type: ${type}`]
        }
      };
      type = data.type;
    }
    const validation = validateWidgetContent(type, data.content || {}, data);
    data.content = validation.content;
    if (!validation.valid) {
      console.warn(`[AATA] widget "${type}" content invalid`, validation.errors);
      data = {
        type: "system_fix",
        title: "Nothing to show",
        preferred_zone: data.preferred_zone || "right",
        content: {
          summary: `This ${cardLabel(type).toLowerCase()} card was missing information, so AATA did not show it.`,
          commands: [],
          notes: validation.errors.slice(0, 6)
        }
      };
      type = data.type;
    }
    data.updateKey = data.updateKey || data.content?.updateKey || defaultUpdateKey(type, data.content || {}, data.title);
    if (data.updateKey) {
      const keyed = [...this.widgets.values()].find(w => w.data?.updateKey === data.updateKey);
      if (keyed) {
        keyed.data = { ...keyed.data, ...data, id: keyed.id, pinned: Boolean(data.pinned || keyed.data.pinned) };
        keyed.data.content = data.content ?? keyed.data.content;
        keyed.data.title = data.title || keyed.data.title;
        this.nameCard(keyed);
        this.refresh(keyed.id);
        if (type === "graph_widget") this.initGraphWidget(keyed.id);
        if (type === "concept_visual") this.initConceptVisual(keyed.id);
        this.bringForward(keyed.id);
        this.recordLifecycle("update", keyed, { source: data.source || "system" });
        this.persistPinned();
        return keyed;
      }
    }
    const existing = this.findSingleton(type);
    if (existing && isSingleton(type)) {
      existing.data = { ...existing.data, ...data, id: existing.id, pinned: Boolean(data.pinned || existing.data.pinned) };
      existing.data.content = data.content ?? existing.data.content;
      existing.data.title = data.title || existing.data.title;
      this.nameCard(existing);
      this.refresh(existing.id);
      if (type === "graph_widget") this.initGraphWidget(existing.id);
      if (type === "concept_visual") this.initConceptVisual(existing.id);
      this.bringForward(existing.id);
      this.recordLifecycle("update", existing, { source: data.source || "system" });
      this.persistPinned();
      return existing;
    }
    const widget = document.createElement("div");
    widget.className = `widget-card widget-enter size-${data.size}${data.pinned ? " pinned" : ""}${data.minimized ? " minimized" : ""}`;
    widget.dataset.widgetId = id; widget.dataset.type = type;
    widget.setAttribute("role", "region");
    widget.setAttribute("aria-label", cardTitle(type, data));
    widget.tabIndex = 0;
    const pinned = Boolean(data.pinned);
    widget.draggable = false;
    const body = data.spec && type === "system_fix" ? renderWidgetSpec(data.spec) : this.renderBody({ ...data, id }, type);
    // Questions, confirmations and errors belong to the conversation, so they show inside the chat.
    const inline = INLINE_CARD_TYPES.has(type) && !pinned && Boolean(this.app.el.chatMessages);
    widget.classList.toggle("inline-card", inline);
    widget.innerHTML = `<div class="widget-header"><span class="card-icon">${iconMarkup(cardIcon(type, data))}</span><h3 class="widget-title">${esc(cardTitle(type, data))}</h3>${TIMER_TYPES.has(type)?`<b class="card-time" data-card-time></b>`:""}<button type="button" class="mini-action restore-button" data-action="minimize">Open</button><button type="button" class="control-dot" data-action="menu" aria-label="Card options" aria-expanded="false">${iconMarkup("more")}</button><button type="button" class="control-dot" data-action="close" aria-label="Close ${esc(cardTitle(type, data))}">${iconMarkup("x")}</button></div><div class="card-menu" hidden><button type="button" data-action="pin">${pinned ? "Unpin" : "Pin"}</button><button type="button" data-action="minimize" aria-expanded="${String(!data.minimized)}">Collapse</button><button type="button" data-action="smaller">Smaller</button><button type="button" data-action="bigger">Bigger</button><button type="button" class="side-option" data-action="move-left">Move left</button><button type="button" class="side-option" data-action="move-right">Move right</button></div><div class="widget-content">${body}</div>`;
    const compactDock = typeof window !== "undefined" && window.matchMedia?.("(max-width: 1200px)")?.matches;
    // New cards open on the right. The left side is only for cards the student moved there.
    const side = !compactDock && data.restored && data.preferred_zone === "left" ? "left" : "right";
    widget.dataset.side = side;
    const panel = side === "left" ? this.app.el.leftPanelBody : this.app.el.rightPanelBody;
    if (inline) {
      this.app.standby?.exit?.();
      this.app.el.chatMessages.appendChild(widget);
      this.app.scrollChat?.();
    } else {
      panel.querySelector(".panel-empty")?.remove();
      if (data.restored) panel.appendChild(widget); else panel.prepend(widget);
      panel.scrollTo?.({ top:0, left:0 });
    }
    const restored = Boolean(data.restored);
    delete data.restored;
    if (!restored) data.preferred_zone = side;
    const minimized = Boolean(data.minimized);
    const record = { id, type, side, data: { ...data, id, pinned, minimized }, element: widget, createdAt: Date.now(), temporary: !pinned, inline };
    this.widgets.set(id, record);
    if (minimized) widget.querySelector(".widget-content").style.display = "none";
    this.attach(widget, id);
    this.afterMount(record);
    if (!minimized) this.markActive(id);
    if (!inline && !restored) { document.body.classList.remove("cards-folded"); this.tidyPanel(id); }
    this.recordLifecycle("create", record, { source: data.source || "system" });
    this.persistPinned();
    this.app.updateWidgetCounts();
    return record;
  }

  // Two open cards are plenty beside a chat. When a third opens, the oldest one that is not pinned
  // and not a timer collapses to its title. Small screens show one card at a time, so none collapse.
  // Reports that one press makes again do not pile up: the oldest ones close.
  tidyPanel(newId) {
    if (typeof window === "undefined") return;
    const cards = [...this.widgets.values()].filter(record => !record.inline);
    const spare = cards
      .filter(record => record.id !== newId && !record.data?.pinned && !this.timers.has(record.id))
      .sort((a, b) => Number(a.lastActiveAt || a.createdAt || 0) - Number(b.lastActiveAt || b.createdAt || 0));
    if (!window.matchMedia?.("(max-width: 999px)")?.matches) {
      const oldest = spare.find(record => !record.data?.minimized);
      if (oldest && cards.filter(record => !record.data?.minimized).length > 2) this.toggleMinimize(oldest.id, true);
    }
    const reports = spare.filter(record => THROWAWAY_TYPES.has(record.type));
    const room = MAX_REPORTS - (THROWAWAY_TYPES.has(this.widgets.get(newId)?.type) ? 1 : 0);
    for (const record of reports.slice(0, Math.max(0, reports.length - room))) this.close(record.id);
  }

  // An open card that was given new content: its heading and its names for screen readers follow.
  nameCard(record) {
    const name = cardTitle(record.type, record.data), title = record.element?.querySelector?.(".widget-title");
    record.updatedAt = Date.now();
    if (title) title.textContent = name;
    record.element?.setAttribute?.("aria-label", name);
    record.element?.querySelector?.('.widget-header [data-action="close"]')?.setAttribute?.("aria-label", `Close ${name}`);
  }

  findSingleton(type) { return [...this.widgets.values()].find(w => w.type === type); }
  markActive(id) {
    const record = this.widgets.get(id);
    if (!record || record.data?.minimized) return null;
    this.activeWidgetId = id;
    record.lastActiveAt = Date.now();
    record.lastInteractedAt = record.lastActiveAt;
    for (const item of this.widgets.values()) item.element?.classList?.toggle("active-widget", item.id === id);
    this.renderTabs();
    return record;
  }
  getActiveRecord() {
    const active = this.activeWidgetId ? this.widgets.get(this.activeWidgetId) : null;
    if (active && !active.data?.minimized) return active;
    return [...this.widgets.values()]
      .filter(record => !record.data?.minimized)
      .sort((a, b) => Number(b.lastActiveAt || b.createdAt || 0) - Number(a.lastActiveAt || a.createdAt || 0))[0] || null;
  }
  findMatches(type, targetId = null) {
    if (targetId) {
      const record = this.widgets.get(targetId);
      if (!record) return [];
      if (["__all__", "__active__"].includes(type) || matchesWidgetControlType(record.type, type)) return [record];
      return [];
    }
    if (type === "__all__") return [...this.widgets.values()];
    if (type === "__active__") return [this.getActiveRecord()].filter(Boolean);
    return [...this.widgets.values()].filter(record => matchesWidgetControlType(record.type, type));
  }
  getContextSnapshot() {
    const ordered = [...this.widgets.values()].sort((a, b) => Number(b.lastActiveAt || b.createdAt || 0) - Number(a.lastActiveAt || a.createdAt || 0));
    const active = this.getActiveRecord();
    const allItems = ordered.map(record => ({
      id: record.id,
      type: record.type,
      title: record.data?.title || formatWidgetTitle(record.type),
      side: record.side,
      size: normalizeWidgetSize(record.data?.size),
      order: widgetOrder(record, this.app),
      minimized: Boolean(record.data?.minimized),
      pinned: Boolean(record.data?.pinned),
      active: record.id === active?.id,
      context: summarizeWidgetContext(record),
      createdAt: record.createdAt || 0,
      lastActiveAt: record.lastActiveAt || record.createdAt || 0
    }));
    const items = allItems.slice(0, 12);
    return {
      count: this.widgets.size,
      visibleCount: allItems.filter(item => !item.minimized).length,
      minimizedCount: allItems.filter(item => item.minimized).length,
      pinnedCount: allItems.filter(item => item.pinned).length,
      activeWidget: active ? allItems.find(item => item.id === active.id) || null : null,
      widgets: items,
      widgetIndex: allItems.slice(0, 64).map(item => ({
        id: item.id,
        type: item.type,
        side: item.side,
        size: item.size,
        order: item.order,
        minimized: item.minimized,
        pinned: item.pinned,
        active: item.active
      })),
      activeTimers: [...this.timers.entries()].map(([id, timer]) => ({ id, timerId:timer.timerId || null, type: timer.type || this.widgets.get(id)?.type || "timer", title: this.widgets.get(id)?.data?.title || timer.goal || "Timer", paused: Boolean(timer.paused), remaining: Number(timer.remaining || 0), startedAt: timer.startedAt || null })),
      lastClosedWidget: this.lastClosedWidget,
      lifecycleEvidence: this.lifecycleEvidence.slice(-30)
    };
  }
  recordLifecycle(action, record, details = {}) {
    if (!record) return null;
    const entry = {
      widgetId: record.id,
      type: record.type,
      action,
      timestamp: Date.now(),
      source: details.source || "user",
      triggerInput: details.triggerInput || "",
      stateSnapshot: {
        side: record.side,
        size: normalizeWidgetSize(record.data?.size),
        order: widgetOrder(record, this.app),
        minimized: Boolean(record.data?.minimized),
        pinned: Boolean(record.data?.pinned),
        active: this.activeWidgetId === record.id
      },
      details: details.details || null
    };
    this.lifecycleEvidence.push(entry);
    this.lifecycleEvidence = this.lifecycleEvidence.slice(-80);
    return entry;
  }
  bringForward(id) { const r=this.widgets.get(id); if(!r)return null; if(!r.inline)document.body.classList.remove("cards-folded"); this.toggleMinimize(id,false); this.markActive(id); r.element.scrollIntoView?.({behavior:calmScroll(),block:"nearest",inline:"start"}); r.element.classList.add("pulse-once"); setTimeout(()=>r.element.classList.remove("pulse-once"),700); if(!r.inline)this.tidyPanel(id); return r; }
  openSingleton(data) { const existing=this.findSingleton(data.type); if(existing){this.bringForward(existing.id); return existing;} return this.create(data); }

  renderBody(data, type) {
    if (type === "timer") return this.renderTimer(data);
    if (type === "pomodoro" || type === "focus") return this.renderPomodoro(data);
    if (type === "tasks") return this.renderTasks();
    if (type === "sci_dashboard") return this.renderSCIDashboard(data);
    if (type === "memory_inbox") return this.renderMemoryInbox(data);
    if (type === "file_workspace") return this.renderFileWorkspace(data);
    if (type === "file_teach") return this.renderFileTeach(data);
    if (type === "file_answer") return this.renderFileAnswer(data);
    if (type === "task_queue") return this.renderTaskQueue(data);
    if (type === "quick_query") return this.renderQuickQuery(data);
    if (type === "deep_research") return this.renderDeepResearch(data);
    if (type === "study_route") return this.renderStudyRoute(data);
    if (type === "study_result") return this.renderStudyResult(data);
    if (type === "sci_confirmation") return this.renderSCIConfirmation(data);
    if (type === "error_card") return this.renderErrorCard(data);
    if (type === "memory_candidate") return this.renderMemoryCandidate(data);
    if (type === "memory_saved") return this.renderMemorySaved(data);
    if (type === "input_history") return this.renderInputHistory(data);
    if (type === "strict_plan") return this.renderDayPlan(data);
    if (type === "priority_focus") return this.renderAnalysisCard(data);
    if (type === "file_quiz") return this.renderFileQuiz(data);
    if (type === "file_mastery") return this.renderFileMastery(data);
    if (type === "schedule_review") return this.renderScheduleReview(data);
    if (type === "concept_graph") return this.renderConceptGraph(data);
    if (type === "concept_visual") return this.renderConceptVisual(data);
    if (type === "graph_widget") return this.renderGraphWidget(data);
    if (type === "claim_verifier") return this.renderClaimVerifier(data);
    if (type === "comparison_matrix") return this.renderComparisonMatrix(data);
    if (type === "metric_graph") return this.renderMetricGraph(data);
    if (type === "check_in") return this.renderCheckIn(data);
    if (type === "task_added") return this.renderTaskAdded(data);
    if (type === "focus_started") return this.renderFocusStarted(data);
    if (type === "formula_scratchpad") return this.renderFormulaScratchpad(data);
    if (type === "study_session_summary") return this.renderStudySessionSummary(data);
    if (type === "diagnostics") return this.renderDiagnostics(data);
    if (type === "startup_diagnostics") return this.renderStartupDiagnostics(data);
    if (type === "clarification") return this.renderClarification(data);
    if (type === "web_required") return this.renderWebRequired(data);
    if (type === "weather_location_required") return this.renderWeatherLocationRequired(data);
    if (type === "weather_provider_missing") return this.renderWeatherProviderMissing(data);
    if (type === "weather") return this.renderWeather(data);
    if (type === "location_globe") return this.renderLocationGlobe(data);
    if (type === "web_search") return this.renderSearchEnhanced(data);
    if (type === "search_enhanced") return this.renderSearchEnhanced(data);
    if (type === "permission_gate") return this.renderPermissionGate(data);
    if (type === "tool_result") return this.renderToolResult(data);
    if (type === "code_review") return this.renderCodeReview(data);
    if (type === "result") return this.renderResult(data);
    if (type === "preview") return this.renderPreview(data);
    if (type === "system_recovery" || type === "system_fix") return this.renderSystemFix(data);
    return this.renderUnknown(data);
  }

  renderTimer(data) {
    const c=data.content||{}, seconds=Number(c.remaining_seconds ?? c.duration_seconds ?? 300);
    return `<div class="timer-shell">${timerRing(seconds)}<p class="timer-subtitle" data-timer-state></p>${timerButtons("Cancel")}</div>`;
  }
  renderPomodoro(data) {
    const c=data.content||{}, sec=Number(c.remaining_seconds ?? (Number(c.work_minutes||50)*60)), rounds=Number(c.rounds||4), current=Number(c.current_round||1);
    const isFocus=data.type==="focus";
    return `<div class="timer-shell">${timerRing(sec)}<p class="timer-subtitle"><span data-pomodoro-phase>${esc(timerPhaseLabel(c))}</span>${rounds>1?` · round <span data-pomodoro-round>${esc(current)}</span> of ${esc(rounds)}`:""}</p>${c.goal && !String(data.title||"").includes(c.goal)?`<p class="focus-goal">${esc(c.goal)}</p>`:""}${timerButtons(isFocus?"End session":"Cancel")}${isFocus?`<div class="focus-tasks" data-task-list="focus">${this.taskListHtml("focus")}</div><form class="quick-add" data-focus-note><input name="note" maxlength="500" aria-label="Quick note" placeholder="Jot something down"><button type="submit">Save note</button></form>`:""}</div>`;
  }

  // The student's tasks as a list to tick. Tasks are added and changed by telling AATA.
  renderTasks() { return `<div class="task-widget" data-task-list="all">${this.taskListHtml("all")}</div>`; }
  taskListHtml(kind="all") {
    const ranked=this.app.getRankedTasks?.() || [];
    if(kind==="focus")return ranked.slice(0,3).map(renderTask).join("");
    return this.renderTaskQueue({ content:{ tasks:[...ranked, ...(this.app.tasks?.tasks || []).filter(task=>task.status==="completed")] } });
  }
  renderTaskQueue(data) {
    const c=data.content||{}, tasks=c.tasks || this.app.tasks.tasks || [];
    const active=tasks.filter(t=>t.status==="active"), done=tasks.filter(t=>t.status==="completed");
    return `<div class="task-widget">${active.length?`<h4>${active.length} to do</h4>${active.map(renderTask).join("")}`:`<p class="muted">Nothing to do right now. Tell AATA what you have to do and it goes here.</p>`}${done.length?`<details><summary>Done (${done.length})</summary>${done.map(renderTask).join("")}</details>`:""}</div>`;
  }
  renderFormulaScratchpad(data) {
    const c=data.content||{}, latex=String(c.latex||"");
    const saved=[...new Set([...(c.history||[]),...this.savedFormulas()])].reverse();
    const buttons=list=>list.map(item=>`<button type="button" data-formula-history="${esc(item)}" title="${esc(item)}">${esc(item)}</button>`).join("");
    return `<div class="formula-widget"><label class="formula-label" for="formula-${esc(data.id||"")}">Type a formula. LaTeX works too.</label><textarea id="formula-${esc(data.id||"")}" class="area formula-input" data-formula-input spellcheck="false" placeholder="x^2/4 + sqrt(x)">${esc(latex)}</textarea><div class="formula-preview" data-formula-preview role="img" aria-label="Formula preview"></div><p class="formula-status" data-formula-status></p><div class="widget-actions"><button type="button" class="action-btn primary" data-formula-action="graph">Open graph</button><button type="button" class="action-btn secondary" data-formula-action="save" aria-label="Save this version" title="Save this version">Save</button><button type="button" class="action-btn secondary" data-formula-action="copy">Copy</button><button type="button" class="action-btn quiet" data-formula-action="clear">Clear</button></div>${saved.length?`<div class="formula-history"><h4>Saved versions</h4>${buttons(saved.slice(0,4))}</div>`:""}${saved.length>4?`<details class="formula-more"><summary>${saved.length-4} older</summary><div class="formula-history">${buttons(saved.slice(4))}</div></details>`:""}</div>`;
  }
  renderStudySessionSummary(data) {
    const c=data.content||{}, seconds=Number(c.plannedSeconds||0), count=seconds<60?seconds:Math.round(seconds/60), planned=`${count} ${seconds<60?"second":"minute"}${count===1?"":"s"} planned`, away=Math.round(Number(c.awaySeconds||0)/60), times=Number(c.interruptions||0);
    // Time away is only recorded while the student has that setting on, so zeros are not shown as facts.
    const tracked=times>0 || this.app.settings?.attentionTracking===true;
    const next=c.nextAction && c.nextAction!=="Choose the next useful step" ? String(c.nextAction) : "";
    return `<div class="system-card"><div class="card-title">${esc(c.title||"Study session")}</div><p>${planned}${tracked?` · away ${times} time${times===1?"":"s"}, ${away} minute${away===1?"":"s"}`:""}</p>${next?`<p><b>Next:</b> ${esc(next)}</p>`:""}<div class="widget-actions">${next?`<button type="button" class="action-btn primary" data-send="${esc(`start focus on ${next}`)}">Start on this</button>`:""}<button type="button" class="action-btn secondary" data-copy-text="${esc(`${c.title||"Study session"}: ${planned}.${tracked?` Away ${times} times.`:""}${next?` Next: ${next}`:""}`)}">Copy summary</button></div></div>`;
  }
  renderDiagnostics(data) { const c=data.content||{}; if(c.mode==="route_audit") return this.renderRouteAuditDiagnostics(data); return renderFacts(Object.entries(c)); }
  renderRouteAuditDiagnostics(data) {
    const c=data.content||{}, recent=c.recent||[], confidence=c.confidence||{}, intents=c.by_intent||[], targets=c.by_target||[], shadow=c.shadow||null;
    const chips=(items)=>`<div class="source-chip-row">${items.map(item=>`<span>${esc(item.label)} · ${esc(item.count)}</span>`).join("") || `<span>None yet</span>`}</div>`;
    return `<div class="system-card"><p class="muted">How AATA understood ${Number(c.total_routes)>1?`the last ${esc(c.total_routes)} messages`:"each message"} in this chat.</p>${renderFacts([["High score",confidence.high||0],["Medium score",confidence.medium||0],["Low score",confidence.low||0]])}${shadow?`<section><h4>Second check by the engine</h4>${renderFacts([["Compared",shadow.checked||0],["Agree",shadow.matched||0],["Disagree",shadow.differed||0],["Not compared",shadow.failed||0]])}</section>`:""}<section><h4>Recent messages</h4>${recent.length?recent.map(item=>`<details class="quiz-row"><summary>${esc(compactAuditInput(item.input))}</summary>${renderFacts([["Intent",item.intent||"unknown"],["Target",item.target||""],["Action",item.action||""],["Rule score",`${Math.round(Number(item.confidence || 0) * 100)}%`],...(item.backend?[["Second check",item.backend]]:[]),["Time",item.time||""]])}</details>`).join(""):`<p class="muted">No messages yet.</p>`}</section><section><h4>Most used intents</h4>${chips(intents)}</section><section><h4>Targets</h4>${chips(targets)}</section></div>`;
  }
  renderQuickQuery(data) { const c=data.content||{}; const answer=c.answer || c.response || c.shortAnswer || c.text || ""; return `<div class="system-card">${c.query?`<div class="card-title">${esc(c.query)}</div>`:""}<div class="card-body">${esc(answer || "No answer came back.")}</div><div class="aata-widget-footer"><button type="button" class="action-btn primary" data-follow-up="${esc(c.query || "")}">Ask more</button><button type="button" class="action-btn secondary" data-copy-text="${esc(answer)}">Copy</button></div></div>`; }
  renderDeepResearch(data) { const c=data.content||{}; const text=c.synthesis || ""; const sources=(c.sources||[]).slice(0,5); const findings=researchFindings(text); return `<div class="system-card"><div class="card-title">${esc(c.query)}</div>${findings.slice(0,4).map((f,i)=>`<section><h4>Finding ${i+1}</h4><p>${esc(f)}</p></section>`).join("")}<section><h4>Sources</h4><div class="source-chip-row">${sources.map(s=>{const url=safeUrl(s.url);const label=`[${s.sourceId}] ${s.title}${s.evidenceStatus==="search_snippet_only"?" · short preview only":""}`;return url?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`:`<span>${esc(label)}</span>`;}).join("") || `<span>None</span>`}</div></section><p class="muted">The AI wrote this from these articles. Open them to check it.${c.status?` ${esc(c.status)}`:""}</p><div class="aata-widget-footer"><button type="button" class="action-btn primary" data-follow-up="${esc(c.query || "")}">Ask more</button><button type="button" class="action-btn secondary" data-copy-text="${esc([text, sources.length?`Written by AI from:\n${sources.map(s=>`[${s.sourceId}] ${s.title} ${s.url||""}`.trim()).join("\n")}`:""].filter(Boolean).join("\n\n"))}">Copy</button></div></div>`; }
  renderStudyRoute(data) {
    const c=data.content||{}, next=(Array.isArray(c.next)?c.next:[c.next]).filter(Boolean), progress=Math.max(0,Math.min(100,Number(c.progress||0)));
    const goal=c.current || c.course || c.topic || "", now=c.current || "Start a focus block";
    // A plan for a file or a subject is named after it. Without one, the thing to do now is the headline.
    const named=Boolean(c.course) && c.course!==c.current;
    return `<div class="system-card">${named?`<div class="card-title">${esc(c.course)}</div>`:""}${progress?`<div class="study-progress" role="img" aria-label="${progress}% done"><i style="width:${progress}%"></i></div>`:""}${named?`<section><h4>Now</h4><p>${esc(now)}</p></section>`:`<section><div class="card-title">${esc(now)}</div>${c.detail?`<p>${esc(c.detail)}</p>`:""}</section>`}${next.length?`<section><h4>Then</h4><ol class="plain-steps">${next.map(x=>`<li>${esc(x)}</li>`).join("")}</ol></section>`:""}${(c.completed||[]).length?`<section><h4>Done</h4>${c.completed.map(x=>`<p>${esc(x)}</p>`).join("")}</section>`:""}<div class="aata-widget-footer">${c.fileId?`<button type="button" class="action-btn primary" data-file-action="quiz" data-file-id="${esc(c.fileId)}">Quiz me</button><button type="button" class="action-btn secondary" data-file-action="teach" data-file-id="${esc(c.fileId)}">Explain it</button>`:c.review?`<button type="button" class="action-btn primary" data-review-now>Start review</button><button type="button" class="action-btn secondary" data-send="show tasks">Open tasks</button>`:`<button type="button" class="action-btn primary" data-send="${esc(`start focus on ${goal}`)}">Start focus</button><button type="button" class="action-btn secondary" data-send="show tasks">Open tasks</button>`}</div></div>`;
  }
  renderStudyResult(data) {
    const c=data.content||{};
    const response=String(c.response||"").trim();
    const topic=c.topic || data.title || "this";
    const isFileStudy=String(c.subtype||"").startsWith("file_");
    const quizPrompt=isFileStudy ? `quiz me from this ${topic}` : `quiz me on ${topic}`;
    const planPrompt=isFileStudy ? `make a study plan for this ${topic}` : `make a 25 minute plan for ${topic}`;
    return `<div class="system-card"><div class="card-title">${esc(topic)}</div><p class="muted">The full answer is in the chat.</p><div class="aata-widget-footer"><button type="button" class="action-btn primary" data-send="${esc(quizPrompt)}">Quiz me</button><button type="button" class="action-btn secondary" data-send="${esc(planPrompt)}">Make a plan</button>${response?`<button type="button" class="action-btn secondary" data-copy-text="${esc(response)}">Copy</button>`:""}</div></div>`;
  }
  // No confidence figure here: the router's number is a per-category constant, not anything
  // measured about this request, and it stayed on screen even when the router had misrouted.
  renderSCIConfirmation(data) { const c=data.content||{}; if(c.editing)return this.renderPlanForm(c); return `<div class="system-card"><div class="card-title">${esc(c.question || `${c.actionLabel || "Do this"}?`)}</div>${c.detail?`<p>${esc(c.detail)}</p>`:""}${(c.lines||[]).map(line=>`<p>${esc(line)}</p>`).join("")}<div class="btn-row"><button type="button" class="action-btn ${DELETING_ACTIONS.has(c.route?.action?.kind)?"danger":"primary"}" data-sci-confirm="accept">Yes</button>${c.route?.action?.kind==="undo_last"?"":`<button type="button" class="action-btn secondary" data-sci-confirm="modify">Change</button>`}<button type="button" class="action-btn secondary" data-sci-confirm="dismiss">No</button></div></div>`; }
  // The same fields as in the calendar, one set for each thing. Nothing is saved until it is added.
  renderPlanForm(c) {
    const item=(plan,i)=>`<div class="plan-edit" data-plan-item="${i}"><label>Name<input name="title" required maxlength="200" value="${esc(plan.title)}"></label><div class="two"><label>Day<input name="date" type="date" value="${esc(plan.date)}"${plan.event?" required":""}></label><label>Time<input name="time" type="time" value="${esc(plan.time)}"></label></div>${plan.takes?`<p class="muted">Takes ${esc(plan.takes)}</p>`:""}</div>`;
    return `<form class="system-card" data-plan-form novalidate><div class="card-title">Change ${c.editing.length>1?"these":"this"}, then add</div>${c.editing.map(item).join("")}<p class="schedule-warning" role="alert" data-plan-problem></p><div class="btn-row"><button type="submit" class="action-btn primary">Add${c.editing.length>1?` ${c.editing.length}`:""}</button><button type="button" class="action-btn quiet" data-sci-confirm="keep">Cancel</button></div></form>`;
  }
  // What is in the fields now, or null when one of them cannot be used. The card then says which.
  readPlanForm(id) {
    const rec=this.widgets.get(id), items=rec?.data?.content?.editing || [], out=[];
    for(const [i,plan] of items.entries()){
      const box=rec.element.querySelector(`[data-plan-item="${i}"]`), field=name=>box?.querySelector(`[name="${name}"]`), value=name=>String(field(name)?.value || "").trim();
      const wrong=!value("title") ? ["title","Give it a name."] : field("date")?.validity?.badInput ? ["date","That day is not complete."] : field("time")?.validity?.badInput ? ["time","That time is not complete."]
        : plan.event && !value("date") ? ["date",`Pick a day for ${value("title")}.`] : !value("date") && value("time") ? ["date","A time needs a day too."] : null;
      if(wrong){ const note=rec.element.querySelector("[data-plan-problem]"); if(note)note.textContent=wrong[1]; field(wrong[0])?.focus?.(); return null; }
      out.push({ event:Boolean(plan.event), title:value("title"), date:value("date"), time:value("time"), ...(plan.minutes ? { minutes:plan.minutes } : {}) });
    }
    return out;
  }
  renderErrorCard(data) {
    const c=data.content||{}, actions=c.actions||[];
    const command=c.copyableCommand?`<div class="terminal-row"><code>${esc(c.copyableCommand)}</code><button type="button" class="copy-command-btn" data-copy-text="${esc(c.copyableCommand)}">Copy</button></div>`:"";
    return `<div class="system-card error-body" role="alert"><div class="card-title">${esc(c.message || "Something went wrong.")}</div>${c.next?`<p>${esc(c.next)}</p>`:""}${actions.length?`<div class="btn-row">${actions.map((a,i)=>`<button type="button" class="action-btn ${a==="work_offline"?"quiet":i===0?"primary":"secondary"}" data-error-action="${esc(a)}">${esc(errorActionLabel(a))}</button>`).join("")}</div>`:""}<details><summary>Details</summary>${command}${c.detail?`<p>${esc(c.detail)}</p>`:""}<small>${esc(c.code || "AATA_ERROR")}</small></details></div>`;
  }
  renderMemoryCandidate(data) { const c=data.content||{}, candidate=c.candidate||c, conflicts=candidate.conflicts||[], id=esc(candidate.id||""); return `<div class="system-card"><div class="card-title">${candidate.replaces?"Update your memory?":"Remember this?"}</div><blockquote>${esc(candidate.summary || candidate.text || candidate.title || "")}</blockquote>${conflicts.length?`<p class="muted">${candidate.replaces?"This replaces:":"This may not match what you saved before:"} ${conflicts.slice(0,3).map(item=>esc(item.summary||item.title)).join(", ")}</p>`:""}<div class="btn-row"><button type="button" class="action-btn primary" data-memory-candidate-action="accept" data-candidate-id="${id}">${candidate.replaces?"Replace":"Save"}</button><button type="button" class="action-btn secondary" data-memory-candidate-action="modify" data-candidate-id="${id}">Change</button><button type="button" class="action-btn quiet" data-memory-candidate-action="dismiss" data-candidate-id="${id}">Don't save</button></div></div>`; }
  renderMemorySaved(data) { const n=data.content?.node||{}; return `<p class="done-line">${iconMarkup("check")}<span>${esc(data.content?.words || "Saved to memory")}: <b>${esc(n.title || n.summary)}</b></span></p>`; }
  renderInputHistory(data) { const inputs=(data.content?.inputs||[]).filter(Boolean); return inputs.length?`<ol class="plain-steps">${inputs.map(x=>`<li>${esc(x)}</li>`).join("")}</ol>`:`<p class="muted">You have not sent anything in this chat yet.</p>`; }
  renderAnalysisCard(data) {
    const c=data.content||{}, stats=c.stats||[], actions=c.actions||[], plan=c.plan||[];
    return `<div class="system-card">${c.title && c.title!==data.title?`<div class="card-title">${esc(c.title)}</div>`:""}${c.reason?`<p>${esc(c.reason)}</p>`:""}${stats.length?renderFacts(stats.map(s=>[s.label,s.value])):""}${plan.length?`<div class="plan-list">${plan.map(p=>`<div><b>${esc(p.time)}</b><span>${esc(p.title)}</span></div>`).join("")}</div>`:""}${promptButtons(actions)}</div>`;
  }
  renderDayPlan(data) {
    const c=data.content||{}, list=(name,items)=>items?.length?`<p class="muted"><b>${name}:</b> ${esc(items.slice(0,4).join(", "))}${items.length>4?` and ${items.length-4} more`:""}</p>`:"";
    const row=p=>`<div class="${p.kind==="event"?"plan-event":""}"><b>${esc(p.time)}</b><span>${esc(p.title)}${p.note?`<small>${esc(p.note)}</small>`:""}</span></div>`;
    return `<div class="system-card">${c.reason?`<p>${esc(c.reason)}</p>`:""}${list("All day",c.allDay)}${(c.plan||[]).length?`<div class="plan-list day-plan">${c.plan.map(row).join("")}</div>`:""}${list("Can wait",c.waiting)}${promptButtons(c.actions||[])}</div>`;
  }
  renderConceptGraph(data) {
    const c=data.content||{}, actions=c.actions||[];
    // Plot the supplied equation for real. When there is nothing plottable, draw nothing at all.
    const plot=conceptEquationPath(c.equation);
    return `<div class="system-card"><div class="card-title">${esc(c.summary||c.concept||"")}</div>${plot?`<div class="derivative-graph"><svg viewBox="0 0 220 120" role="img" aria-label="Plot of ${esc(c.equation)}"><path class="curve" d="${esc(plot)}"/></svg></div>`:""}${c.equation?`<code class="equation">${esc(c.equation)}</code>`:""}${promptButtons(actions)}</div>`;
  }
  renderConceptVisual(data) {
    const c=data.content||{};
    const bodies={
      timeline:()=>renderVisualTimeline(c.events),
      sequence:()=>renderVisualSequence(c.steps),
      vectors:()=>renderVisualVectors(c.vectors),
      motion:()=>renderVisualMotion(c.motion, data.id),
      structure3d:()=>renderVisualStructure3d(data.id)
    };
    const body=bodies[c.variant]?.() || `<p class="muted">There is nothing to draw.</p>`;
    return `<div class="system-card concept-visual">${c.title && c.title!==data.title?`<div class="card-title">${esc(c.title)}</div>`:""}${c.subtitle?`<p class="muted">${esc(c.subtitle)}</p>`:""}${body}</div>`;
  }
  renderFileQuiz(data) {
    const c=data.content||{}, qs=c.questions||[], actions=c.actions||[];
    const checked=qs.filter(isQuizChecked).length;
    const shown=quizIndex(c), result=qs.length && checked===qs.length ? quizResult(qs) : null;
    const words={correct:"Correct",partial:"Partly right",weak:"Needs work"};
    // The right idea is the answer from the notes. A right answer has nothing missing, so it shows none.
    const idea=q=>["partial","weak"].includes(q.status) ? String(q.answer||"").length<=300 ? q.answer : q.correction || q.answer : "";
    const quote=q=>q.source && q.source!==q.answer ? `<p class="muted">In your notes: ${esc(q.source)}</p>` : "";
    // "Mitosis" above "What is it called when a cell divides?" gives the answer away, so it waits until the answer is checked.
    const wordsOf=text=>String(text||"").toLowerCase().match(/[a-z]{4,}/g)||[];
    const heading=q=>{ const asked=wordsOf(q.question), answer=wordsOf(q.answer); return !isQuizChecked(q) && wordsOf(q.topic).some(word=>answer.includes(word) && !asked.includes(word)) ? "" : q.topic||"General"; };
    const place=q=>[heading(q)&&esc(heading(q)), q.citation&&`<small>${esc(q.citation)}</small>`].filter(Boolean).join(" \u00b7 ");
    const question=(q,i)=>`<section class="quiz-check-card ${esc(q.status||"unanswered")}" data-quiz-question="${i}" ${i===shown?"":"hidden"}><h4>${place(q)}</h4><p class="quiz-question">${esc(q.question)}</p><textarea class="area quiz-answer-area${q.type==="blank"?" one-word":""}" data-quiz-answer="${esc(q.id)}" aria-label="Your answer to question ${i+1}" placeholder="${q.type==="blank"?"The missing word.":"Answer from memory first."}">${esc(q.userAnswer||"")}</textarea><div class="btn-row"><button type="button" class="action-btn primary" data-quiz-verify="${esc(q.id)}">Check answer</button>${isQuizChecked(q)?`<span class="quiz-score ${esc(q.status)}">${esc(words[q.status]||q.status)}</span>`:""}</div>${q.roughCheck?`<p class="quiz-feedback" role="status"><b>Rough check only:</b> ${esc(q.roughCheck)}</p>`:""}${isQuizChecked(q)&&q.markedBy==="ai"?`<p class="muted">The AI marked this.${result?"":" Check it against your notes."}</p>`:""}${q.checkProblem?`<p class="quiz-feedback" role="alert"><b>Not checked:</b> ${esc(q.checkProblem)}</p>`:""}${q.feedback?`<p class="quiz-feedback">${esc(q.feedback)}</p>`:""}${idea(q)?`<p class="quiz-feedback"><b>The right idea:</b> ${esc(idea(q))}</p>${quote(q)}`:""}${q.status==="correct"?`<details><summary>Expected answer</summary><p>${esc(q.answer||"")}</p>${quote(q)}</details>`:""}</section>`;
    // Who wrote and who marked: fill-in-the-blank questions and exact answers need no AI, so they get no such line.
    const wrote=qs.filter(q=>q.type==="short_answer").length, caution=result ? quizCaution(qs) : "";
    const from=c.fileName?`<p class="muted">${wrote && !result?`The AI wrote ${wrote<qs.length?"some of these":"these"} questions from`:"From"} ${esc(c.fileName)}${wrote && !result?".":""}</p>`:"";
    if(c.writing)return `<div class="system-card file-quiz-card"><p role="status">Writing questions from your notes. This can take a minute, and you can keep using AATA.</p>${from}<div class="btn-row"><button type="button" class="action-btn secondary" data-quiz-start-now>Start now with fill in the blank</button></div></div>`;
    return `<div class="system-card file-quiz-card">${c.note?`<p class="muted" role="status">${esc(c.note)}</p>`:""}${result?`<div class="quiz-result" role="status"><p class="card-title">${esc(result.text)}</p>${caution?`<p class="muted">${esc(caution)}</p>`:""}${qs.some(q=>q.retried)?`<p class="muted">This counts the ones you tried again.</p>`:""}${result.missed?`<div class="btn-row"><button type="button" class="action-btn secondary" data-quiz-retry>Try the missed ${result.missed===1?"one":result.missed} again</button></div>`:""}</div>`:""}${qs.length?`<div class="quiz-nav"><button type="button" class="mini-action" data-quiz-step="-1" ${shown===0?"disabled":""}>Previous</button><span><b>Question <i data-quiz-position>${shown+1}</i> of ${qs.length}</b><small>${checked} answered</small></span><button type="button" class="mini-action" data-quiz-step="1" ${shown>=qs.length-1?"disabled":""}>Next</button></div>${qs.map(question).join("")}`:`<p class="muted">AATA could not make questions from this file.</p>`}${from}<div class="aata-widget-footer">${qs.length&&c.canRenew?`<button type="button" class="action-btn secondary" data-quiz-renew>New questions</button>`:""}${actions.map(a=>`<button type="button" class="action-btn secondary" data-send="${esc(a.prompt||"")}">${esc(a.label||"Open")}</button>`).join("")}</div></div>`;
  }
  renderFileAnswer(data) {
    const c=data.content||{}, citations=c.citations||[];
    return `<div class="system-card">${c.query?`<div class="card-title">${esc(c.query)}</div>`:""}<div class="card-body">${esc(c.response||"")}</div>${citations.length?`<section><h4>Where it is in the file</h4>${citations.map(item=>`<details class="quiz-row"><summary>${esc(item.label||"Section")}</summary><p>${esc(item.snippet||"")}</p></details>`).join("")}</section>`:""}<p class="muted">${esc([c.fileName||"Uploaded file",c.scopeLabel].filter(Boolean).join(" · "))}</p><div class="aata-widget-footer"><button type="button" class="action-btn primary" data-file-action="quiz" data-file-id="${esc(c.fileId)}">Quiz me</button><button type="button" class="action-btn secondary" data-file-action="teach" data-file-id="${esc(c.fileId)}">Explain it</button></div></div>`;
  }
  renderFileMastery(data) {
    const c=data.content||{}, stats=c.stats||[], schedule=c.reviewSchedule||[];
    const body=stats.length || schedule.length
      ? `${stats.length?renderFacts(stats.map(s=>[s.label,[s.value,s.delta].filter(x=>x!==undefined&&x!=="").join(" ")])):""}${schedule.length?`<section><h4>Review</h4><div class="plan-list">${schedule.map(item=>`<div><b>${item.due?"Now":esc(formatReviewDue(item.dueAt))}</b><span>${esc(item.topic)} · last score ${Math.round(Number(item.score)||0)}%</span></div>`).join("")}</div></section>`:`<p class="muted">Take a quiz on this file and your topics show up here.</p>`}`
      : `<p>Nothing to show yet. Take a quiz on this file to start.</p>`;
    return `<div class="system-card"><div class="card-title">${esc(c.fileName||"Your file")}</div>${body}${c.aiMarked?`<p class="muted">The AI marked some of these answers, so a score can be wrong.</p>`:""}${promptButtons(c.actions||[])}</div>`;
  }
  renderScheduleReview(data) {
    const c = data.content || {};
    const events = c.events || [];
    const pending = events.filter(e => e.status === "pending");
    const added = events.filter(e => e.status === "added").length;
    const withTerm = events.find(e => e.termStart);
    const termLine = withTerm ? `<p class="muted">Term: ${esc(formatDate(withTerm.termStart))}${withTerm.termEnd ? ` to ${esc(formatDate(withTerm.termEnd))}` : ""}</p>` : "";
    const body = events.length
      ? `<p>Check each class before you add it. AATA can misread a picture.</p>${events.map(e => this.renderScheduleCandidate(e, c.fileId)).join("")}`
      : `<p>AATA found no classes in this picture. Try a clearer picture, or add classes yourself in the calendar.</p>`;
    const footer = pending.length
      ? `<div class="aata-widget-footer"><button type="button" class="action-btn primary" data-schedule-review-action="add-all" data-file-id="${esc(c.fileId || "")}">Add all (${pending.length})</button><button type="button" class="action-btn quiet" data-schedule-review-action="reject-all" data-file-id="${esc(c.fileId || "")}">Skip all</button></div>`
      : added ? `<p class="muted">${added} class${added === 1 ? "" : "es"} added to your calendar.</p>` : "";
    return `<div class="system-card schedule-review-card">${termLine}${body}${footer}</div>`;
  }
  renderScheduleCandidate(e, fileId) {
    const days = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
    const dayLabels = { MO: "Mon", TU: "Tue", WE: "Wed", TH: "Thu", FR: "Fri", SA: "Sat", SU: "Sun" };
    const unsure = Number(e.confidence ?? 1) < 0.6, off = e.status !== "pending" ? "disabled" : "";
    const field = (name, label, placeholder) => `<label><span>${label}</span><input data-schedule-field="${name}" data-candidate-id="${esc(e.id)}" value="${esc(e[name])}" placeholder="${placeholder}" ${off}></label>`;
    const actions = e.status === "pending"
      ? `<button type="button" class="action-btn secondary" data-schedule-review-action="add" data-candidate-id="${esc(e.id)}" data-file-id="${esc(fileId || "")}">Add to calendar</button><button type="button" class="action-btn quiet" data-schedule-review-action="reject" data-candidate-id="${esc(e.id)}" data-file-id="${esc(fileId || "")}">Skip</button>`
      : `<span class="muted">${e.status === "added" ? "Added" : "Skipped"}</span>`;
    return `<div class="schedule-candidate ${esc(e.status)}" data-schedule-row="${esc(e.id)}">
      ${field("title", "Class", "Class name")}
      <div class="schedule-day-chips" role="group" aria-label="Days">${days.map(d => `<button type="button" class="chip-btn ${e.days.includes(d) ? "active" : ""}" aria-pressed="${e.days.includes(d)}" data-schedule-day-toggle data-candidate-id="${esc(e.id)}" data-day="${d}" ${off}>${dayLabels[d]}</button>`).join("")}</div>
      <div class="schedule-field-row">${field("startTime", "Starts", "08:30")}${field("endTime", "Ends", "09:20")}${field("room", "Room", "")}${field("teacher", "Teacher", "")}</div>
      ${unsure ? `<p class="schedule-warning">AATA is not sure it read this one correctly.</p>` : ""}
      ${e.warnings.length ? `<p class="schedule-warning">${esc(e.warnings.join(", "))}</p>` : ""}
      <div class="btn-row">${actions}</div>
    </div>`;
  }
  renderGraphWidget(data) {
    const c=data.content||{}, expressions=normalizeGraphExpressions(c.expressions || c.expression || c.expr);
    // A blank row to type in, instead of made-up example curves.
    if(!expressions.length)expressions.push(...normalizeGraphExpressions([{text:""}]));
    c.expressions = expressions;
    c.graphState = c.graphState || { viewX:[-8,8], viewY:[-5,5] };
    c.graphState.nextId = Math.max(Number(c.graphState.nextId)||1, ...expressions.map(e=>(Number(e.id)||0)+1));
    return `<div class="graph-widget-shell"><div class="graph-canvas-wrap"><canvas data-graph-canvas role="img" aria-label="Graph"></canvas><div class="graph-zoom"><button type="button" data-graph-zoom="0.7" aria-label="Zoom in">${iconMarkup("plus")}</button><button type="button" data-graph-zoom="1.4" aria-label="Zoom out">${iconMarkup("minus")}</button><button type="button" data-graph-reset>Reset</button></div></div><div class="graph-expr-list">${expressions.map((e,i)=>`<div class="graph-expr-row" data-graph-row="${esc(e.id)}"><button type="button" data-graph-toggle="${esc(e.id)}" style="--swatch:${esc(e.color)}" class="${e.visible===false?"off":""}" aria-pressed="${e.visible!==false}" aria-label="Show equation ${i+1}"></button><span aria-hidden="true">y =</span><input data-graph-expr="${esc(e.id)}" value="${esc(e.text)}" aria-label="Equation ${i+1}" placeholder="x^2" spellcheck="false" autocapitalize="off"><button type="button" data-graph-remove="${esc(e.id)}" aria-label="Remove equation ${i+1}">${iconMarkup("x")}</button><small role="status">${esc(e.error||"")}</small></div>`).join("")}</div><button type="button" class="mini-action" data-graph-preset="">Add equation</button><h4>Examples</h4><div class="graph-presets">${["sin(x)","x^2","1/x","tan(x)","exp(x)","ln(x)","sqrt(x)","x^3 - 3*x"].map(p=>`<button type="button" data-graph-preset="${esc(p)}">${esc(p)}</button>`).join("")}</div></div>`;
  }
  renderClaimVerifier(data) {
    const c=data.content||{}, evidence=c.evidence||[], checked=c.verdict && c.verdict!=="needs evidence";
    return `<div class="system-card"><blockquote>${esc(c.claim||c.query||"Claim")}</blockquote><p><b>${checked?`Result: ${esc(c.verdict)}`:"Not checked yet"}</b></p>${evidence.map(ev=>`<section><p>${esc(ev.text||ev.summary||ev)}</p>${ev.source?`<small>${esc(ev.source)}</small>`:""}</section>`).join("")}${promptButtons(c.actions||[])}</div>`;
  }
  renderComparisonMatrix(data) {
    const c=data.content||{}, columns=c.columns||[], rows=c.rows||[];
    return `<div class="system-card">${rows.length?`<div class="comparison-scroll"><table class="comparison-table"><thead><tr><th scope="col"></th>${columns.map(col=>`<th scope="col">${esc(col)}</th>`).join("")}</tr></thead><tbody>${rows.map(row=>`<tr><th scope="row">${esc(row.label||row.dimension||"")}</th>${columns.map(col=>`<td>${esc(row[col] ?? row.values?.[col] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`:""}${c.footer?`<p class="muted">${esc(c.footer)}</p>`:""}${promptButtons(c.actions||[])}</div>`;
  }
  renderMetricGraph(data) {
    const c=data.content||{};
    return `<div class="system-card metric-card">${c.headline!==undefined && c.headline!==""?`<p class="metric-summary"><b>${esc(c.headline)}</b> ${esc(c.subhead||"")}</p>`:""}${renderMetricBody(c)}${(c.stats||[]).length?renderFacts(c.stats.slice(0,3).map(s=>[sentenceCase(s.label),s.value])):""}${c.footer?`<p class="muted">${esc(c.footer)}</p>`:""}</div>`;
  }
  renderCheckIn(data) {
    const c = data.content || {};
    const options = Array.isArray(c.options) ? c.options.filter(option => option && option.label) : [];
    // One-tap answers first, free text second: a check-in should be answerable without typing.
    return `<div class="system-card">
      <div class="card-title">${esc(c.prompt || "How is this going?")}</div>
      ${c.goalSnapshot ? `<p class="muted">${esc(c.goalSnapshot)}</p>` : ""}
      ${options.length ? `<div class="btn-row">${options.map(option =>
        `<button type="button" class="chip-btn" data-checkin-choice="${esc(option.value || option.label)}">${esc(option.label)}</button>`
      ).join("")}</div>` : ""}
      <textarea class="area checkin-area" data-checkin-input aria-label="Your update" placeholder="${esc(options.length ? "Add more if you want" : "Write a quick update")}"></textarea>
      <div class="btn-row"><button type="button" class="action-btn primary" data-checkin-action="save">Save</button><button type="button" class="action-btn quiet" data-checkin-action="dismiss">Skip</button></div>
    </div>`;
  }
  // The line follows the task: moved, finished or removed later, it says so, and only open work can be started.
  renderTaskAdded(data) {
    const given=data.content?.task||{}, list=this.app?.tasks?.tasks, now=Array.isArray(list) ? list.find(task=>task.id===given.id) : given, t=now || given;
    const gone=!now || ["deleted","archived"].includes(now.status), done=!gone && now.status==="completed";
    return `<p class="done-line">${iconMarkup("check")}<span>${gone?"Removed":done?"Done":"Added task"}: <b>${esc(t.title || "Task")}</b>${!gone && !done && t.dueDate?`, due ${esc(formatDate(t.dueDate))}${t.dueTime?` at ${esc(formatClock(t.dueTime))}`:""}`:""}${!gone && !done && data.content?.takes?`, takes ${esc(minuteWords(Number(t.estimatedMinutes)||0) || data.content.takes)}`:""}</span>${gone || done?"":`<button type="button" class="mini-action" data-task-focus="${esc(t.id || "")}">Start focus</button>`}</p>`;
  }
  renderFocusStarted(data) { const c=data.content||{}; return `<p class="done-line">${iconMarkup("check")}<span>Focus started: <b>${esc(c.goal || c.title || "Focus session")}</b>${c.work_minutes?`, ${esc(c.work_minutes)} minutes`:""}</span></p>`; }
  renderSCIDashboard(data) {
    const c=data.content||{}, s=c.snapshot||{}, tasks=c.rankedTasks||[], waiting=Number(c.memoryCandidates || 0);
    const facts=[["Goal",s.currentGoal],["Next task",s.nextTask?.title],["Due soon",s.urgentDeadline?.title],["Topic to review",s.weakTopic?.topic],["Memories to review",waiting||""]].filter(([,v])=>v);
    return `<div class="system-card">${facts.length?renderFacts(facts):`<p>Nothing here yet. Add a task, start a focus session or upload something to study.</p>`}${tasks.length?`<section><h4>Your tasks, most important first</h4><ol class="plain-steps">${tasks.map(t=>`<li>${esc(t.title)}</li>`).join("")}</ol></section>`:""}<div class="aata-widget-footer"><button type="button" class="action-btn secondary" data-sci-dashboard-action="refresh">Refresh</button><button type="button" class="action-btn secondary" data-sci-dashboard-action="memory">Memories to review</button></div></div>`;
  }
  renderMemoryInbox(data) { const items=data.content?.candidates||[]; return items.length?`<div class="system-card">${items.map(item=>`<section><p><b>${esc(item.title || "Memory")}</b></p>${item.summary && item.summary!==item.title?`<p>${esc(item.summary)}</p>`:""}<div class="btn-row"><button type="button" class="action-btn secondary" data-memory-candidate-action="accept" data-candidate-id="${esc(item.id)}">Save</button><button type="button" class="action-btn secondary" data-memory-candidate-action="modify" data-candidate-id="${esc(item.id)}">Change</button><button type="button" class="action-btn quiet" data-memory-candidate-action="dismiss" data-candidate-id="${esc(item.id)}">Don't save</button></div></section>`).join("")}</div>`:`<p class="muted">No memories are waiting for you.</p>`; }
  renderFileWorkspace(data) {
    const c=data.content||{}, id=esc(c.fileId);
    const fold=(title,items,open=false)=>items.length?`<details ${open?"open":""}><summary>${title} (${items.length})</summary>${items.join("")}</details>`:"";
    const pair=(name,text)=>`<div class="fact-row"><b>${esc(name)}</b><span>${esc(text||"")}</span></div>`;
    const line=text=>`<p>${esc(text)}</p>`;
    const meta=[fileKind(c.fileType,c.fileName), c.canTeach?`${c.readMinutes||1} min read`:"AATA cannot read the text"].join(" · ");
    return `<div class="system-card file-workspace"><p class="muted">${esc(meta)}</p>${c.extractionWarning?`<p class="schedule-warning">${esc(c.extractionWarning)}</p>`:""}${!c.canTeach&&c.recoveryCommand?`<div class="terminal-row"><code>${esc(c.recoveryCommand)}</code><button type="button" class="copy-command-btn" data-copy-text="${esc(c.recoveryCommand)}">Copy</button></div>`:""}${c.canTeach
      ? `<div class="btn-row"><button type="button" class="action-btn primary" data-file-action="teach" data-file-id="${id}">Explain it</button><button type="button" class="action-btn secondary" data-file-action="quiz" data-file-id="${id}">Quiz me</button><button type="button" class="action-btn secondary" data-file-action="plan" data-file-id="${id}">Study plan</button></div><section><h4>Summary</h4><p>${esc(c.summary || "No summary yet.")}</p></section>${fold("Deadlines",(c.deadlines||[]).map(d=>pair(d.label,d.context)))}${fold("Key ideas",(c.concepts||[]).slice(0,7).map(x=>pair(x.term,x.definition)))}${fold("Be ready to explain",(c.likelyTestPoints||[]).map(line))}${fold("Practice questions",(c.quiz||[]).slice(0,6).map(q=>`<details class="quiz-row"><summary>${esc(q.question)}</summary><p>${esc(q.answer||"")}</p></details>`))}${fold("Study steps",(c.studyPlan||[]).map(line))}${fold("Say it from memory",(c.activeRecall||[]).map(line))}${fold("Topics that need work",(c.weakTopicFlags||[]).map(line))}${fold("Suggested tasks",(c.generatedTasks||[]).map(t=>`<div class="generated-task"><span>${esc(t.title)}</span><button type="button" class="mini-action" data-file-task-add data-file-id="${id}" data-file-task-id="${esc(t.id)}" ${t.status==="accepted"?"disabled":""}>${t.status==="accepted"?"Added":"Add"}</button></div>`))}`
      : `<div class="btn-row"><button type="button" class="action-btn primary" data-error-action="upload_different">Upload a different file</button></div>`}</div>`;
  }
  renderFileTeach(data) {
    const c=data.content||{}, sections=c.sections||[], citations=c.citations||[], active=c.activeSection||sections[0]?.id;
    const current=sections.find(s=>s.id===active) || sections[0] || {};
    return `<div class="system-card">${sections.length?`<div class="teach-tabs" role="group" aria-label="Parts">${sections.map(s=>`<button type="button" class="${s.id===current.id?"active":""}" aria-pressed="${s.id===current.id}" data-teach-tab="${esc(s.id)}">${esc(s.title||s.id)}</button>`).join("")}</div><section class="teach-section"><h4>${esc(current.title || "Section")}</h4>${String(current.body||"").split(/\n+/).filter(Boolean).map(line=>`<p>${esc(line)}</p>`).join("") || `<p class="muted">Nothing here.</p>`}${(current.prompts||[]).map(p=>`<p>${esc(p)}</p>`).join("")}</section>`:""}${citations.length?`<section><h4>Where it is in the file</h4>${citations.map(item=>`<details class="quiz-row"><summary>${esc(item.label||"Section")}</summary><p>${esc(item.snippet||"")}</p></details>`).join("")}</section>`:""}${(c.weakTopics||[]).length?`<section><h4>Topics that need work</h4><div class="source-chip-row">${c.weakTopics.map(x=>`<span>${esc(x)}</span>`).join("")}</div></section>`:""}<div class="aata-widget-footer"><button type="button" class="action-btn primary" data-file-action="quiz" data-file-id="${esc(c.fileId)}">Quiz me</button><button type="button" class="action-btn secondary" data-file-action="plan" data-file-id="${esc(c.fileId)}">Study plan</button></div></div>`;
  }
  renderStartupDiagnostics(data) {
    const c=data.content||{}, issues=c.issues||[], statuses=c.statuses||{};
    const rows=[
      ["AATA page", statuses.frontend?.status],
      ["AATA engine", statuses.backend],
      ["Saving to disk", statuses.backendStorage],
      ["Your saved data", statuses.data],
      ["AI engine (Ollama)", statuses.ollama],
      ["SAGE", statuses.sage],
      ["VERA", statuses.vera],
      ["Web for your next message", statuses.web],
      ["Browser storage", statuses.storage?.status],
      ["Cards", statuses.widgets],
      ["Study helper", statuses.sci]
    ];
    return `<div class="system-card"><div class="card-title">${issues.length?`${issues.length} thing${issues.length===1?"":"s"} to fix`:"Everything AATA needs is working."}</div>${issues.map((issue,i)=>`<section class="diagnostic-item ${esc(issue.severity||"")}"><h4>${esc(issue.title)}</h4><p>${esc(issue.body)}</p>${(issue.commands||[]).length?`<details><summary>Show the command</summary>${issue.commands.map((cmd,j)=>`<div class="terminal-row"><code>${esc(cmd.value || cmd)}</code><button type="button" class="copy-command-btn" data-copy-command data-issue-index="${i}" data-command-index="${j}">Copy</button></div>`).join("")}</details>`:""}</section>`).join("")}<details><summary>All checks</summary><dl class="facts">${rows.map(([k,v])=>`<dt>${esc(k)}</dt><dd class="${statusClass(v)}">${esc(statusWords(v))}</dd>`).join("")}</dl></details><div class="btn-row"><button type="button" class="action-btn ${issues.length?"primary":"secondary"}" data-startup-recheck>Check again</button></div>${c.checkedAt?`<p class="muted">Checked at ${esc(c.checkedAt)}</p>`:""}</div>`;
  }
  renderClarification(data) { const c=data.content||{}, options=c.options||[]; return `<div class="system-card" role="group" aria-label="Question from AATA"><div class="card-title">${esc(c.question || "What should AATA do?")}</div><div class="btn-row">${options.map((o,i)=>`<button type="button" class="action-btn secondary" data-clarification-index="${i}">${esc(o.label || o.prompt || "Option")}</button>`).join("")}<button type="button" class="action-btn quiet" data-clarification-index="-1">Cancel</button></div></div>`; }
  renderWebRequired(data) { const c=data.content||{}; return `<div class="system-card"><div class="card-title">This needs the internet.</div><p>${esc(c.destination || "AATA will look this up on Wikipedia. Only your search words are sent.")}</p><div class="btn-row"><button type="button" class="action-btn primary" data-web-required-action="enable">Use web once</button><button type="button" class="action-btn secondary" data-web-required-action="cancel">Not now</button></div></div>`; }
  renderWeatherLocationRequired() { return `<div class="system-card"><div class="card-title">Weather for which place?</div><p>The place name goes to Open-Meteo, a weather website.</p><div class="quick-add"><input data-weather-location-input aria-label="Place" placeholder="Chicago"><button type="button" class="action-btn primary" data-weather-action="location">Get weather</button><button type="button" class="action-btn quiet" data-weather-action="cancel">Cancel</button></div></div>`; }
  renderWeatherProviderMissing() { return `<div class="system-card"><div class="card-title">AATA could not get the weather.</div><p>Check the place name and your internet connection, then ask again.</p><div class="btn-row"><button type="button" class="action-btn secondary" data-weather-action="cancel">Close</button></div></div>`; }
  renderWeather(data) {
    const c = weatherIn(data.content || {}, this.app.settings?.weatherUnits), current = c.current || {}, forecast = Array.isArray(c.forecast) ? c.forecast : [];
    const glyph = weatherGlyph(current.description);
    const wet = forecast.filter(day => weatherPercent(day.precipitation) >= 40);
    // Precipitation is fetched by the backend but was previously dropped by this renderer,
    // so the single most decision-relevant number never reached the card.
    const rainNote = wet.length
      ? `${wet.length === 1 ? weatherDayLabel(wet[0].date) : `${wet.length} of the next ${forecast.length} days`} likely wet`
      : forecast.length ? "No wet day in the forecast" : "";
    return `<div class="system-card weather-card">
      <div class="weather-now">
        <span class="weather-glyph" aria-hidden="true">${esc(glyph)}</span>
        <strong>${esc(current.temperature ?? "--")}</strong>
        <div><b>${esc(c.location || "Unknown place")}</b><span>${esc(current.description || "Current conditions")}</span></div>
      </div>
      ${renderFacts([["Feels like", current.feelsLike || "--"], ["Humidity", current.humidity || "--"], ["Wind", current.wind || "--"]])}
      ${rainNote ? `<p class="weather-note">${esc(rainNote)}.</p>` : ""}
      ${forecast.length ? `<div class="weather-forecast">${forecast.map(day => {
        const pop = weatherPercent(day.precipitation);
        return `<div class="${pop >= 40 ? "wet" : ""}">
          <b>${esc(weatherDayLabel(day.date))}</b>
          <span aria-hidden="true">${esc(weatherGlyph(day.summary))}</span>
          <small>${esc(day.high || "--")} / ${esc(day.low || "--")}</small>
          ${pop >= 0 ? `<em class="weather-pop" style="--pop:${Math.max(0, Math.min(100, pop))}%"><span class="visually-hidden">Rain </span>${esc(day.precipitation)}</em>` : ""}
        </div>`;
      }).join("")}</div>` : ""}
      ${c.location ? `<div class="btn-row"><button type="button" class="action-btn secondary" data-weather-action="globe">Show on globe</button></div>` : ""}
      <p class="muted">${esc([`From ${c.source || "an unknown source"}`, c.fetchedAt ? `${c.cached ? "saved copy from" : "at"} ${c.fetchedAt}` : ""].filter(Boolean).join(", "))}</p>
    </div>`;
  }
  renderLocationGlobe(data) {
    const c=data.content||{}, location=c.label||c.location||"";
    return `<div class="location-globe-shell"><div class="location-globe-stage" data-globe-stage role="img" aria-label="${esc(location ? `Globe focused on ${location}` : "Interactive world globe")}"></div><p class="location-globe-meta" data-globe-status role="status">${esc(c.caption||"")}</p><div class="quick-add"><input data-globe-input value="${esc(c.location||"")}" placeholder="Find a place" aria-label="Find a place on the globe"><button type="button" data-globe-action="locate">Find</button><button type="button" class="quiet" data-globe-action="reset">Reset</button></div></div>`;
  }
  renderSearchEnhanced(data) {
    const c=data.content||{}, results=c.results||[];
    const rows=results.map(r=>{const url=safeUrl(r.url); if(!url)return""; return `<div class="search-result"><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(r.title||url)}</a><small>${esc(safeHost(url))}</small><p>${esc(r.snippet||"")}</p><div class="btn-row"><button type="button" class="mini-action" data-send="${esc(`teach me from ${url}`)}">Explain it</button><button type="button" class="mini-action" data-send="${esc(`quiz me on ${url}`)}">Quiz me</button></div></div>`;}).join("");
    return `<div class="system-card">${c.query?`<div class="card-title">${esc(c.query)}</div>`:""}${c.note?`<p>${esc(c.note)}</p>`:""}${rows || `<p>No results. Try fewer or different words.</p>`}${c.plan?`<details><summary>What AATA looked up</summary><pre class="code-block">${esc(JSON.stringify(c.plan,null,2))}</pre></details>`:""}<div class="aata-widget-footer"><button type="button" class="action-btn secondary" data-follow-up="${esc(c.query || "")}">Change the words</button>${results.length?`<button type="button" class="action-btn secondary" data-copy-text="${esc(results.map(r=>`${r.title || ""} ${r.url || ""}`).join("\n"))}">Copy links</button>`:""}</div></div>`;
  }
  renderPermissionGate(data) {
    const c=data.content||{}, actions=c.actions||[];
    const title=c.site?c.actionLabel:({browser_read:"Let AATA read this page?",research:"Let AATA read Wikipedia articles about this?",weather:"Let AATA check the weather online?",code_preview:"Let AATA open this preview?",code_run:"Let AATA run this code?"})[c.toolMode] || "Let AATA look this up on Wikipedia?";
    return `<div class="system-card"><div class="card-title">${esc(title)}</div>${c.query?`<p class="muted">${esc(c.query)}</p>`:""}<p>${esc(c.site?c.reason:"Nothing has been opened or run yet.")}</p><div class="btn-row">${actions.map(a=>`<button type="button" class="action-btn ${a===actions.find(x=>x.value!=="block")?"primary":"secondary"}" data-permission-action="${esc(a.value || "")}">${a.value==="block"?"Don't allow":esc(a.label||a.value||"Choose")}</button>`).join("")}</div></div>`;
  }
  renderToolResult(data) {
    const c=data.content??{};
    if(typeof c.text!=="string")return `<div class="system-card"><pre class="code-block">${esc(typeof c==="string"?c:JSON.stringify(c,null,2))}</pre></div>`;
    const url=safeUrl(c.url);
    return `<div class="system-card">${c.title?`<div class="card-title">${esc(c.title)}</div>`:""}${url?`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a>`:""}${c.license?`<p class="muted">${esc(c.license)}</p>`:""}<div class="page-text">${esc(c.text)}</div></div>`;
  }
  renderCodeReview(data) { const c=data.content||{}, files=c.files||[], task={files,entry:c.entry,language:c.language};
    // Running Python is off unless the owner of this computer turned it on, so there is no Run button to press in vain.
    const runOff=this.app.pythonRunOff && (String(c.language||"").toLowerCase()==="python" || /\.py$/i.test(c.entry||files[0]?.name||""));
    const buttons=`${runOff?"":`<button type="button" class="action-btn primary" data-run-code="${esc(JSON.stringify(task))}">Run</button>`}<button type="button" class="action-btn ${runOff?"primary":"secondary"}" data-copy-text="${esc(files.map(f=>f.content).join("\n\n"))}">Copy code</button>`;
    return `<div class="system-card"><p>${esc(runOff?"Running Python is turned off in AATA. You can copy this code and run it yourself.":c.message||"Read this code before you run it.")}</p>${files.map(f=>`<section><h4>${esc(f.name)}</h4><textarea class="area code-area" readonly aria-label="${esc(f.name)}">${esc(f.content)}</textarea></section>`).join("")}<div class="btn-row">${buttons}</div></div>`;
  }
  renderResult(data) { const c=data.content||{}; const shown=c.stdout||c.stderr; return `<div class="system-card">${c.run_status?`<p><b>${esc(sentenceCase(c.run_status))}</b></p>`:""}${c.stdout?`<pre class="code-block">${esc(c.stdout)}</pre>`:""}${c.stderr?`<pre class="code-block error">${esc(c.stderr)}</pre>`:""}<details ${shown?"":"open"}><summary>Details</summary><pre class="code-block">${esc(JSON.stringify(c,null,2))}</pre></details></div>`; }
  renderPreview(data) { const url=safeUrl(data.content?.preview_url); return url?`<iframe class="preview-frame" src="${esc(url)}" sandbox="allow-scripts" referrerpolicy="no-referrer" title="AATA preview"></iframe>`:this.renderResult(data); }
  renderSystemFix(data) { const c=data.content||{}; return `<div class="system-card"><p>${esc(c.summary||"")}</p>${(c.commands||[]).map(cmd=>`<div class="terminal-row"><code>${esc(cmd)}</code><button type="button" class="copy-command-btn" data-copy-text="${esc(cmd)}">Copy</button></div>`).join("")}${(c.notes||[]).map(n=>`<p class="muted">${esc(n)}</p>`).join("")}</div>`; }
  renderUnknown(data) { return `<pre class="code-block">${esc(typeof data.content === "string" ? data.content : JSON.stringify(data.content ?? data, null, 2))}</pre>`; }

  attach(widget, id) {
    const header = widget.querySelector(".widget-header");
    if (header) header.draggable = true;
    widget.addEventListener("click", async e => {
      this.markActive(id);
      const action=e.target.closest("[data-action]")?.dataset.action;
      this.recordLifecycle("interact", this.widgets.get(id), { details: { control: action || "content" } });
      if(action==="close") this.timerGoing(id) ? this.stopTimers([id]) : this.close(id, true);
      // On a small screen the cards share one row, so folding one away folds the row and gives the chat its room.
      const small=globalThis.window?.matchMedia?.("(max-width: 999px)")?.matches, rec=this.widgets.get(id);
      if(action==="minimize" && small && rec && !rec.inline && !rec.data?.minimized) this.foldPanel(true);
      else if(action==="minimize" || (!action && e.target.closest(".widget-header") && this.widgets.get(id)?.data?.minimized)) this.toggleMinimize(id);
      if(action==="menu") this.toggleCardMenu(id);
      if(action==="pin") this.togglePin(id);
      if(action==="move-left") this.moveWidget(id, "left");
      if(action==="move-right") this.moveWidget(id, "right");
      if(action==="smaller" || action==="bigger"){
        // The menu stays open with everything in the same place, so a second press is the same button again.
        const size=this.nextSize(id, action==="bigger" ? 1 : -1); if(size) this.resizeWidget(id,size);
        this.markMenu(id);
        const pressed=widget.querySelector(`.card-menu [data-action="${action}"]`);
        if(pressed?.disabled) widget.querySelector('[data-action="menu"]')?.focus({ preventScroll:true });
      } else if(action && !["menu","close"].includes(action)){ this.toggleCardMenu(id, false); if(e.target.closest(".card-menu")) widget.querySelector('[data-action="menu"]')?.focus({ preventScroll:true }); }
      const t=e.target.closest("[data-timer-action]")?.dataset.timerAction; if(t) this.timerAction(id,t);
      const sel=e.target.closest("[data-calendar-select]")?.dataset.calendarSelect; if(sel) this.calendarSelect(id, sel);
      const task=e.target.closest("[data-task-toggle]")?.dataset.taskToggle; if(task) this.app.toggleTask(task);
      const formulaAction=e.target.closest("[data-formula-action]")?.dataset.formulaAction; if(formulaAction) await this.formulaAction(id,formulaAction);
      const formulaHistory=e.target.closest("[data-formula-history]")?.dataset.formulaHistory; if(formulaHistory !== undefined) this.restoreFormula(id,formulaHistory);
      const webRequired=e.target.closest("[data-web-required-action]")?.dataset.webRequiredAction; if(webRequired==="enable") await this.enableWebRetry(id); if(webRequired==="cancel") this.declineWeb(id);
      const weatherAction=e.target.closest("[data-weather-action]")?.dataset.weatherAction; if(weatherAction) await this.weatherAction(id, weatherAction, widget);
      const globeAction=e.target.closest("[data-globe-action]")?.dataset.globeAction; if(globeAction) this.globeAction(id, globeAction, widget);
      const checkinChoice=e.target.closest("[data-checkin-choice]")?.dataset.checkinChoice; if(checkinChoice) this.checkInAction(id, "choice", widget, checkinChoice);
      const checkinAction=e.target.closest("[data-checkin-action]")?.dataset.checkinAction; if(checkinAction) this.checkInAction(id, checkinAction, widget);
      const clarify=e.target.closest("[data-clarification-index]")?.dataset.clarificationIndex; if(clarify !== undefined) this.clarificationAction(id, Number(clarify));
      const copy=e.target.closest("[data-copy-command]"); if(copy) await this.copyDiagnosticCommand(id, Number(copy.dataset.issueIndex), Number(copy.dataset.commandIndex), copy);
      const copyText=e.target.closest("[data-copy-text]"); if(copyText) await this.copyText(copyText.dataset.copyText || "", copyText);
      const follow=e.target.closest("[data-follow-up]"); if(follow) this.followUp(follow.dataset.followUp || "");
      const send=e.target.closest("[data-send]")?.dataset.send; if(send) await this.app.submitPrompt(send);
      const quizStep=e.target.closest("[data-quiz-step]"); if(quizStep) this.stepQuiz(id, Number(quizStep.dataset.quizStep));
      const permission=e.target.closest("[data-permission-action]")?.dataset.permissionAction; if(permission) await this.app.handlePermissionDecision(id, permission);
      const taskFocus=e.target.closest("[data-task-focus]")?.dataset.taskFocus; if(taskFocus) this.startTaskFocus(taskFocus);
      const sci=e.target.closest("[data-sci-confirm]")?.dataset.sciConfirm; if(sci==="accept") await this.app.confirmSCIAction(id); if(sci==="modify") this.app.modifySCIAction(id); if(sci==="keep") this.app.keepSCIAction(id); if(sci==="dismiss") this.app.dismissSCIAction?.(id);
      const sciDash=e.target.closest("[data-sci-dashboard-action]")?.dataset.sciDashboardAction; if(sciDash==="refresh") this.app.renderSCIDashboard(true); if(sciDash==="memory") this.app.renderMemoryInbox(true);
      const mem=e.target.closest("[data-memory-candidate-action]"); if(mem) await this.memoryCandidateAction(mem.dataset.memoryCandidateAction, mem.dataset.candidateId, id);
      const motionAction=e.target.closest("[data-motion-action]")?.dataset.motionAction; if(motionAction==="replay"){ const motion=this.widgets.get(id)?.data?.content?.motion; if(motion)this.playMotion(this.widgets.get(id), motion); }
      const scheduleDay=e.target.closest("[data-schedule-day-toggle]"); if(scheduleDay) this.scheduleDayToggle(id, scheduleDay.dataset.candidateId, scheduleDay.dataset.day);
      const scheduleAction=e.target.closest("[data-schedule-review-action]"); if(scheduleAction) await this.scheduleReviewAction(id, scheduleAction.dataset.scheduleReviewAction, scheduleAction.dataset.candidateId);
      const fileAction=e.target.closest("[data-file-action]"); if(fileAction) this.fileWorkspaceAction(fileAction.dataset.fileAction, fileAction.dataset.fileId);
      const fileTask=e.target.closest("[data-file-task-add]"); if(fileTask) await this.app.addFileWorkspaceTask(fileTask.dataset.fileId, fileTask.dataset.fileTaskId);
      if(e.target.closest("[data-quiz-start-now]")) await this.app.startQuizWithoutAI?.(id);
      if(e.target.closest("[data-quiz-renew]")){ const quiz=this.widgets.get(id)?.data?.content; if(quiz) await this.app.renderFileDiagnosticQuiz?.(quiz.mode,quiz.fileId,quiz.scope||null,{ fresh:true }); }
      if(e.target.closest("[data-review-now]")) await this.app.reviewWeakTopics();
      if(e.target.closest("[data-quiz-retry]")) await this.retryMissed(id);
      const quizVerify=e.target.closest("[data-quiz-verify]")?.dataset.quizVerify; if(quizVerify) await this.verifyQuizAnswer(id, quizVerify);
      const teachTab=e.target.closest("[data-teach-tab]")?.dataset.teachTab; if(teachTab) this.switchTeachTab(id, teachTab);
      const errorAction=e.target.closest("[data-error-action]")?.dataset.errorAction; if(errorAction) await this.errorAction(id, errorAction);
      if(e.target.closest("[data-startup-recheck]")) await this.app.runStartupDiagnostics({ silentReady:false });
      const run=e.target.closest("[data-run-code]"); if(run) { try { await this.app.runCode(JSON.parse(run.dataset.runCode)); } catch { this.app.toast("Invalid code task.","error"); } }
    });
    widget.addEventListener("submit", e => { if (e.target.matches?.("[data-plan-form]")) { e.preventDefault(); void this.app.confirmSCIAction(id); } });
    widget.addEventListener("keydown", e => {
      if (e.key === "Escape" && widget.querySelector(".card-menu:not([hidden])")) { e.stopPropagation(); this.toggleCardMenu(id, false); widget.querySelector('[data-action="menu"]')?.focus(); return; }
      // Enter checks a quiz answer, like Enter sends a message. Shift+Enter makes a new line.
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.target.matches?.("[data-quiz-answer]")) { e.preventDefault(); void this.verifyQuizAnswer(id, e.target.dataset.quizAnswer); return; }
      if (e.key !== "Enter" || e.target.tagName !== "INPUT") return;
      const add = e.target.closest(".quick-add")?.querySelector("button");
      if (add && !e.target.matches("[data-globe-input]")) { e.preventDefault(); add.click(); }
    });
    header?.addEventListener("dragstart", e => {
      if (e.target.closest("button,input,textarea,select,a")) { e.preventDefault(); return; }
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/aata-widget-id", id);
      widget.classList.add("dragging");
    });
    header?.addEventListener("dragend", () => {
      widget.classList.remove("dragging");
      this.clearDropState();
    });
  }

  ensureDropZones() {
    if (this.dropZonesReady || !this.app.el.leftPanelBody || !this.app.el.rightPanelBody) return;
    for (const [side, panel] of [["left", this.app.el.leftPanelBody], ["right", this.app.el.rightPanelBody]]) {
      panel.dataset.widgetSide = side;
      panel.addEventListener("dragover", e => {
        const id = e.dataTransfer?.types?.includes("text/aata-widget-id");
        if (!id) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        panel.classList.add("drop-active");
      });
      panel.addEventListener("dragleave", e => {
        if (!panel.contains(e.relatedTarget)) panel.classList.remove("drop-active");
      });
      panel.addEventListener("drop", e => {
        const id = e.dataTransfer?.getData("text/aata-widget-id");
        if (!id) return;
        e.preventDefault();
        const target = e.target.closest(".widget-card");
        const beforeId = this.dropBeforeId(target, id, e.clientY);
        this.moveWidget(id, side, beforeId);
        this.clearDropState();
      });
    }
    this.dropZonesReady = true;
  }

  dropBeforeId(target, draggedId, clientY) {
    if (!target || target.dataset.widgetId === draggedId) return null;
    const rect = target.getBoundingClientRect();
    return clientY < rect.top + rect.height / 2 ? target.dataset.widgetId : target.nextElementSibling?.dataset?.widgetId || null;
  }

  clearDropState() {
    this.app.el.leftPanelBody?.classList.remove("drop-active");
    this.app.el.rightPanelBody?.classList.remove("drop-active");
  }

  afterMount(record) {
    if (["timer","pomodoro","focus"].includes(record.type)) this.startTimer(record.id, record.data);
    if (record.type === "graph_widget") this.initGraphWidget(record.id);
    if (record.type === "concept_visual") this.initConceptVisual(record.id);
    if (record.type === "location_globe") this.initLocationGlobe(record.id);
    if (record.type === "formula_scratchpad") this.initFormulaScratchpad(record.id);
    record.element.querySelector("[data-focus-note]")?.addEventListener("submit",async event=>{
      event.preventDefault();
      const input=event.target.elements.note, text=input.value.trim(); if(!text)return;
      const saved=await this.app.addNote(text,`${record.data?.content?.goal || "Focus"} notes`);
      if(saved?.status==="saved")input.value="";
    });
  }

  initFormulaScratchpad(id){
    const record=this.widgets.get(id), input=record?.element?.querySelector("[data-formula-input]");
    if(!record || !input)return;
    const render=()=>{
      record.data.content=record.data.content||{};
      record.data.content.latex=input.value;
      const preview=record.element.querySelector("[data-formula-preview]"), status=record.element.querySelector("[data-formula-status]");
      if(!preview)return;
      if(!input.value.trim()){
        preview.textContent="Your formula shows here.";
        preview.classList.add("empty");
        if(status)status.textContent="";
      }else if(window.katex?.render){
        preview.classList.remove("empty");
        try{
          const show=(text,throwOnError)=>window.katex.render(text,preview,{displayMode:true,throwOnError,strict:false,trust:false});
          // The box keeps what was typed. Only the preview is made from plain typing, and if that fails it shows the text itself.
          try{ show(plainToLatex(input.value),true); }catch{ show(input.value,false); }
          if(status)status.textContent="";
        }catch(error){
          preview.textContent=input.value;
          if(status)status.textContent=error?.message || "This formula could not be shown.";
        }
      }else{
        preview.textContent=input.value;
        if(status)status.textContent="The formula viewer did not load. Your text is kept.";
      }
      this.persistPinned();
    };
    // What is typed is kept too, so closing the card or the page does not lose it.
    input.addEventListener("input",()=>{ render(); safeStorageSet(FORMULA_DRAFT_KEY,input.value); });
    render();
  }

  // Saved formulas, oldest first. They live beside the cards, so closing a card never loses one. They
  // are read again before every change, because AATA can be open in two tabs.
  savedFormulas(){
    const saved=readStoredList(SAVED_FORMULAS_KEY);
    return saved.filter(item=>typeof item==="string" && item.trim());
  }
  saveFormula(value){ return safeStorageSet(SAVED_FORMULAS_KEY,JSON.stringify([...this.savedFormulas().filter(item=>item!==value),value])); }
  formulaDraft(){ try{ return localStorage.getItem(FORMULA_DRAFT_KEY) || ""; }catch{ return ""; } }

  // An older version kept saved formulas inside a card that pinned itself. This moves them out, before
  // anything is written over that card. If they cannot be saved, the card stays exactly as it was.
  moveOldFormulas(){
    const stored=this.storedCards(), legacy=readStoredList("AATA_PinnedWidgets_v2");
    const old=[...legacy,...stored].filter(card=>card?.type==="formula_scratchpad" && Array.isArray(card.content?.history));
    if(!old.length)return true;
    const items=old.flatMap(card=>card.content.history).filter(item=>typeof item==="string" && item.trim());
    if(items.length && !safeStorageSet(SAVED_FORMULAS_KEY,JSON.stringify([...new Set([...items,...this.savedFormulas()])])))return false;
    const draft=old.map(card=>String(card.content.latex||"")).filter(text=>text.trim()).pop();
    if(draft && !this.formulaDraft().trim() && !safeStorageSet(FORMULA_DRAFT_KEY,draft))return false;
    if(legacy.some(card=>card?.type==="formula_scratchpad"))safeStorageSet("AATA_PinnedWidgets_v2",JSON.stringify(legacy.filter(card=>card?.type!=="formula_scratchpad")));
    return true;
  }
  storedCards(){
    try{
      const stored=this.app.storage?.getWidgets?.() || null;
      return Array.isArray(stored)?stored:Array.isArray(stored?.widgets)?stored.widgets:[];
    }catch{ return []; }
  }

  async formulaAction(id,action){
    const record=this.widgets.get(id), input=record?.element?.querySelector("[data-formula-input]");
    if(!record || !input)return;
    const value=input.value.trim();
    if(action==="copy"){await this.copyText(value,record.element.querySelector("[data-formula-action='copy']"));return;}
    if(action==="clear"){
      input.value="";
      input.dispatchEvent(new Event("input",{bubbles:true}));
      input.focus();
      return;
    }
    if(action==="save"){
      if(!value){this.app.toast?.("Type a formula first.","error");return;}
      if(!this.saveFormula(value)){this.app.toast?.("This could not be saved. Your browser's storage is full or blocked.","error");return;}
      this.refresh(id);
      return;
    }
    if(action==="graph"){
      const expression=latexToGraphExpression(value);
      if(!expression){this.app.toast?.("Type a formula that uses x first.","error");return;}
      this.app.openGraphWidget?.(expression);
    }
  }

  restoreFormula(id,value){
    const record=this.widgets.get(id), input=record?.element?.querySelector("[data-formula-input]");
    if(!record || !input)return;
    input.value=String(value||"");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    input.focus();
  }

  refresh(id) { const rec=this.widgets.get(id); if(!rec)return; this.destroyWidgetRuntime(rec); rec.element.querySelector(".widget-content").innerHTML=rec.data?.spec&&rec.type==="system_fix"?renderWidgetSpec(rec.data.spec):this.renderBody(rec.data, rec.type); if(rec.type==="location_globe")this.initLocationGlobe(id); if(rec.type==="formula_scratchpad")this.initFormulaScratchpad(id); if(rec.type==="concept_visual")this.initConceptVisual(id); }
  rerenderGraph(id){ const rec=this.widgets.get(id); if(!rec)return; rec.element.querySelector(".widget-content").innerHTML=this.renderBody(rec.data, rec.type); this.initGraphWidget(id); this.persistPinned(); }

  initGraphWidget(id){
    const rec=this.widgets.get(id); if(!rec)return;
    const root=rec.element, canvas=root.querySelector("[data-graph-canvas]");
    if(!canvas)return;
    const c=rec.data.content=rec.data.content||{};
    c.expressions=normalizeGraphExpressions(c.expressions);
    c.graphState=c.graphState||{viewX:[-8,8],viewY:[-5,5],nextId:4};
    let dragging=false,last=null;
    const draw=()=>drawGraphCanvas(canvas,c);
    const resize=()=>{ const rect=canvas.getBoundingClientRect(); const dpr=Math.max(1,window.devicePixelRatio||1); canvas.width=Math.max(260,Math.floor(rect.width*dpr)); canvas.height=Math.max(220,Math.floor(rect.height*dpr)); draw(); };
    requestAnimationFrame(resize);
    root.querySelector("[data-graph-reset]")?.addEventListener("click",()=>{c.graphState.viewX=[-8,8];c.graphState.viewY=[-5,5];resize();});
    root.querySelectorAll("[data-graph-expr]").forEach(input=>input.addEventListener("input",()=>{
      const expr=c.expressions.find(e=>String(e.id)===String(input.dataset.graphExpr)); if(!expr)return;
      expr.text=input.value; expr.error=validateGraphExpr(expr.text); const row=input.closest(".graph-expr-row"); const small=row?.querySelector("small"); if(small)small.textContent=expr.error||""; draw(); this.persistPinned();
    }));
    root.querySelectorAll("[data-graph-toggle]").forEach(btn=>btn.addEventListener("click",()=>{ const expr=c.expressions.find(e=>String(e.id)===String(btn.dataset.graphToggle)); if(!expr)return; expr.visible=!expr.visible; this.rerenderGraph(id); }));
    root.querySelectorAll("[data-graph-remove]").forEach(btn=>btn.addEventListener("click",()=>{ c.expressions=c.expressions.filter(e=>String(e.id)!==String(btn.dataset.graphRemove)); this.rerenderGraph(id); }));
    root.querySelectorAll("[data-graph-preset]").forEach(btn=>btn.addEventListener("click",()=>{ const text=btn.dataset.graphPreset, blank=c.expressions.find(e=>!e.text); if(blank)blank.text=text; else{ const next=Number(c.graphState.nextId||1); c.expressions.push({id:next,text,color:graphSeriesStyle(c.expressions.length).color,visible:true}); c.graphState.nextId=next+1; } this.rerenderGraph(id); if(!text)[...root.querySelectorAll("[data-graph-expr]")].find(input=>!input.value)?.focus(); }));
    canvas.addEventListener("pointerdown",e=>{ dragging=true; last={x:e.clientX,y:e.clientY}; canvas.setPointerCapture?.(e.pointerId); });
    canvas.addEventListener("pointermove",e=>{ if(!dragging||!last)return; const rect=canvas.getBoundingClientRect(), s=c.graphState; const dx=-(e.clientX-last.x)/rect.width*(s.viewX[1]-s.viewX[0]); const dy=(e.clientY-last.y)/rect.height*(s.viewY[1]-s.viewY[0]); s.viewX=[s.viewX[0]+dx,s.viewX[1]+dx]; s.viewY=[s.viewY[0]+dy,s.viewY[1]+dy]; last={x:e.clientX,y:e.clientY}; draw(); });
    canvas.addEventListener("pointerup",()=>{dragging=false; last=null; this.persistPinned();});
    canvas.addEventListener("pointerleave",()=>{dragging=false; last=null;});
    canvas.addEventListener("wheel",e=>{ e.preventDefault(); const rect=canvas.getBoundingClientRect(), s=c.graphState; const factor=e.deltaY>0?1.12:.88; const wx=s.viewX[0]+((e.clientX-rect.left)/rect.width)*(s.viewX[1]-s.viewX[0]); const wy=s.viewY[0]+((rect.height-(e.clientY-rect.top))/rect.height)*(s.viewY[1]-s.viewY[0]); s.viewX=[wx+(s.viewX[0]-wx)*factor,wx+(s.viewX[1]-wx)*factor]; s.viewY=[wy+(s.viewY[0]-wy)*factor,wy+(s.viewY[1]-wy)*factor]; draw(); this.persistPinned(); },{passive:false});
    root.querySelectorAll("[data-graph-zoom]").forEach(btn=>btn.addEventListener("click",()=>{ const s=c.graphState, factor=Number(btn.dataset.graphZoom); for(const axis of ["viewX","viewY"]){ const mid=(s[axis][0]+s[axis][1])/2, half=(s[axis][1]-s[axis][0])/2*factor; s[axis]=[mid-half,mid+half]; } draw(); this.persistPinned(); }));
    window.addEventListener("resize", resize, { once:true });
  }

  initLocationGlobe(id){
    const rec=this.widgets.get(id); if(!rec)return;
    const stage=rec.element.querySelector("[data-globe-stage]");
    if(!stage || typeof window.AATAGlobe!=="function"){
      const status=rec.element.querySelector("[data-globe-status]");
      if(status)status.textContent="The globe did not load.";
      return;
    }
    const content=rec.data.content||{};
    const globe=new window.AATAGlobe(stage,{autoIdle:!content.location,holdMs:0,idlePeriodMs:52000});
    rec.runtime={...(rec.runtime||{}),globe};
    const input=rec.element.querySelector("[data-globe-input]");
    input?.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();this.globeAction(id,"locate",rec.element);}});
    if(content.location)requestAnimationFrame(()=>this.focusLocationGlobe(id,content.location,content));
  }

  focusLocationGlobe(id,location,options={}){
    const rec=this.widgets.get(id), globe=rec?.runtime?.globe;
    const query=String(location||"").trim();
    if(!rec||!globe||!query)return false;
    const resolved=window.AATAGlobe?.resolvePlace?.(query);
    const ok=resolved ? globe.focus({...resolved,label:options.label||resolved.label||query,caption:options.caption||"",holdMs:0}) : false;
    const status=rec.element.querySelector("[data-globe-status]");
    if(ok){
      rec.data.content={...(rec.data.content||{}),location:query,label:options.label||resolved.label||query,resolvedType:resolved.type||"place"};
      rec.data.title=options.label||resolved.label||query;
      const title=rec.element.querySelector(".widget-title"); if(title)title.textContent=rec.data.title;
      if(status)status.textContent=options.caption||"";
      const stage=rec.element.querySelector("[data-globe-stage]"); if(stage)stage.setAttribute("aria-label",`Globe focused on ${rec.data.content.label}`);
      this.persistPinned();
    }else if(status)status.textContent=`AATA could not find ${query}. Try a city, state or country.`;
    return ok;
  }

  checkInAction(id, action, widget, choice = ""){
    // These buttons previously had no handler at all, so answering a check-in did nothing.
    const rec=this.widgets.get(id); if(!rec)return;
    if(action==="dismiss"){ this.app.recordCheckInResponse?.(rec.data?.content?.checkInId || "", { status:"dismissed" }); this.close(id); return; }
    const note=String(widget.querySelector("[data-checkin-input]")?.value || "").trim();
    if(action==="choice" && !choice) return;
    if(action==="save" && !note && !choice){ this.app.toast?.("Pick an answer or write something first.", "error"); return; }
    this.app.recordCheckInResponse?.(rec.data?.content?.checkInId || "", {
      status:"answered",
      choice: choice || "",
      note,
      subject: rec.data?.content?.subject || "",
    });
    this.close(id);
  }

  globeAction(id,action,widget){
    const rec=this.widgets.get(id); if(!rec)return;
    if(action==="reset"){
      rec.runtime?.globe?.reset();
      const status=rec.element.querySelector("[data-globe-status]"); if(status)status.textContent="";
      return;
    }
    if(action==="locate"){
      const input=widget.querySelector("[data-globe-input]");
      const location=input?.value.trim()||"";
      if(!location){this.app.toast("Enter a place first.","error");return;}
      this.focusLocationGlobe(id,location);
    }
  }

  destroyWidgetRuntime(record){
    record?.runtime?.globe?.destroy?.();
    if(record?.runtime)record.runtime.globe=null;
    // An orphaned rAF loop keeps a closed widget animating forever; cancel on every teardown.
    if(record?.runtime?.motionFrame){ cancelAnimationFrame(record.runtime.motionFrame); record.runtime.motionFrame=null; }
  }

  initConceptVisual(id){
    const rec=this.widgets.get(id);
    if(!rec)return;
    const content=rec.data?.content||{};
    rec.runtime=rec.runtime||{};
    if(content.variant==="structure3d")this.initStructure3d(rec,content);
    if(content.variant==="motion"&&content.motion)this.playMotion(rec,content.motion);
  }

  initStructure3d(rec,content){
    const canvas=rec.element.querySelector("[data-structure-canvas]");
    if(!canvas)return;
    const state={ yaw:0.6, pitch:0.5 };
    const sizeAndDraw=()=>{
      const rect=canvas.getBoundingClientRect();
      const dpr=Math.max(1,window.devicePixelRatio||1);
      canvas.width=Math.max(240,Math.floor((rect.width||280)*dpr));
      canvas.height=Math.max(200,Math.floor((rect.height||220)*dpr));
      drawStructure3d(canvas,content,state);
    };
    // Draw once synchronously so a card restored in a hidden tab is never blank, then
    // again after layout settles, since a restored widget measures 0 wide before paint.
    sizeAndDraw();
    requestAnimationFrame(sizeAndDraw);
    let dragging=false,last=null;
    canvas.addEventListener("pointerdown",e=>{dragging=true;last={x:e.clientX,y:e.clientY};canvas.setPointerCapture?.(e.pointerId);});
    canvas.addEventListener("pointermove",e=>{
      if(!dragging||!last)return;
      state.yaw+=(e.clientX-last.x)*0.01;
      state.pitch=Math.max(-1.4,Math.min(1.4,state.pitch+(e.clientY-last.y)*0.01));
      last={x:e.clientX,y:e.clientY};
      drawStructure3d(canvas,content,state);   // redraw on input only, never on a loop
    });
    const stop=()=>{dragging=false;last=null;};
    canvas.addEventListener("pointerup",stop);
    canvas.addEventListener("pointerleave",stop);
  }

  playMotion(rec,motion){
    const canvas=rec.element.querySelector("[data-motion-canvas]");
    const metrics=projectileMetrics(motion);
    if(!canvas||!metrics)return;
    rec.runtime=rec.runtime||{};
    if(rec.runtime.motionFrame)cancelAnimationFrame(rec.runtime.motionFrame);
    const dpr=Math.max(1,window.devicePixelRatio||1);
    const fitToLayout=()=>{
      const rect=canvas.getBoundingClientRect();
      canvas.width=Math.max(240,Math.floor((rect.width||280)*dpr));
      canvas.height=Math.max(160,Math.floor((rect.height||180)*dpr));
    };
    // Paint the completed trajectory synchronously first. requestAnimationFrame does not
    // fire while the tab is hidden, so a pinned card restored in a background tab used to
    // sit as a blank rectangle until it was focused.
    fitToLayout();
    drawMotionFrame(canvas,metrics,metrics.flight);
    rec.runtime.motionFrame=requestAnimationFrame(()=>{
      fitToLayout();   // a restored widget measures 0 wide until after the first paint
      const startedAt=performance.now();
      const tick=now=>{
        const elapsed=(now-startedAt)/1000;
        drawMotionFrame(canvas,metrics,elapsed);
        // Stop at landing instead of looping forever, so a finished card costs no CPU.
        rec.runtime.motionFrame=motionAnimationDone(metrics,elapsed)?null:requestAnimationFrame(tick);
      };
      rec.runtime.motionFrame=requestAnimationFrame(tick);
    });
  }

  startTimer(id, data) {
    const c = data.content || {};
    // `c.duration_seconds || fallback` treated an explicit 0 as "unset" and silently
    // handed back a 50-minute timer. Test for a usable number instead of truthiness.
    const requestedDuration = Number(c.duration_seconds);
    const total = Number.isFinite(requestedDuration) && requestedDuration > 0
      ? Math.min(requestedDuration, 86400)
      : Math.max(1, Number(c.work_minutes || 50) * 60);
    const prep = Math.max(0, Number(c.prep_remaining ?? c.auto_start_delay_seconds ?? 0));
    const storedStatus = String(c.status || "");
    const status = ["preparing", "running", "paused", "completed"].includes(storedStatus)
      ? storedStatus
      : prep > 0 ? "preparing" : Boolean(c.running ?? true) ? "running" : "paused";
    const state = {
      timerId: String(c.timerId || uid("timer")),
      widgetId: id,
      focusSessionId: c.focusSessionId || null,
      type: data.type,
      title: data.title || c.title || c.goal || "Study session",
      goal: c.goal || "",
      total,
      remaining: Math.max(0, Number(c.remaining_seconds ?? c.remaining ?? total)),
      status,
      paused: status === "paused" || status === "completed",
      prepRemaining: status === "preparing" ? prep : 0,
      workMinutes: Math.max(1, Number(c.work_minutes || 50)),
      breakMinutes: Math.max(1, Number(c.break_minutes || 5)),
      rounds: Math.max(1, Number(c.rounds || 4)),
      currentRound: Math.max(1, Number(c.current_round || 1)),
      phase: c.phase || "work",
      startedAt: c.startedAt || new Date().toISOString(),
      lastUpdatedAt: c.lastUpdatedAt || new Date().toISOString(),
      pausedAt: c.pausedAt || null,
      completionRecorded: c.completionRecorded === true,
      intervalId: null,
      lastPersistedSecond: null
    };
    this.timers.set(id, state);
    const elapsed = ["running", "preparing"].includes(state.status)
      ? Math.max(0, Math.floor((Date.now() - Date.parse(state.lastUpdatedAt || 0)) / 1000))
      : 0;
    this.consumeTimerElapsed(id, state, elapsed);
    if (["preparing", "running"].includes(state.status)) this.ensureTimerInterval(id, state);
    this.updateTimerDom(id, state);
    this.syncTimerState(id, state, true);
  }

  consumeTimerElapsed(id, state, elapsedSeconds) {
    let elapsed = Math.max(0, Number(elapsedSeconds || 0));
    if (state.status === "preparing") {
      const consumed = Math.min(elapsed, state.prepRemaining);
      state.prepRemaining -= consumed;
      elapsed -= consumed;
      if (state.prepRemaining <= 0) { state.prepRemaining = 0; state.status = "running"; state.paused = false; }
    }
    while (elapsed > 0 && state.status === "running") {
      if (elapsed < state.remaining) { state.remaining -= elapsed; break; }
      elapsed -= state.remaining;
      state.remaining = 0;
      if (state.type === "timer") { this.completeTimer(id, state); break; }
      if (!this.advancePomodoro(id, state, false)) break;
    }
    state.lastUpdatedAt = new Date().toISOString();
  }

  ensureTimerInterval(id, state) {
    if (state.intervalId || !["preparing", "running"].includes(state.status)) return;
    state.intervalId = setInterval(() => {
      if (!this.widgets.has(id)) { clearInterval(state.intervalId); this.timers.delete(id); return; }
      let transitioned = false;
      if (state.status === "preparing") {
        state.prepRemaining = Math.max(0, state.prepRemaining - 1);
        if (!state.prepRemaining) {
          state.status = "running";
          state.paused = false;
          transitioned = true;
        }
      } else if (state.status === "running") {
        state.remaining = Math.max(0, state.remaining - 1);
        if (!state.remaining) {
          if (state.type === "timer") {
            this.completeTimer(id, state);
          } else {
            this.advancePomodoro(id, state, true);
          }
          transitioned = true;
        }
      }
      state.lastUpdatedAt = new Date().toISOString();
      this.updateTimerDom(id, state);
      this.syncTimerState(id, state, transitioned);
    }, 1000);
  }

  completeTimer(id, state) {
    state.remaining = 0;
    state.status = "completed";
    state.paused = true;
    state.pausedAt = null;
    if (state.intervalId) clearInterval(state.intervalId);
    state.intervalId = null;
    if (!state.completionRecorded) {
      state.completionRecorded = true;
      this.app.recordStudySessionSummary?.({ ...state, widgetId:id, intervalId:null });
    }
  }

  advancePomodoro(id, state, notify = true) {
    if (state.phase === "work") {
      state.phase = "break";
      state.remaining = state.breakMinutes * 60;
      if (notify) this.app.toast("Break started.", "local");
      return true;
    }
    if (state.currentRound >= state.rounds) {
      this.completeTimer(id, state);
      return false;
    }
    state.currentRound += 1;
    state.phase = "work";
    state.remaining = state.workMinutes * 60;
    if (notify) this.app.toast(`Round ${state.currentRound} started.`, "local");
    return true;
  }

  syncTimerState(id, state, force = false) {
    const second = Math.floor(state.remaining);
    if (!force && second % 15 !== 0) return;
    if (!force && state.lastPersistedSecond === second) return;
    state.lastPersistedSecond = second;
    const record = this.widgets.get(id);
    if (!record) return;
    record.data.content = {
      ...(record.data.content || {}),
      timerId: state.timerId,
      focusSessionId: state.focusSessionId,
      duration_seconds: state.total,
      remaining_seconds: second,
      remaining: second,
      status: state.status,
      running: state.status === "running",
      prep_remaining: state.prepRemaining,
      work_minutes: state.workMinutes,
      break_minutes: state.breakMinutes,
      rounds: state.rounds,
      current_round: state.currentRound,
      phase: state.phase,
      startedAt: state.startedAt,
      lastUpdatedAt: state.lastUpdatedAt,
      pausedAt: state.pausedAt,
      completionRecorded: state.completionRecorded
    };
    this.app.persistTimerState?.({
      timerId: state.timerId,
      widgetId: id,
      focusSessionId: state.focusSessionId,
      type: state.type,
      title: record.data.title || "Timer",
      goal: state.goal,
      preferred_zone: record.side || "right",
      pinned: Boolean(record.data.pinned),
      minimized: Boolean(record.data.minimized),
      duration_seconds: state.total,
      remaining: second,
      status: state.status,
      prep_remaining: state.prepRemaining,
      work_minutes: state.workMinutes,
      break_minutes: state.breakMinutes,
      rounds: state.rounds,
      current_round: state.currentRound,
      phase: state.phase,
      startedAt: state.startedAt,
      lastUpdatedAt: state.lastUpdatedAt,
      pausedAt: state.pausedAt,
      completionRecorded: state.completionRecorded
    });
  }

  updateTimerDom(id, state) {
    const el = this.widgets.get(id)?.element;
    if (!el) return;
    const display = el.querySelector("[data-timer-display]");
    if (display) display.textContent = formatSeconds(state.remaining);
    // The same time on the folded card, on its name in the row of cards and on a full screen.
    const folded = el.querySelector("[data-card-time]"), tab = this.app.el?.widgetTabs?.querySelector?.(`[data-tab-time="${cssEscape(id)}"]`);
    if (folded) folded.textContent = formatSeconds(state.remaining);
    if (tab) tab.textContent = formatSeconds(state.remaining);
    this.app.screens?.showTimer?.();
    const label = timerPhaseLabel({ status: state.status, prep_remaining: state.prepRemaining, phase: state.phase, type: state.type });
    const subtitle = el.querySelector("[data-timer-state], [data-pomodoro-phase]");
    if (subtitle) subtitle.textContent = label;
    const btn = el.querySelector("[data-timer-action='pause']");
    const done = state.status === "completed", restart = el.querySelector("[data-timer-action='reset']"), end = el.querySelector("[data-timer-action='cancel']");
    // The main button becomes Restart when the timer is done, so the second one goes away.
    if (restart) restart.hidden = done;
    if (end) end.textContent = done ? "Close" : end.dataset.label;
    if (btn) {
      btn.textContent = done ? "Restart" : state.prepRemaining > 0 ? "Start now" : state.paused ? "Resume" : "Pause";
      // While the time runs, Pause is only marked as on. It is the main button when it starts the time.
      const running = btn.textContent === "Pause";
      btn.classList.toggle("on", running);
      btn.classList.toggle("primary", !running);
    }
    const round = el.querySelector("[data-pomodoro-round]");
    if (round) round.textContent = state.currentRound;
    const ring = el.querySelector("[data-ring-progress]");
    if (ring) {
      const phaseTotal = state.type === "timer" ? state.total : (state.phase === "break" ? state.breakMinutes : state.workMinutes) * 60;
      const pct = state.prepRemaining > 0 ? 0 : Math.max(0, Math.min(1, state.remaining / Math.max(1, phaseTotal)));
      ring.style.strokeDashoffset = String(327 - (327 * pct));
    }
  }

  timerAction(id, action) {
    const state = this.timers.get(id);
    if (!state) return;
    if (action === "cancel") { this.timerGoing(id) ? this.stopTimers([id]) : this.close(id); return; }
    if (action === "add-five") {
      state.remaining += 300;
      if (state.type === "timer") state.total += 300;
      else if (state.phase === "break") state.breakMinutes += 5;
      else state.workMinutes += 5;
      if (state.status === "completed") {
        state.status = "running";
        state.paused = false;
        state.pausedAt = null;
        this.ensureTimerInterval(id, state);
      }
      state.lastUpdatedAt = new Date().toISOString();
      this.updateTimerDom(id, state);
      this.syncTimerState(id, state, true);
      return;
    }
    if (action === "pause") {
      if (state.status === "completed") action = "reset";
      else if (state.status === "preparing") { state.prepRemaining = 0; state.status = "running"; state.paused = false; }
      else if (state.status === "paused") { state.status = "running"; state.paused = false; state.pausedAt = null; }
      else { state.status = "paused"; state.paused = true; state.pausedAt = new Date().toISOString(); }
    }
    if (action === "reset") {
      state.remaining = state.type === "timer" ? state.total : state.workMinutes * 60;
      state.phase = "work";
      state.currentRound = 1;
      state.prepRemaining = 0;
      state.status = "running";
      state.paused = false;
      state.pausedAt = null;
      state.startedAt = new Date().toISOString();
      // The restarted timer gets a new id, so drop the old saved one or both come back after a reload.
      this.app.removeTimerState?.(state.timerId);
      state.timerId = uid("timer");
      state.completionRecorded = false;
      this.ensureTimerInterval(id, state);
    }
    state.lastUpdatedAt = new Date().toISOString();
    this.updateTimerDom(id, state);
    this.syncTimerState(id, state, true);
  }
  // Pressing the button is the permission, for this one question. It is already in the chat, so it
  // is not printed again.
  declineWeb(id){ this.close(id); this.app.renderActionOutput("AATA", "Web", "Okay, AATA did not go online."); }
  async enableWebRetry(id){
    const query=this.widgets.get(id)?.data?.content?.query || "";
    if(this.app.busy){ this.app.toast("Wait for the current answer first.","local"); return; }
    this.app.webMode=true;
    this.app.updateWebButton();
    this.close(id);
    if(query) await this.app.submitPrompt(query, { echo:false });
  }
  async weatherAction(id, action, widget){
    const rec=this.widgets.get(id); if(!rec)return;
    if(action==="cancel"){ this.declineWeb(id); return; }
    if(action==="location"){
      const location=widget.querySelector("[data-weather-location-input]")?.value.trim();
      if(!location){ this.app.toast("Type a place first.","error"); return; }
      this.close(id);
      await this.app.runWeatherQuery(rec.data.content?.query || "weather today", location);
      return;
    }
    if(action==="globe"){ this.app.openLocationGlobe(rec.data.content?.location || ""); return; }
  }
  async clarificationAction(id, index){
    const rec=this.widgets.get(id); if(!rec)return;
    const option=index<0 ? null : (rec.data.content?.options||[])[index];
    // The answer would be lost while the AI is still writing, so the question stays open.
    if(option && this.app.busy){ this.app.sayStillBusy?.(); return; }
    this.app.pendingClarification=null;
    this.close(id);
    if(index<0) this.app.renderActionOutput("AATA", "Question", "Okay, nothing was changed.");
    if(option?.action) await this.app.answerQuestion(option.label, option.action);
    // The chat shows the button's words, never the id behind them.
    else if(option?.prompt) await this.app.submitPrompt(option.prompt, /\bid:/.test(option.prompt) ? { shown:option.label } : {});
  }
  async copyDiagnosticCommand(id, issueIndex, commandIndex, button){
    const rec=this.widgets.get(id);
    const command=rec?.data?.content?.issues?.[issueIndex]?.commands?.[commandIndex]?.value;
    if(!command)return;
    try{
      if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(command);
      else fallbackCopy(command);
      const previous=button.textContent;
      button.textContent="Copied";
      button.classList.add("copied");
      setTimeout(()=>{button.textContent=previous||"Copy"; button.classList.remove("copied");},1400);
    }catch{
      this.app.toast("Copy failed.","error");
    }
  }
  async copyText(text, button){
    if(!text)return;
    try{
      if(navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else fallbackCopy(text);
      const previous=button.textContent;
      button.textContent="Copied";
      button.classList.add("copied");
      setTimeout(()=>{button.textContent=previous||"Copy"; button.classList.remove("copied");},1300);
    }catch{ this.app.toast("Copy failed.","error"); }
  }
  followUp(prompt){
    if(!this.app.el.chatInput)return;
    this.app.el.chatInput.value = prompt ? `${prompt} ` : "";
    this.app.resizeInput();
    this.app.updateRoutePreview();
    this.app.el.chatInput.focus();
  }
  startTaskFocus(taskId){
    const task=(this.app.tasks.tasks||[]).find(t=>t.id===taskId);
    if(!task || task.status==="deleted"){this.app.toast("That task is not on your list any more.","error");return;}
    if(task.status==="completed"){this.app.toast(`${task.title} is already done.`,"local");return;}
    this.app.focus.start(task.title);
  }
  // The card re-renders on every toggle/action, so any text the user typed has to be read
  // out of the DOM and back into content first or the edit is lost on the next repaint.
  syncScheduleFields(widgetId){
    const rec=this.widgets.get(widgetId);
    if(!rec)return null;
    const events=rec.data?.content?.events || [];
    rec.element.querySelectorAll("[data-schedule-field]").forEach(input=>{
      const candidate=events.find(e=>e.id===input.dataset.candidateId);
      if(candidate && candidate.status==="pending") candidate[input.dataset.scheduleField]=input.value;
    });
    return rec;
  }
  scheduleDayToggle(widgetId, candidateId, day){
    const rec=this.syncScheduleFields(widgetId);
    const candidate=(rec?.data?.content?.events || []).find(e=>e.id===candidateId);
    if(!candidate || candidate.status!=="pending")return;
    candidate.days=candidate.days.includes(day) ? candidate.days.filter(d=>d!==day) : [...candidate.days, day];
    this.refresh(widgetId);
  }
  async scheduleReviewAction(widgetId, action, candidateId){
    const rec=this.syncScheduleFields(widgetId);
    const events=rec?.data?.content?.events || [];
    const targets=candidateId ? events.filter(e=>e.id===candidateId) : events.filter(e=>e.status==="pending");
    if(!targets.length)return;
    if(action==="reject" || action==="reject-all"){
      targets.forEach(e=>{ e.status="rejected"; });
      this.refresh(widgetId);
      this.app.toast(`Skipped ${targets.length} class${targets.length===1?"":"es"}.`, "local");
      return;
    }
    if(action!=="add" && action!=="add-all")return;
    const added=await this.app.addClassesToCalendar(targets);
    this.refresh(widgetId);
    if(added.failed.length) this.app.toast(`${added.failed.length} class${added.failed.length===1?"":"es"} need a name, a day and a start time.`, "error");
    if(added.ok.length) this.app.toast(`Added ${added.ok.length} class${added.ok.length===1?"":"es"} to your calendar.`, "success");
  }
  async memoryCandidateAction(action, candidateId, widgetId){
    if(!candidateId)return;
    if(action==="accept") await this.app.acceptMemoryCandidate(candidateId);
    if(action==="modify") this.app.modifyMemoryCandidate(candidateId);
    if(action==="dismiss") this.app.dismissMemoryCandidate(candidateId);
    const rec=this.widgets.get(widgetId);
    if(rec?.type==="memory_candidate") this.close(widgetId);
  }
  fileWorkspaceAction(action, fileId){
    const file=(this.app.sci?.state?.activeFiles || []).find(f=>f.fileId===fileId);
    if(!file)return;
    if(action==="teach" && this.app.renderFileTeach){ this.app.renderFileTeach(fileId); return; }
    if(action==="quiz" && this.app.renderFileDiagnosticQuiz){ this.app.renderFileDiagnosticQuiz("hard", fileId); return; }
    if(action==="plan" && this.app.renderFileStudyPlanWidget){ this.app.renderFileStudyPlanWidget(fileId); return; }
    if(!this.app.el.chatInput)return;
    const name=file.fileName || "uploaded file";
    const prompts={
      teach:`teach me the uploaded file ${name} using Outcome, Core Concepts, Explanation, Active Recall, Quiz, Practice Plan, and Next 25 Minutes`,
      quiz:`quiz me on the uploaded file ${name} with answers hidden until after each question`,
      plan:`make a study plan for the uploaded file ${name}, deadlines, concepts, weak spots, and next 25 minutes`
    };
    this.app.el.chatInput.value=prompts[action] || `review uploaded file ${name}`;
    this.app.resizeInput();
    this.app.updateRoutePreview();
    this.app.el.chatInput.focus();
  }
  async verifyQuizAnswer(widgetId, questionId){
    const rec=this.widgets.get(widgetId);
    const content=rec?.data?.content || {};
    const question=(content.questions || []).find(q=>String(q.id)===String(questionId));
    if(!rec || !question)return;
    const input=rec.element.querySelector(`[data-quiz-answer="${cssEscape(questionId)}"]`);
    const userAnswer=String(input?.value || "").trim();
    if(!userAnswer){ this.app.toast("Write an answer first.", "error"); return; }
    // One check at a time: a second request would cancel the first.
    if(this.quizCheckRunning){ this.app.toast("Still checking your last answer."); return; }
    this.quizCheckRunning=true;
    const wait="The AI is marking your answer. This can take a minute.";
    const button=rec.element.querySelector(`[data-quiz-verify="${cssEscape(questionId)}"]`), typing=rec.element.contains?.(globalThis.document?.activeElement);
    if(button){ button.disabled=true; button.textContent="Checking…"; }
    try{ await this.checkQuizAnswer(widgetId, rec, content, question, userAnswer); }
    finally{
      this.quizCheckRunning=false;
      this.app.dropNotice?.(wait);
      if(button){ button.disabled=false; button.textContent="Check answer"; }
    }
    // The card was drawn again, which drops the cursor. By keyboard it goes on at Next, unless the student has moved away.
    if(typing && [null,document.body].includes(document.activeElement))['[data-quiz-step="1"]','[data-quiz-retry]','[data-quiz-step="-1"]'].map(name=>rec.element.querySelector(name)).find(item=>item && !item.disabled)?.focus?.({ preventScroll:true });
  }
  async checkQuizAnswer(widgetId, rec, content, question, userAnswer){
    const deterministic=scoreQuizAnswer(userAnswer, question.answer || "", question.rubric || "", {
      questionType:question.type || "",
      topic:question.topic || "",
      question:question.question || "",
      keyPoints:Array.isArray(question.keyPoints) ? question.keyPoints : []
    });
    if(question.type!=="blank")this.app.toast("The AI is marking your answer. This can take a minute.");
    const semantic=await this.app.gradeQuizAnswer?.(question,userAnswer,content);
    // Keep what was typed in the other questions while this one was being checked.
    for(const box of rec.element.querySelectorAll("[data-quiz-answer]")){
      const other=(content.questions || []).find(q=>String(q.id)===box.dataset.quizAnswer);
      if(other && other!==question)other.userAnswer=box.value;
    }
    question.userAnswer=userAnswer;
    question.checkProblem=question.roughCheck="";
    content.activeQuestion=(content.questions || []).indexOf(question);
    if(!semantic?.ok){
      // Matching words cannot tell what an answer means, so this is shown as a rough check and
      // is not counted in what the student knows.
      const rough=mergeQuizGrades(deterministic,null);
      question.checkProblem=semantic?.message || "VERA did not return a usable grade.";
      question.roughCheck=rough.score >= 0.72 ? "Most of the expected words are in your answer." : rough.score >= 0.45 ? "Some of the expected words are in your answer." : "Few of the expected words are in your answer. It can still be right.";
      this.refresh(widgetId);
      this.persistPinned();
      return;
    }
    const result=mergeQuizGrades(deterministic,semantic);
    question.score=result.score;
    question.markedBy=semantic.markedBy || "";
    question.status=result.score >= 0.72 ? "correct" : result.score >= 0.45 ? "partial" : "weak";
    question.feedback=result.feedback;
    question.missedKeyPoints=result.missedKeyPoints || [];
    question.misconception=result.misconception || "";
    question.remediation=result.remediation || "";
    question.correction=result.correction || "";
    await this.app.recordQuizScore?.(content.fileId, question.topic || "General", result.score >= 0.72, {
      score: result.score,
      questionId:question.id,
      question: question.question,
      userAnswer,
      expectedAnswer:question.answer || "",
      citation:question.citation || "",
      misconception:result.misconception || "",
      missedKeyPoints:result.missedKeyPoints || [],
      remediation:result.remediation || "",
      correction:result.correction || "",
      gradingMode:result.gradingMode || "deterministic",
      markedBy:question.markedBy,
      questions:content.questions,
      fileName: content.fileName,
      mode: content.mode
    });
    this.refresh(widgetId);
    this.persistPinned();
  }
  // The missed questions are open again in the same quiz. The right ones stay as they are.
  async retryMissed(widgetId){
    const rec=this.widgets.get(widgetId), content=rec?.data?.content, missed=(content?.questions || []).filter(q=>isQuizChecked(q) && q.status!=="correct");
    if(!missed.length)return;
    for(const question of missed)Object.assign(question,{ status:"unanswered", retried:true, userAnswer:"", score:null, markedBy:"", feedback:"", correction:"", misconception:"", remediation:"", missedKeyPoints:[], roughCheck:"", checkProblem:"" });
    content.activeQuestion=content.questions.indexOf(missed[0]);
    this.refresh(widgetId);
    this.persistPinned();
    rec.element.querySelector(`[data-quiz-answer="${cssEscape(missed[0].id)}"]`)?.focus?.({ preventScroll:true });
    await this.app.reopenQuiz?.(content);
  }
  stepQuiz(widgetId, step){
    const content=this.widgets.get(widgetId)?.data?.content;
    if(content)this.showQuizQuestion(widgetId, quizIndex(content)+step);
  }
  // Switches question without redrawing the card, so half-written answers stay in their boxes.
  showQuizQuestion(widgetId, index){
    const rec=this.widgets.get(widgetId), content=rec?.data?.content, last=(content?.questions||[]).length-1;
    if(!content || last<0)return;
    content.activeQuestion=Math.max(0,Math.min(last,index));
    rec.element.querySelectorAll("[data-quiz-question]").forEach(section=>{ section.hidden=Number(section.dataset.quizQuestion)!==content.activeQuestion; });
    const position=rec.element.querySelector("[data-quiz-position]"); if(position)position.textContent=content.activeQuestion+1;
    rec.element.querySelector('[data-quiz-step="-1"]').disabled=content.activeQuestion===0;
    rec.element.querySelector('[data-quiz-step="1"]').disabled=content.activeQuestion===last;
  }
  switchTeachTab(widgetId, tabId){
    const rec=this.widgets.get(widgetId);
    if(!rec)return;
    rec.data.content = rec.data.content || {};
    rec.data.content.activeSection = tabId;
    if(this.app.sci?.state?.resumeState?.mode==="teach" && this.app.sci.state.resumeState.fileId===rec.data.content.fileId){
      this.app.sci.state.resumeState={...this.app.sci.state.resumeState,activeSection:tabId,updatedAt:Date.now()};
      void this.app.saveStudyState?.({silent:true});
    }
    this.refresh(widgetId);
    this.persistPinned();
  }
  async errorAction(id, action){
    if(action==="retry") return this.app.retryFromError(id);
    if(action==="retry_sage") return this.app.retryFromError(id, "sage_only");
    if(action==="retry_vera") return this.app.retryFromError(id, "vera_only");
    if(action==="work_offline") this.close(id);
    if(action==="upload_different"){
      if(this.widgets.get(id)?.type==="error_card") this.close(id);
      this.app.openFilePicker();
    }
  }
  controlTimers(command){
    const active=[...this.timers.keys()];
    if(!active.length){ this.app.toast("No timer is running.","local"); return; }
    if(["cancel","close","end","delete","kill"].includes(command)){
      for(const id of active)if(!this.timerGoing(id))this.close(id);
      const going=active.filter(id=>this.timers.has(id));
      if(going.length)this.stopTimers(going); else this.app.toast("The finished timer is closed.","local");
      return;
    }
    let count=0;
    for(const [id,s] of this.timers){
      count++;
      // Paused before it began: it is a paused timer with all of its time, not one that is about to start.
      s.prepRemaining=0;
      if(command==="stop"||command==="pause"){s.status="paused";s.paused=true;s.pausedAt=new Date().toISOString();}
      if(command==="resume"||command==="continue"){s.status="running";s.paused=false;s.pausedAt=null;this.ensureTimerInterval(id,s);}
      if(command==="reset"){s.remaining=s.type==="timer"?s.total:s.workMinutes*60;s.phase="work";s.currentRound=1;s.status="running";s.paused=false;s.pausedAt=null;this.ensureTimerInterval(id,s);}
      s.lastUpdatedAt=new Date().toISOString();
      this.updateTimerDom(id,s);
      this.syncTimerState(id,s,true);
    }
    const label=command==="pause"||command==="stop"?"paused":command==="reset"?"restarted":"resumed";
    this.app.toast(`Timer ${label}.`,"local");
  }
  close(id, byHand=false){
    const rec=this.widgets.get(id); if(!rec)return false;
    this.destroyWidgetRuntime(rec);
    const t=this.timers.get(id); if(t?.intervalId)clearInterval(t.intervalId);
    if(t?.timerId)this.app.removeTimerState?.(t.timerId);
    this.timers.delete(id);
    this.recordLifecycle("close",rec);
    this.widgets.delete(id);
    if(t)this.app.screens?.showTimer?.();
    // A quiz or lesson the student closed does not reopen by itself. "Quiz me" still continues it.
    const resume=this.app.sci?.state?.resumeState;
    if(["file_quiz","file_teach"].includes(rec.type) && resume?.fileId===rec.data?.content?.fileId){ resume.closed=true; void this.app.saveStudyState?.(); }
    if(rec.type==="focus" && this.app.focus?.finish?.()){ void this.app.saveSessions?.(); this.app.updateStatusBar?.(); }
    this.lastClosedWidget={id:rec.id,type:rec.type,title:rec.data?.title||formatWidgetTitle(rec.type),closedAt:Date.now()};
    if(this.activeWidgetId===id)this.activeWidgetId=null;
    this.getActiveRecord() && this.markActive(this.getActiveRecord().id);
    rec.element.classList.add("removing");
    this.persistPinned();
    this.app.updateWidgetCounts?.();
    setTimeout(()=>{
      this.leaveWords(rec, byHand);
      rec.element.remove();
      this.restoreEmpty();
      if(!this.widgets.size && !this.app.chatLog?.length && !this.app.busy) this.app.standby?.enter("ready");
    }, 150);
    return true;
  }
  // A question card that goes away must not leave the student's message with nothing under it.
  leaveWords(rec, byHand=false){
    const before=rec.element.previousElementSibling, after=rec.element.nextElementSibling, asked=node=>Boolean(node?.classList?.contains("user"));
    if(rec.inline && asked(before) && (asked(after) || byHand && !after))rec.element.before(this.app.messageNode("system", rec.words || "AATA showed a card here."));
  }
  closeType(type,targetId=null){
    const matches=this.findMatches(type,targetId);
    if(!matches.length){this.app.toast?.(`No ${cardLabel(type)} card is open.`,"local");return 0;}
    // A timer that is still going says that it stopped, so it is not counted here as well.
    const going=matches.filter(rec=>this.timerGoing(rec.id)).map(rec=>rec.id);
    for(const rec of matches)if(!going.includes(rec.id))this.close(rec.id);
    if(going.length)this.stopTimers(going);
    return matches.length-going.length;
  }
  clear(target="all"){
    const matches=[...this.widgets.values()].filter(rec=>target==="all"||rec.side===target);
    for(const rec of matches)this.close(rec.id);
    return matches.length;
  }
  timerGoing(id){ const state=this.timers.get(id); return Boolean(state) && state.status!=="completed"; }
  // Closing the card of a timer that is going stops it. AATA says so, and it can go on from where it was.
  stopTimers(ids){
    const kept=ids.map(id=>{
      const rec=this.widgets.get(id), state=this.timers.get(id), session=rec.type==="focus" ? this.app.focus?.current?.() : null;
      this.syncTimerState(id,state,true);
      return { data:{ ...rec.data, content:{ ...rec.data.content }, id, type:rec.type, preferred_zone:rec.side, restored:true }, session, status:session?.status };
    });
    for(const id of ids)this.close(id);
    const back=()=>{
      if(kept.some(item=>item.session) && this.app.focus?.current?.())return "Another focus session is running now, so the old one stays stopped.";
      for(const { data, session, status } of kept){
        if(session){ session.status=status; session.endedAt=null; this.app.focus.syncMode(); void this.app.saveSessions?.(); }
        // The time that passed while it was stopped does not count.
        this.create({ ...data, content:{ ...data.content, lastUpdatedAt:new Date().toISOString() } });
      }
      this.app.updateStatusBar?.();
      return kept.every(item=>item.data.content.status==="paused") ? "Brought back, still paused." : kept.length===1 ? "The timer goes on." : "The timers go on.";
    };
    const text=kept.length>1 ? `${kept.length} timers stopped.` : kept[0].session ? "Focus session stopped." : "Timer stopped.";
    const undo=this.app.keepUndo?.(kept.length>1 ? "Stopping the timers" : "Stopping the timer",back) || back;
    // A typed command is answered in the chat, where typing "undo" does the same as the button.
    if(this.app.heldNotices || !this.app.toastUndo)this.app.toast(`${text} Say "undo" to go on with ${kept.length>1?"them":"it"}.`,"local");
    else this.app.toastUndo(text,undo);
  }
  // The cards that Close all and Clear chat may close: not a timer that is still going, not a pinned
  // one, and not the ones inside the chat.
  looseCards(){ return [...this.widgets.values()].filter(record=>!record.inline && !record.data?.pinned && !this.timerGoing(record.id)); }
  closeLoose(){
    const cards=this.looseCards(), resume=this.app.sci?.state?.resumeState, wasClosed=resume?.closed;
    for(const record of cards){
      // Answers that were typed but not checked yet come back too.
      if(record.type==="file_quiz")for(const box of record.element.querySelectorAll?.("[data-quiz-answer]") || []){
        const question=(record.data.content?.questions || []).find(item=>String(item.id)===box.dataset.quizAnswer);
        if(question)question.userAnswer=box.value;
      }
    }
    const kept=cards.map(record=>({ order:widgetOrder(record,this.app), data:{ ...record.data, id:record.id, type:record.type, preferred_zone:record.side, restored:true } })).sort((a,b)=>a.order-b.order);
    for(const record of cards)this.close(record.id);
    const undo=()=>{
      for(const { data } of kept){ this.create({ ...data }); void this.app.resumeWaitingQuiz?.(data); }
      if(resume && this.app.sci?.state?.resumeState===resume){ resume.closed=wasClosed; void this.app.saveStudyState?.(); }
      return cards.length===1?"The card is back.":"The cards are back.";
    };
    return { count:cards.length, undo };
  }
  minimizeAll(){let changed=0;for(const id of this.widgets.keys())if(this.toggleMinimize(id,true))changed++;return changed;}
  toggleMinimize(id,force){
    const r=this.widgets.get(id); if(!r)return false;
    const body=r.element.querySelector(".widget-content");
    const current=Boolean(r.data?.minimized);
    const hide=force ?? !current;
    if(body)body.style.display=hide?"none":"";
    r.element.classList.toggle("minimized",hide);
    const control=r.element.querySelector('.card-menu [data-action="minimize"]');
    if(control){ control.textContent=hide?"Open":"Collapse"; control.setAttribute("aria-expanded",String(!hide)); }
    r.data.minimized=hide;
    this.renderTabs();
    if(r.type==="location_globe")r.runtime?.globe?.setIdle?.(!hide && !r.data.content?.location);
    if(hide && this.activeWidgetId===id){
      this.activeWidgetId=null;
      const next=this.getActiveRecord();
      if(next)this.markActive(next.id);
    }
    if(!hide)this.markActive(id);
    if(current!==hide)this.recordLifecycle(hide?"minimize":"restore",r);
    if(this.timers.has(id))this.syncTimerState(id,this.timers.get(id),true);
    this.persistPinned();
    return current!==hide;
  }
  minimizeType(type,minimized=true,targetId=null){
    const matches=this.findMatches(type,targetId);
    if(!matches.length){if(type!=="__all__")this.app.toast?.(`No ${cardLabel(type)} card is open.`,"local");return 0;}
    let changed=0;
    for(const rec of matches)if(this.toggleMinimize(rec.id,minimized))changed++;
    if(!changed && type!=="__all__")this.app.toast?.(`${cardLabel(type)} is already ${minimized ? "collapsed" : "open"}.`,"local");
    return changed;
  }
  restoreType(type,targetId=null){
    const matches=this.findMatches(type,targetId);
    if(!matches.length){if(type!=="__all__")this.app.toast?.(`No ${cardLabel(type)} card is open.`,"local");return 0;}
    let changed=0;
    for(const rec of matches){if(this.toggleMinimize(rec.id,false))changed++;this.markActive(rec.id);}
    matches[0]?.element?.scrollIntoView?.({behavior:calmScroll(),block:"nearest",inline:"start"});
    if(!changed && type!=="__all__")this.app.toast?.(`${cardLabel(type)} is already open.`,"local");
    return changed;
  }
  togglePin(id,force){ const r=this.widgets.get(id); if(!r)return false; const before=Boolean(r.data.pinned); r.data.pinned= force ?? !r.data.pinned; r.element.classList.toggle("pinned",r.data.pinned); this.renderTabs(); const control=r.element.querySelector("[data-action='pin']"); if(control)control.textContent=r.data.pinned?"Unpin":"Pin"; if(r.data.pinned && r.inline)this.dockInline(r); if(before!==r.data.pinned)this.recordLifecycle(r.data.pinned?"pin":"unpin",r); this.persistPinned(); return before!==r.data.pinned; }
  // Pinning a chat card keeps it, so it moves out of the chat into the side panel.
  dockInline(record){
    record.inline=false;
    record.element.classList.remove("inline-card");
    this.app.el.rightPanelBody.querySelector(".panel-empty")?.remove();
    this.app.el.rightPanelBody.prepend(record.element);
    this.renderTabs();
  }
  toggleCardMenu(id, force){
    const element=this.widgets.get(id)?.element, menu=element?.querySelector(".card-menu");
    if(!menu)return;
    const open=force ?? menu.hidden;
    menu.hidden=!open;
    if(open)this.markMenu(id);
    element.querySelector('[data-action="menu"]')?.setAttribute("aria-expanded",String(open));
    if(open)menu.querySelector("button")?.focus();
  }
  // Every choice keeps its place. One that would change nothing now is greyed out.
  markMenu(id){
    const rec=this.widgets.get(id), menu=rec?.element.querySelector(".card-menu");
    if(!menu)return;
    const off={ smaller:!this.nextSize(id,-1), bigger:!this.nextSize(id,1), "move-left":rec.side==="left", "move-right":rec.side!=="left" };
    for(const [action,none] of Object.entries(off)){ const button=menu.querySelector(`[data-action="${action}"]`); if(button)button.disabled=none; }
  }
  // On small screens the panel shows one card at a time; these are the names to switch with.
  renderTabs(){
    const bar=this.app.el?.widgetTabs;
    if(!bar)return;
    const cards=[...this.app.el.rightPanelBody.querySelectorAll(".widget-card:not(.removing)")];
    const opened=cards.length>0 && !document.body.classList.contains("has-right-cards");
    document.body.classList.toggle("has-right-cards",cards.length>0);
    // On a small screen the cards take room from the chat, so keep the newest message in view.
    if(opened)this.app.scrollChat?.();
    document.body.classList.toggle("has-left-cards",Boolean(this.app.el.leftPanelBody.querySelector(".widget-card:not(.removing)")));
    const folded=document.body.classList.contains("cards-folded");
    bar.classList.toggle("hidden",!cards.length);
    bar.classList.toggle("only-one",cards.length<2);
    bar.replaceChildren(...cards.map(card=>{
      const button=document.createElement("button");
      button.type="button";
      button.dataset.cardTab=card.dataset.widgetId;
      button.textContent=card.querySelector(".widget-title")?.textContent || "Card";
      const timer=this.timers.get(card.dataset.widgetId);
      if(timer){
        const time=document.createElement("b");
        time.dataset.tabTime=card.dataset.widgetId;
        time.textContent=formatSeconds(timer.remaining);
        button.prepend(time);
      }
      const active=card.classList.contains("active-widget");
      button.classList.toggle("active",active);
      button.setAttribute("aria-pressed",String(active && !folded));
      return button;
    }));
    const many=this.looseCards().length>1;
    this.app.el.cardTools?.classList.toggle("hidden",!many);
    if(many){
      const close=document.createElement("button");
      close.type="button"; close.dataset.closeCards=""; close.className="close-cards"; close.textContent="Close all";
      bar.append(close);
    }
    if(cards.length){
      const fold=document.createElement("button");
      fold.type="button"; fold.dataset.cardFold=""; fold.className="fold-button";
      fold.setAttribute("aria-label",folded?"Open the cards":"Fold the cards away"); fold.setAttribute("aria-expanded",String(!folded));
      fold.innerHTML=iconMarkup("arrow-up");
      bar.append(fold);
    }
  }
  // Phones only (the style rules decide): the panel folds to a bar of card names.
  foldPanel(folded){ document.body.classList.toggle("cards-folded",folded); this.renderTabs(); }
  closeInline(){ for(const record of [...this.widgets.values()])if(record.inline)this.close(record.id); }
  moveWidget(id, side, beforeId = null){
    const rec=this.widgets.get(id); if(!rec || rec.inline)return false;
    const targetSide=side==="left"?"left":"right";
    if(rec.side===targetSide && !beforeId)return false;
    const panel=targetSide==="left"?this.app.el.leftPanelBody:this.app.el.rightPanelBody;
    if(!panel)return;
    panel.querySelector(".panel-empty")?.remove();
    const before=beforeId ? this.widgets.get(beforeId)?.element : null;
    if(before && before.parentElement === panel) panel.insertBefore(rec.element, before);
    else panel.appendChild(rec.element);
    rec.side=targetSide;
    rec.element.dataset.side=targetSide;
    rec.data.preferred_zone=targetSide;
    this.renderTabs();
    this.recordLifecycle("move",rec,{details:{side:targetSide}});
    rec.element.classList.add("pulse-once");
    setTimeout(()=>rec.element.classList.remove("pulse-once"),650);
    this.restoreEmpty();
    this.persistPinned();
    return true;
  }
  resizeWidget(id, size="standard"){
    const rec=this.widgets.get(id); if(!rec)return false;
    const next=normalizeWidgetSize(size);
    const current=normalizeWidgetSize(rec.data?.size);
    if(current===next)return false;
    rec.data.size=next;
    rec.element.classList.remove("size-compact","size-standard","size-expanded");
    rec.element.classList.add(`size-${next}`);
    if(next==="expanded")this.toggleMinimize(id,false);
    this.markActive(id);
    this.recordLifecycle("resize",rec,{details:{size:next}});
    rec.element.classList.add("pulse-once");
    setTimeout(()=>rec.element.classList.remove("pulse-once"),650);
    this.persistPinned();
    return true;
  }
  stepWidgetSize(id,step){
    const sizes=["compact","standard","expanded"], current=sizes.indexOf(normalizeWidgetSize(this.widgets.get(id)?.data?.size));
    return this.resizeWidget(id,sizes[Math.max(0,Math.min(sizes.length-1,current+step))]);
  }
  // The next size that looks different for this card. A short card is as small in "compact" as it is now.
  nextSize(id,step){
    const rec=this.widgets.get(id), element=rec?.element, sizes=["compact","standard","expanded"], now=normalizeWidgetSize(rec?.data?.size);
    if(!rec || rec.data?.minimized)return "";
    // Measured without its menu. A few pixels are not a new size.
    const menu=element.querySelector?.(".card-menu"), shown=menu && !menu.hidden;
    if(shown)menu.hidden=true;
    let next="";
    const height=element.offsetHeight;
    for(let index=sizes.indexOf(now)+step; sizes[index]; index+=step){
      element.classList.remove(`size-${now}`); element.classList.add(`size-${sizes[index]}`);
      const changed=!Number.isFinite(height) || Math.abs(element.offsetHeight-height)>32;
      element.classList.remove(`size-${sizes[index]}`); element.classList.add(`size-${now}`);
      if(changed){ next=sizes[index]; break; }
    }
    if(shown)menu.hidden=false;
    return next;
  }
  resizeType(type,size="standard",targetId=null){
    const matches=this.findMatches(type,targetId);
    if(!matches.length){this.app.toast?.(`No ${cardLabel(type)} card is open.`,"local");return 0;}
    let changed=0;
    for(const rec of matches)if(this.resizeWidget(rec.id,size))changed++;
    if(!changed)this.app.toast?.(`${cardLabel(type)} is already that size.`,"local");
    return changed;
  }
  reorderWidget(id,direction="up"){
    const rec=this.widgets.get(id); if(!rec || rec.inline)return false;
    const panel=rec.element?.parentElement;
    if(!panel)return false;
    const cards=[...(panel.querySelectorAll?.(".widget-card") || [])];
    const index=cards.indexOf(rec.element);
    if(index<0)return false;
    const targetIndex=direction==="down"?index+1:index-1;
    if(targetIndex<0||targetIndex>=cards.length)return false;
    if(direction==="down")panel.insertBefore(cards[targetIndex],rec.element);
    else panel.insertBefore(rec.element,cards[targetIndex]);
    this.markActive(id);
    this.recordLifecycle("reorder",rec,{details:{direction,order:widgetOrder(rec,this.app)}});
    this.persistPinned();
    return true;
  }
  reorderType(type,direction="up",targetId=null){
    const matches=this.findMatches(type,targetId);
    if(!matches.length){this.app.toast?.(`No ${cardLabel(type)} card is open.`,"local");return 0;}
    let changed=0;
    for(const rec of matches)if(this.reorderWidget(rec.id,direction))changed++;
    if(!changed)this.app.toast?.(`${cardLabel(type)} cannot move ${direction} any further.`,"local");
    return changed;
  }
  moveAll(side){
    let changed=0;
    for(const rec of [...this.widgets.values()])if(this.moveWidget(rec.id, side))changed++;
    return changed;
  }
  minimizeIrrelevantForFocus(goal=""){
    const g=String(goal||"").toLowerCase();
    const keep=new Set(["focus","timer","pomodoro","tasks","task_queue","study_route","study_result","file_workspace","file_quiz","file_answer","file_mastery","priority_focus","strict_plan","concept_graph"]);
    for(const rec of this.widgets.values()){
      const text=JSON.stringify({title:rec.data.title, content:rec.data.content}).toLowerCase();
      const onTopic=g && text.includes(g.split(/\s+/)[0]);
      if(rec.inline || rec.data.pinned || keep.has(rec.type) || onTopic) continue;
      this.toggleMinimize(rec.id,true);
    }
  }
  moveType(type, side, targetId=null){
    const matches=this.findMatches(type,targetId);
    if(!matches.length){ this.app.toast(`No ${cardLabel(type)} card is open.`, "local"); return 0; }
    let changed=0;
    for(const rec of matches)if(this.moveWidget(rec.id, side))changed++;
    this.app.toast(changed ? `${cardLabel(type)} moved ${side}.` : `${cardLabel(type)} is already on the ${side}.`, "local");
    return changed;
  }
  pinType(type,pinned=true,targetId=null){
    const matches=this.findMatches(type,targetId);
    if(!matches.length){this.app.toast?.(`No ${cardLabel(type)} card is open.`,"local");return 0;}
    let changed=0;
    for(const rec of matches)if(this.togglePin(rec.id,pinned))changed++;
    if(!changed)this.app.toast?.(`${cardLabel(type)} is already ${pinned ? "pinned" : "unpinned"}.`,"local");
    return changed;
  }
  persistPinned(){
    const records=[...this.widgets.values()].filter(w=>w.data.pinned && !w.data.content?.writing && !["timer","pomodoro","focus"].includes(w.type));
    const payload={
      version:1,
      activeWidgetId:this.activeWidgetId,
      widgets:records.map(record=>({
        ...record.data,
        id:record.id,
        type:record.type,
        pinned:Boolean(record.data.pinned),
        preferred_zone:record.side,
        size:normalizeWidgetSize(record.data?.size),
        order:widgetOrder(record,this.app)
      })),
      // Notes from an older version stay here until they are safely in Memory.md.
      ...(this.keptNotes?.length?{ closedNotes:this.keptNotes }:{})
    };
    if(this.app.storage?.setWidgets)this.app.storage.setWidgets(payload);
    else safeStorageSet("AATA_Widgets_v2",JSON.stringify(payload));
  }
  loadPinned(){
    try{
      const stored=this.app.storage?.getWidgets?.() || null;
      const current=Array.isArray(stored) ? stored : Array.isArray(stored?.widgets) ? stored.widgets : [];
      if(current.length)return current.filter(data=>data?.pinned && !["timer","pomodoro","focus"].includes(data?.type));
      const legacy=JSON.parse(localStorage.getItem("AATA_PinnedWidgets_v2")||"[]");
      return Array.isArray(legacy)?legacy.filter(data=>!["timer","pomodoro","focus"].includes(data?.type)):[];
    }catch{return [];}
  }
  // Notes that an older version kept in the browser: open cards and closed ones.
  oldNotes(){
    try{
      const stored=this.app.storage?.getWidgets?.() || null;
      const cards=Array.isArray(stored)?stored:Array.isArray(stored?.widgets)?stored.widgets:[];
      const legacy=JSON.parse(localStorage.getItem("AATA_PinnedWidgets_v2")||"[]");
      const open=[...cards,...(Array.isArray(legacy)?legacy:[])].filter(card=>card?.type==="notes").map(card=>({ title:card.title || "Notes", text:String(card.content?.text || "") }));
      const closed=(stored?.closedNotes || []).map(note=>({ title:note?.title || "Notes", text:String(note?.text || "") }));
      return [...open,...closed,...(this.keptNotes || [])].filter((note,index,all)=>note.text.trim() && all.findIndex(other=>other.title===note.title && other.text===note.text)===index);
    }catch{return [];}
  }
  // Called once they are in Memory.md. A copy stays in the browser under its own name.
  dropOldNotes(){
    const notes=this.oldNotes();
    let kept=[];
    try{ kept=JSON.parse(localStorage.getItem("AATA_NotesBackup_v1")||"[]"); }catch{ /* A damaged copy is replaced. */ }
    if(notes.length && !safeStorageSet("AATA_NotesBackup_v1",JSON.stringify([...(Array.isArray(kept)?kept:[]),...notes])))return;
    this.keptNotes=[];
    try{
      const legacy=JSON.parse(localStorage.getItem("AATA_PinnedWidgets_v2")||"[]");
      if(Array.isArray(legacy) && legacy.length)safeStorageSet("AATA_PinnedWidgets_v2",JSON.stringify(legacy.filter(card=>card?.type!=="notes")));
    }catch{ /* Nothing to tidy. */ }
    this.persistPinned();
  }
  restorePinned(){
    this.keptNotes=this.oldNotes();
    const moved=this.moveOldFormulas();
    // A card type that a later version removed is dropped here instead of coming back as an error card.
    const pinned=this.loadPinned().filter(data=>isAllowedWidgetType(data?.type)).sort((a,b)=>Number(a.order||0)-Number(b.order||0));
    // The student did not pin that old Formula card, so it comes back once, as an ordinary one.
    if(moved)for(const data of pinned)if(data.type==="formula_scratchpad" && Array.isArray(data.content?.history)){ data.pinned=false; delete data.content.history; }
    for(const data of pinned)this.create({...data,pinned:data.pinned!==false,restored:true,size:normalizeWidgetSize(data.size)});
  }
  restoreEmpty(){ for(const panel of [this.app.el.leftPanelBody,this.app.el.rightPanelBody]) if(panel && !panel.querySelector(".widget-card")) panel.innerHTML=`<div class="panel-empty" aria-hidden="true"></div>`; }
}

function normalizeWidgetSize(value = "standard") {
  const size=String(value||"").toLowerCase();
  if(["compact","small","smaller","short"].includes(size))return "compact";
  if(["expanded","large","larger","big","bigger","full","maximized"].includes(size))return "expanded";
  return "standard";
}

function widgetOrder(record, app) {
  const panel=record?.side==="left"?app?.el?.leftPanelBody:app?.el?.rightPanelBody;
  if(!panel?.querySelectorAll)return 0;
  return [...(panel.querySelectorAll(".widget-card") || [])].findIndex(element=>element?.dataset?.widgetId===record.id);
}

// Categorical series colours. The previous set failed a colour-vision audit against the
// card surface: five of six slots fell below the chroma floor (reading grey), and purple
// #9e7ab5 against red #b56e6e measured deltaE 10.6 in *normal* vision - under the 15 floor,
// so two curves on the same graph were hard to tell apart with full colour vision, and
// deltaE 3.0 apart under tritanopia. Replaced with a ramp generated in OKLCH inside the
// dark lightness band and checked against every slot pair. Source of truth is --chart-N in
// AATA.css; these literals are the fallback when a canvas draws before styles resolve.
const GRAPH_COLOR_FALLBACK = ["#b4902e","#297ab6","#ca6b49","#389469","#8f539d","#c97279"];

function readGraphColors() {
  if (typeof getComputedStyle !== "function" || typeof document === "undefined") return GRAPH_COLOR_FALLBACK;
  const style = getComputedStyle(document.documentElement);
  return GRAPH_COLOR_FALLBACK.map((fallback, i) =>
    (style.getPropertyValue(`--chart-${i + 1}`) || "").trim() || fallback);
}

const GRAPH_COLORS = readGraphColors();

// Colour alone stops carrying identity once the palette repeats, and the grapher allows 12
// expressions against 6 slots - so expressions 1 and 7 used to render identically. Past the
// sixth, the colour repeats but the stroke changes, which is the secondary encoding that
// keeps the pair distinguishable.
const GRAPH_DASHES = [[], [7, 4]];

export function graphSeriesStyle(index) {
  const slot = Math.max(0, Math.floor(index));
  return {
    color: GRAPH_COLORS[slot % GRAPH_COLORS.length],
    dash: GRAPH_DASHES[Math.floor(slot / GRAPH_COLORS.length) % GRAPH_DASHES.length],
  };
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
}

function firstString(content, keys = []) {
  for (const key of keys) {
    if (typeof content?.[key] === "string" && content[key].trim()) return content[key].trim();
  }
  return "";
}

function requireAnyString(content, keys = []) {
  return firstString(content, keys) ? [] : [`one of ${keys.join(", ")} is required`];
}

function requireAnyPresent(content, keys = []) {
  return keys.some(key => content?.[key] !== undefined && content?.[key] !== null && content?.[key] !== "")
    ? []
    : [`one of ${keys.join(", ")} is required`];
}

function requireObject(content, key) {
  return content?.[key] && typeof content[key] === "object" && !Array.isArray(content[key]) ? [] : [`${key} must be an object`];
}

function requirePositiveNumber(content, key) {
  const value = Number(content?.[key]);
  return Number.isFinite(value) && value > 0 ? [] : [`${key} must be a positive number`];
}

function normalizeTaskEntity(task = {}) {
  return {
    ...task,
    id: String(task.id || ""),
    title: String(task.title || ""),
    status: ["active", "completed", "deleted"].includes(task.status) ? task.status : "active"
  };
}

function normalizeFocusContent(content = {}) {
  const c = asObject(content);
  if (!c.goal) c.goal = "Focus Session";
  if (!Number.isFinite(Number(c.work_minutes))) c.work_minutes = Math.max(1, Math.round(Number(c.duration_seconds || c.remaining_seconds || 1500) / 60));
  if (!Number.isFinite(Number(c.rounds))) c.rounds = 1;
  if (!Number.isFinite(Number(c.remaining_seconds))) c.remaining_seconds = Number(c.work_minutes) * 60;
  return {
    content: c,
    errors: [
      ...requireString(c, "goal", { nonEmpty: true }),
      ...requirePositiveNumber(c, "work_minutes"),
      ...requirePositiveNumber(c, "rounds"),
      ...requirePositiveNumber(c, "remaining_seconds")
    ]
  };
}

function normalizeAnalysisContent(content = {}, data = {}) {
  const c = asObject(content);
  if (!c.title) c.title = data.title || "Analysis";
  for (const key of ["stats", "bars", "actions", "plan"]) if (!Array.isArray(c[key])) c[key] = [];
  return {
    content: c,
    errors: [
      ...requireString(c, "title", { nonEmpty: true }),
      ...requireArray(c, "stats"),
      ...requireArray(c, "bars"),
      ...requireArray(c, "actions"),
      ...requireArray(c, "plan")
    ]
  };
}

function normalizeSourceEntities(items = []) {
  return items
    .filter(item => item && typeof item === "object")
    .map(item => ({
      title: String(item.title || item.source || "Source").trim(),
      url: String(item.url || "").trim(),
      snippet: String(item.snippet || item.summary || "").trim(),
      sourceId: typeof item.sourceId === "string" ? item.sourceId.trim() : undefined,
      evidenceStatus: typeof item.evidenceStatus === "string" ? item.evidenceStatus.trim() : undefined,
      sourceType: typeof item.sourceType === "string" ? item.sourceType.trim() : undefined,
      authors: Array.isArray(item.authors) ? item.authors.map(String).filter(Boolean).slice(0, 12) : undefined,
      venue: typeof item.venue === "string" ? item.venue : undefined,
      year: Number.isFinite(Number(item.year)) ? Number(item.year) : undefined,
      doi: typeof item.doi === "string" ? item.doi : undefined
    }))
    .filter(item => item.title && safeUrl(item.url));
}

function normalizeSystemMessageContent(content = {}) {
  const c = asObject(content);
  if (!Array.isArray(c.commands)) c.commands = [];
  if (!Array.isArray(c.notes)) c.notes = [];
  return { content: c, errors: [...requireString(c, "summary", { nonEmpty: true }), ...requireArray(c, "commands"), ...requireArray(c, "notes")] };
}

function summarizeWidgetContext(record = {}) {
  const type = String(record.type || "");
  const content = record.data?.content && typeof record.data.content === "object" ? record.data.content : {};
  const compact = value => String(value || "").replace(/\s+/g, " ").trim().slice(0, 320);
  if (type === "graph_widget") return { expressions: (content.expressions || []).filter(item => item?.visible !== false).map(item => compact(item?.text || item?.expression)).filter(Boolean).slice(0, 8) };
  if (type === "formula_scratchpad") return { latex:compact(content.latex) };
  if (type === "study_session_summary") return { title:compact(content.title), plannedSeconds:Number(content.plannedSeconds||0), interruptions:Number(content.interruptions||0), nextAction:compact(content.nextAction) };
  if (["file_workspace", "file_teach", "file_quiz", "file_answer", "file_mastery", "study_route"].includes(type)) return {
    fileId: content.fileId || null,
    fileName: content.fileName || record.data?.title || "",
    topic: content.topic || content.course || "",
    summary: compact(content.summary),
    concepts: (content.concepts || content.topics || []).slice(0, 8).map(item => compact(item?.term || item?.topic || item)).filter(Boolean),
    questionCount: Array.isArray(content.questions) ? content.questions.length : undefined
  };
  if (type === "study_result") return { topic: compact(content.topic), subtype: content.subtype || "study", responsePreview: compact(content.response) };
  if (["web_search", "search_enhanced", "web_required"].includes(type)) return { query: compact(content.query), url: compact(content.url), results: (content.results || []).slice(0, 4).map(item => compact(item?.title || item?.url)).filter(Boolean) };
  if (type === "claim_verifier") return { claim: compact(content.claim), verdict: compact(content.verdict) };
  if (type === "comparison_matrix") return { columns: (content.columns || []).slice(0, 8).map(compact), rowCount: Array.isArray(content.rows) ? content.rows.length : 0 };
  if (type === "code_review") return { language: content.language || "", entry: content.entry || "", files: (content.files || []).slice(0, 10).map(file => compact(file?.name)).filter(Boolean) };
  if (type === "location_globe") return { location: compact(content.location), label: compact(content.label), resolvedType: content.resolvedType || "" };
  return {};
}

function requireString(content, key, options = {}) {
  const value = content?.[key];
  if (typeof value !== "string") return [`${key} must be a string`];
  if (options.nonEmpty && !value.trim()) return [`${key} is required`];
  return [];
}

function requireArray(content, key, options = {}) {
  const value = content?.[key];
  if (!Array.isArray(value)) return [`${key} must be an array`];
  if (options.nonEmpty && value.length === 0) return [`${key} must not be empty`];
  return [];
}

function compactAuditInput(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > 72 ? `${text.slice(0, 69)}...` : text || "empty input";
}

function isSingleton(type){return ["tasks","task_queue","memory_inbox","sci_dashboard","diagnostics","startup_diagnostics","focus","check_in","graph_widget","location_globe","formula_scratchpad","strict_plan","priority_focus","input_history"].includes(type)}
const GREEK=new Set(["alpha","beta","gamma","delta","epsilon","theta","lambda","mu","pi","rho","sigma","tau","phi","omega"]);
const SIGNS=[[/\+\/-|\+-|\u00b1/g," \\pm "],[/<=|\u2264/g," \\le "],[/>=|\u2265/g," \\ge "],[/!=|\u2260/g," \\ne "],[/\*|\u00d7/g," \\cdot "],[/[\u2212\u2013\u2014]/g,"-"],[/\u00f7/g,"/"],[/\u00b2/g,"^2"],[/\u00b3/g,"^3"],[/\u03c0/g," pi "],[/\u221a\s*(?=\()/g,"sqrt"]];
// Plain typing as a student writes it, "x^2/4 + sqrt(x)", turned into LaTeX for the preview.
// Text that already uses LaTeX commands is left exactly as it is.
export function plainToLatex(value=""){
  const typed=String(value||"").slice(0,2000);
  if(/\\/.test(typed))return typed;
  let text=typed;
  for(const [from,to] of SIGNS)text=text.replace(from,to);
  const pairs={"(":")","{":"}","[":"]"};
  const convert=source=>{
    let at=0;
    const out=[];
    const inside=()=>{
      const open=source[at], close=pairs[open];
      let depth=0;
      for(let end=at;end<source.length;end+=1){
        if(source[end]===open)depth+=1;
        else if(source[end]===close && --depth===0){ const text=source.slice(at+1,end); at=end+1; return text; }
      }
      return null;
    };
    const skip=()=>{ while(source[at]===" ")at+=1; };
    // One piece: a number, a letter, a function with its brackets, or a group. "bare" is a group without its brackets.
    const piece=()=>{
      const rest=source.slice(at), command=/^\\[a-z]+ ?/.exec(rest), number=/^(?:\d+(?:\.\d+)?|\.\d+)/.exec(rest), word=/^[a-z]+/i.exec(rest);
      if(command){ at+=command[0].length; return { tex:command[0], sign:true }; }
      if(number){ at+=number[0].length; return { tex:number[0] }; }
      if(word){
        const name=/^(?:sqrt|abs|sin|cos|tan|sec|csc|cot|ln|log|exp)$/.test(word[0]) || GREEK.has(word[0]) ? word[0] : "";
        if(!name){
          // "distance" is a word. "4ac" and "xsin(x)" are letters next to each other.
          if(word[0].length>=4 && !/^[a-z]{1,2}(?:sqrt|abs|sin|cos|tan|ln|log|exp)$/i.test(word[0])){ at+=word[0].length; return { tex:`\\text{${word[0]}}` }; }
          const more=/^([a-z]{1,2})(?:sqrt|abs|sin|cos|tan|ln|log|exp)$/i.exec(word[0]);
          if(more){ at+=more[1].length; return { tex:more[1] }; }
          at+=1; return { tex:word[0][0] };
        }
        at+=name.length;
        if(GREEK.has(name))return { tex:`\\${name} ` };
        const before=at; skip();
        const body=source[at]==="(" ? inside() : null;
        if(body===null){ at=before; return name==="sqrt"||name==="abs" ? { tex:`\\text{${name}}` } : { tex:`\\${name} ` }; }
        return name==="sqrt" ? { tex:`\\sqrt{${convert(body)}}` } : name==="abs" ? { tex:`\\left|${convert(body)}\\right|` } : { tex:`\\${name}\\left(${convert(body)}\\right)` };
      }
      if("({[".includes(source[at])){
        const open=source[at], body=inside();
        if(body===null){ at+=1; return { tex:open==="{" ? "\\{" : open, sign:true }; }
        const bare=convert(body);
        return open==="{" ? { tex:`{${bare}}`, bare } : { tex:`\\left${open}${bare}\\right${pairs[open]}`, bare };
      }
      const bar=source[at]==="|" ? source.indexOf("|",at+1) : -1;
      if(bar>at+1){ const bare=convert(source.slice(at+1,bar)); at=bar+1; return { tex:`\\left|${bare}\\right|` }; }
      const char=source[at]; at+=1;
      return { tex:char==="}" ? "\\}" : /[#%&$]/.test(char) ? `\\${char}` : char, sign:true };
    };
    const power=()=>{
      let item=piece();
      while(source[at]==="^"||source[at]==="_"){
        const mark=source[at]; at+=1; skip();
        const minus=source[at]==="-" ? "-" : ""; if(minus)at+=1;
        if(at>=source.length)return { tex:`${item.tex}${mark}{${minus}}` };
        const next=mark==="^" && !minus ? power() : piece();
        item={ tex:`${item.tex}${mark}{${minus}${next.bare??next.tex}}` };
      }
      return item;
    };
    while(at<source.length){
      if(source[at]==="/" && out.some(item=>item.tex!==" ") && !out.filter(item=>item.tex!==" ").at(-1).sign){
        at+=1; skip();
        while(out.at(-1).tex===" ")out.pop();
        const top=[];
        while(out.length && !out.at(-1).sign && out.at(-1).tex!==" ")top.unshift(out.pop());
        const below=at<source.length ? power() : { tex:"" };
        out.push({ tex:`\\frac{${top.length===1 ? top[0].bare??top[0].tex : top.map(item=>item.tex).join("")}}{${below.bare??below.tex}}` });
      }else if(source[at]===" "||source[at]==="\n"){ out.push({ tex:" " }); at+=1; }
      else out.push(power());
    }
    return out.map(item=>item.tex).join("");
  };
  return convert(text);
}
export function latexToGraphExpression(value=""){
  let text=String(value||"").trim();
  if(!text)return "";
  text=text.replace(/\\left|\\right/g,"").replace(/\\[lr]?vert/g,"|");
  for(let i=0;i<4;i++){
    const next=text
      .replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g,"($1)/($2)")
      .replace(/\\sqrt\s*\{([^{}]+)\}/g,"sqrt($1)");
    if(next===text)break;
    text=next;
  }
  text=text
    .replace(/\\(?:operatorname\s*\{)?(sin|cos|tan|log|ln|exp)(?:\})?/g,"$1")
    .replace(/\\(?:cdot|times)/g,"*")
    .replace(/\\div/g,"/")
    .replace(/\\pi/g,"pi")
    .replace(/\\,/g," ")
    .replace(/[{}]/g,match=>match==="{"?"(":")")
    .replace(/\s+/g," ")
    .trim();
  // "y = ..." is drawn from its right side. "x^2 + y^2 = 1" is not, so it keeps its = and the graph says it cannot draw it.
  const left=text.includes("=") ? text.slice(0,text.lastIndexOf("=")) : "";
  if(text.includes("=") && !(/y/i.test(left) && /x/i.test(left) && !/^\W*d/i.test(left)))text=text.slice(text.lastIndexOf("=")+1).trim();
  return text.slice(0,500);
}
function normalizeGraphExpressions(value){
  const list=Array.isArray(value)?value:(typeof value==="string"?[{text:value}]:[]);
  return list.slice(0,12).map((item,i)=>({id:item.id||i+1,text:String(item.text||item.expression||"").trim(),color:item.color||graphSeriesStyle(i).color,dash:graphSeriesStyle(i).dash,visible:item.visible!==false,error:validateGraphExpr(item.text||item.expression||"")}));
}
function validateGraphExpr(text){
  const value=graphText(text);
  if(!value)return "";
  if(/[^0-9a-z+\-*/().,^| \t]/i.test(value) || (value.match(/[a-z]+/gi)||[]).some(word=>!graphNames(word)))return"AATA cannot graph this yet";
  const read=compileGraph(value);
  if(!read)return"Not finished yet";
  for(let step=0;step<=400;step+=1){ const near=step%2 ? -step : step; if(drawable(read(near/20)) || drawable(read(near*2+0.5)))return ""; }
  return"No real numbers to draw";
}
const GRAPH_TOKENS={sin:Math.sin,cos:Math.cos,tan:Math.tan,sqrt:Math.sqrt,abs:Math.abs,ln:Math.log,log:Math.log10,exp:Math.exp,pi:Math.PI,e:Math.E};
const drawable=value=>typeof value==="number" && Number.isFinite(value);
// What was typed, without "y =" and with typed symbols as plain ones.
function graphText(text){
  return String(text||"").replace(/^\s*(?:y|f\s*\(\s*x\s*\))\s*=/i,"").replace(/[\u2212\u2013\u2014]/g,"-").replace(/\u00d7|\u00b7/g,"*").replace(/\u00f7/g,"/").replace(/\u00b2/g,"^2").replace(/\u00b3/g,"^3").replace(/\u03c0/g,"pi").replace(/\u221a/g,"sqrt").replace(/\*\*/g,"^").trim();
}
// Letters typed together: "xsin" is x times sin. Null when a part is not known.
function graphNames(word){
  const names=[]; let rest=word.toLowerCase();
  while(rest){
    const name=["sqrt","sin","cos","tan","abs","log","exp","ln","pi","x","e"].find(item=>rest.startsWith(item));
    if(!name)return null;
    names.push(name); rest=rest.slice(name.length);
  }
  return names;
}
const compiledGraphs=new Map();
// Reads an equation with the usual rules: -x^2 is -(x^2), 2^3^2 is 2^(3^2), 2x is 2*x, |x| is abs(x).
// Gives a function of x, or null when the text is not a whole equation. Nothing typed is ever run as code.
function compileGraph(text){
  const value=graphText(text).slice(0,500);
  if(compiledGraphs.has(value))return compiledGraphs.get(value);
  let read=null;
  try{ read=parseGraph(value); }catch{ /* Not a whole equation yet. */ }
  if(compiledGraphs.size>200)compiledGraphs.clear();
  compiledGraphs.set(value,read);
  return read;
}
function parseGraph(value){
  const tokens=[];
  for(const [part] of value.matchAll(/\d+(?:\.\d*)?|\.\d+|[a-z]+|\S/gi)){
    if(/^[a-z]/i.test(part)){ const names=graphNames(part); if(!names)throw new Error("unknown name"); tokens.push(...names); }
    else tokens.push(part);
  }
  let at=0;
  const wrong=()=>{ throw new Error("not finished"); };
  const isValue=token=>token!==undefined && /^[\da-z.(]/i.test(token);
  // bars: inside |...| the next | closes it instead of starting a new one.
  const sum=bars=>{
    let left=product(bars);
    while(tokens[at]==="+"||tokens[at]==="-"){ const minus=tokens[at++]==="-", a=left, b=product(bars); left=minus ? x=>a(x)-b(x) : x=>a(x)+b(x); }
    return left;
  };
  const product=bars=>{
    let left=signed(bars);
    for(;;){
      const token=tokens[at], a=left;
      if(token==="*"||token==="/"){ at+=1; const b=signed(bars); left=token==="*" ? x=>a(x)*b(x) : x=>a(x)/b(x); }
      else if(isValue(token) || token==="|" && !bars){ const b=raised(bars); left=x=>a(x)*b(x); }
      else return left;
    }
  };
  const signed=bars=>{
    if(tokens[at]==="-"){ at+=1; const a=signed(bars); return x=>-a(x); }
    if(tokens[at]==="+"){ at+=1; return signed(bars); }
    return raised(bars);
  };
  const raised=bars=>{
    const base=single(bars);
    if(tokens[at]!=="^")return base;
    at+=1;
    const power=signed(bars);
    return x=>base(x)**power(x);
  };
  const single=bars=>{
    const token=tokens[at++];
    if(token===undefined)return wrong();
    if(/^[\d.]/.test(token)){ const number=Number(token); return Number.isFinite(number) ? ()=>number : wrong(); }
    if(token==="x")return x=>x;
    if(token==="("){ const a=sum(false); if(tokens[at++]!==")")wrong(); return a; }
    if(token==="|"){ const a=sum(true); if(tokens[at++]!=="|")wrong(); return x=>Math.abs(a(x)); }
    const known=GRAPH_TOKENS[token];
    if(typeof known==="number")return ()=>known;
    if(typeof known!=="function")return wrong();
    // sin^2(x) is (sin x)^2, and "sin 2x" takes the whole 2x.
    let power=null;
    const inverse={sin:Math.asin,cos:Math.acos,tan:Math.atan}[token];
    if(inverse && tokens[at]==="^" && tokens[at+1]==="-" && tokens[at+2]==="1"){ at+=3; const a=single(bars); return x=>inverse(a(x)); }
    if(tokens[at]==="^"){ at+=1; power=tokens[at]==="-" ? (at+=1,(a=>x=>-a(x))(single(bars))) : single(bars); }
    let inner;
    if(tokens[at]==="(")inner=single(bars);
    else{
      inner=raised(bars);
      while(isValue(tokens[at]) && typeof GRAPH_TOKENS[tokens[at]]!=="function"){ const a=inner, b=raised(bars); inner=x=>a(x)*b(x); }
    }
    return power ? x=>known(inner(x))**power(x) : x=>known(inner(x));
  };
  const read=sum(false);
  return at===tokens.length ? read : wrong();
}
export function safeGraphEval(expr,x){
  const value=compileGraph(expr)?.(x);
  return drawable(value) ? value : null;
}

// Sample the supplied expression with the same sandboxed evaluator the grapher uses, and
// return null (draw nothing) rather than inventing a curve when it will not evaluate.
export function conceptEquationPath(equation,width=220,height=120){
  const expr=latexToGraphExpression(String(equation||""));
  if(!expr||validateGraphExpr(expr))return null;
  const steps=110, xMin=-6, xMax=6;
  const samples=[];
  for(let i=0;i<=steps;i++){
    const x=xMin+(i/steps)*(xMax-xMin);
    const y=safeGraphEval(expr,x);
    samples.push(y===null?null:{x,y});
  }
  const finite=samples.filter(Boolean);
  if(finite.length<steps*0.5)return null;
  const ys=finite.map(p=>p.y);
  const yMin=Math.min(...ys), yMax=Math.max(...ys);
  const span=(yMax-yMin)||1;
  const pad=8;
  let path="", pen=false;
  for(const sample of samples){
    if(!sample){pen=false;continue;}
    const cx=pad+((sample.x-xMin)/(xMax-xMin))*(width-pad*2);
    const cy=height-pad-((sample.y-yMin)/span)*(height-pad*2);
    path+=`${pen?"L":"M"}${cx.toFixed(1)} ${cy.toFixed(1)} `;
    pen=true;
  }
  return path.trim()||null;
}

// Every other renderer here bounds its list (.slice(0,6), .slice(0,7)); these did not, so
// a 5,000-entry timeline built 5,000 DOM nodes in one card. Cap, and say so on screen
// rather than truncating silently — a visual that quietly drops data is a lying visual.
const VISUAL_MAX_EVENTS = 60;
const VISUAL_MAX_STEPS = 50;
const VISUAL_MAX_VECTORS = 12;

function truncationNote(total,shown){
  return total>shown ? `<p class="visual-note">Showing the first ${shown} of ${total}.</p>` : "";
}

function renderVisualTimeline(allEvents=[]){
  const events=allEvents.slice(0,VISUAL_MAX_EVENTS);
  const note=truncationNote(allEvents.length,events.length);
  const parsed=events.map(e=>({...e,stamp:Date.parse(e.date)}));
  const dated=parsed.filter(e=>Number.isFinite(e.stamp));
  // Fall back to even spacing when the labels are not real dates (eras, "Q3", "Step 2"),
  // rather than dropping the entries or pretending to know their spacing.
  const scaled=dated.length===parsed.length&&dated.length>1;
  const min=scaled?Math.min(...dated.map(e=>e.stamp)):0;
  const max=scaled?Math.max(...dated.map(e=>e.stamp)):1;
  const span=(max-min)||1;
  return `<div class="visual-timeline">
    <div class="visual-timeline-track" role="list">${parsed.map((e,i)=>{
      const pct=scaled?((e.stamp-min)/span)*100:(parsed.length===1?0:(i/(parsed.length-1))*100);
      return `<div class="visual-timeline-node" role="listitem" style="--at:${pct.toFixed(2)}%"><i></i><b>${esc(e.date)}</b><span>${esc(e.label)}</span>${e.detail?`<em>${esc(e.detail)}</em>`:""}</div>`;
    }).join("")}</div>
    <p class="visual-note">${scaled?"Spaced by actual date":"Evenly spaced — entries are not parseable dates"}</p>
    ${note}
  </div>`;
}

function renderVisualSequence(allSteps=[]){
  const steps=allSteps.slice(0,VISUAL_MAX_STEPS);
  return `<ol class="visual-sequence">${steps.map(s=>`<li><b>${esc(s.label)}</b>${s.detail?`<span>${esc(s.detail)}</span>`:""}${s.note?`<code>${esc(s.note)}</code>`:""}</li>`).join("")}</ol>${truncationNote(allSteps.length,steps.length)}`;
}

function renderVisualVectors(allVectors=[]){
  const vectors=allVectors.slice(0,VISUAL_MAX_VECTORS);
  const size=200, cx=size/2, cy=size/2;
  const max=Math.max(...vectors.map(v=>Math.abs(v.magnitude)),1);
  const scale=(size/2-26)/max;
  const arrows=vectors.map((v,i)=>{
    const rad=(v.angle*Math.PI)/180;
    const ex=cx+Math.cos(rad)*v.magnitude*scale;
    const ey=cy-Math.sin(rad)*v.magnitude*scale;
    return `<line x1="${cx}" y1="${cy}" x2="${ex.toFixed(1)}" y2="${ey.toFixed(1)}" stroke="${esc(v.color)}" stroke-width="2" marker-end="url(#vec-arrow-${i})"/>
      <defs><marker id="vec-arrow-${i}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="${esc(v.color)}"/></marker></defs>
      <text x="${ex.toFixed(1)}" y="${(ey-6).toFixed(1)}" fill="${esc(v.color)}" font-size="9" text-anchor="middle">${esc(v.label)}</text>`;
  }).join("");
  // The resultant is computed from the components, not asserted — and from *every* vector,
  // not just the ones the diagram had room to draw. Summing only the drawn subset would
  // print a confidently wrong number for the system.
  const rx=allVectors.reduce((sum,v)=>sum+Math.cos((v.angle*Math.PI)/180)*v.magnitude,0);
  const ry=allVectors.reduce((sum,v)=>sum+Math.sin((v.angle*Math.PI)/180)*v.magnitude,0);
  const resultant=Math.hypot(rx,ry);
  const resultantAngle=(Math.atan2(ry,rx)*180)/Math.PI;
  return `<div class="visual-vectors"><svg viewBox="0 0 ${size} ${size}" role="img" aria-label="Vector diagram">
    <line x1="10" y1="${cy}" x2="${size-10}" y2="${cy}" stroke="#3a3128"/><line x1="${cx}" y1="10" x2="${cx}" y2="${size-10}" stroke="#3a3128"/>
    ${arrows}</svg>
    <div class="visual-readout"><div><span>Resultant</span><b>${resultant.toFixed(2)}</b></div><div><span>Direction</span><b>${resultantAngle.toFixed(1)}°</b></div></div>
    ${allVectors.length>vectors.length?`<p class="visual-note">Drawing the first ${vectors.length} of ${allVectors.length} arrows; the resultant covers all ${allVectors.length}.</p>`:""}
  </div>`;
}

// Single source of truth for the kinematics: the readout and the drawn trajectory both
// derive from this, so the numbers on the card can never drift from the curve above them.
export function projectileMetrics(motion){
  if(!motion)return null;
  const gravity=Number(motion.gravity);
  const speed=Number(motion.speed);
  const angle=Number(motion.angle);
  if(!(gravity>0)||!Number.isFinite(speed)||speed<=0||!Number.isFinite(angle))return null;
  const height=Math.max(0,Number(motion.height)||0);
  const rad=(angle*Math.PI)/180;
  const vx=speed*Math.cos(rad), vy=speed*Math.sin(rad);
  const flight=(vy+Math.sqrt(Math.max(0,vy*vy+2*gravity*height)))/gravity;
  return { vx, vy, gravity, height, flight, range:vx*flight, peak:height+(vy*vy)/(2*gravity) };
}

export function projectilePosition(metrics,t){
  const clamped=Math.max(0,Math.min(t,metrics.flight));
  return { x:metrics.vx*clamped, y:metrics.height+metrics.vy*clamped-0.5*metrics.gravity*clamped*clamped };
}

// The animation's stop decision, pulled out of the rAF closure so it can be asserted in
// the test suite. requestAnimationFrame is throttled in hidden tabs, which makes the loop
// itself impossible to time reliably from an automated browser session — so the rule that
// the loop ends at landing is verified here instead of by watching the clock.
export function motionAnimationDone(metrics,elapsed){
  if(!metrics||!Number.isFinite(elapsed))return true;
  return elapsed>=metrics.flight;
}

function renderVisualMotion(motion,widgetId){
  const metrics=projectileMetrics(motion);
  if(!metrics)return `<p class="muted">Needs a launch speed and angle to plot real motion.</p>`;
  const { flight, range, peak }=metrics;
  return `<div class="visual-motion"><canvas data-motion-canvas="${esc(widgetId||"")}"></canvas>
    <div class="visual-readout">
      <div><span>Range</span><b>${range.toFixed(2)} m</b></div>
      <div><span>Peak</span><b>${peak.toFixed(2)} m</b></div>
      <div><span>Airtime</span><b>${flight.toFixed(2)} s</b></div>
    </div>
    <div class="btn-row"><button type="button" class="mini-action" data-motion-action="replay">Replay</button><span class="visual-note">v₀ ${motion.speed} m/s · ${motion.angle}° · g ${motion.gravity} m/s²</span></div>
  </div>`;
}

function renderVisualStructure3d(widgetId){
  return `<div class="visual-structure"><canvas data-structure-canvas="${esc(widgetId||"")}"></canvas><p class="visual-note">Drag to rotate</p></div>`;
}

// Isometric-style projection with a yaw the user can drag. Points are drawn once per
// interaction rather than on an animation loop, so an idle 3D card costs nothing.
export function projectPoint3d(point,yaw,pitch,scale,cx,cy){
  const cosY=Math.cos(yaw), sinY=Math.sin(yaw);
  const x1=point.x*cosY-point.z*sinY;
  const z1=point.x*sinY+point.z*cosY;
  const cosP=Math.cos(pitch), sinP=Math.sin(pitch);
  const y1=point.y*cosP-z1*sinP;
  const depth=point.y*sinP+z1*cosP;
  return { sx:cx+x1*scale, sy:cy-y1*scale, depth };
}

function drawStructure3d(canvas,content,state){
  const ctx=canvas.getContext("2d"); if(!ctx)return;
  const w=canvas.width,h=canvas.height,dpr=Math.max(1,window.devicePixelRatio||1);
  ctx.setTransform(1,0,0,1,0,0); ctx.fillStyle="#120f0c"; ctx.fillRect(0,0,w,h);
  const points=content.points3d||[];
  if(!points.length)return;
  const extent=Math.max(...points.flatMap(p=>[Math.abs(p.x),Math.abs(p.y),Math.abs(p.z)]),1);
  const scale=(Math.min(w,h)/2-26*dpr)/extent;
  const projected=points.map(p=>projectPoint3d(p,state.yaw,state.pitch,scale,w/2,h/2));
  ctx.strokeStyle="#5c4f42"; ctx.lineWidth=1.2*dpr;
  for(const [a,b] of content.edges3d||[]){
    ctx.beginPath(); ctx.moveTo(projected[a].sx,projected[a].sy); ctx.lineTo(projected[b].sx,projected[b].sy); ctx.stroke();
  }
  const order=projected.map((p,i)=>({p,i})).sort((a,b)=>a.p.depth-b.p.depth);
  ctx.font=`${12*dpr}px JetBrains Mono, monospace`; ctx.textAlign="center";
  for(const {p,i} of order){
    ctx.fillStyle="#c7b88a"; ctx.beginPath(); ctx.arc(p.sx,p.sy,3.4*dpr,0,Math.PI*2); ctx.fill();
    const label=points[i].label;
    if(label){ ctx.fillStyle="#c4b9a8"; ctx.fillText(label,p.sx,p.sy-8*dpr); }
  }
}

function drawMotionFrame(canvas,metrics,elapsed){
  const ctx=canvas.getContext("2d"); if(!ctx||!metrics)return 0;
  const w=canvas.width,h=canvas.height,dpr=Math.max(1,window.devicePixelRatio||1);
  const range=Math.max(metrics.range,0.001), peak=Math.max(metrics.peak,0.001);
  const pad=18*dpr;
  const toCanvas=(x,y)=>({cx:pad+(x/range)*(w-pad*2), cy:h-pad-(y/peak)*(h-pad*2)});
  ctx.setTransform(1,0,0,1,0,0); ctx.fillStyle="#120f0c"; ctx.fillRect(0,0,w,h);
  ctx.strokeStyle="#3a3128"; ctx.lineWidth=1*dpr;
  ctx.beginPath(); ctx.moveTo(pad,h-pad); ctx.lineTo(w-pad,h-pad); ctx.stroke();
  ctx.strokeStyle="#5c4f42"; ctx.lineWidth=1.4*dpr; ctx.beginPath();
  for(let i=0;i<=120;i++){
    const point=projectilePosition(metrics,(i/120)*metrics.flight);
    const p=toCanvas(point.x,point.y);
    i?ctx.lineTo(p.cx,p.cy):ctx.moveTo(p.cx,p.cy);
  }
  ctx.stroke();
  const current=projectilePosition(metrics,elapsed);
  const pos=toCanvas(current.x,current.y);
  ctx.fillStyle="#c7b88a"; ctx.beginPath(); ctx.arc(pos.cx,pos.cy,4.5*dpr,0,Math.PI*2); ctx.fill();
  return metrics.flight;
}

function drawGraphCanvas(canvas,c){
  const ctx=canvas.getContext("2d"); if(!ctx)return;
  const w=canvas.width,h=canvas.height,dpr=Math.max(1,window.devicePixelRatio||1), state=c.graphState||{viewX:[-8,8],viewY:[-5,5]};
  ctx.setTransform(1,0,0,1,0,0); ctx.fillStyle="#120f0c"; ctx.fillRect(0,0,w,h);
  const toCanvas=(x,y)=>({cx:((x-state.viewX[0])/(state.viewX[1]-state.viewX[0]))*w,cy:h-((y-state.viewY[0])/(state.viewY[1]-state.viewY[0]))*h});
  const step=niceGraphStep((state.viewX[1]-state.viewX[0])/8);
  const sx=Math.ceil(state.viewX[0]/step)*step, sy=Math.ceil(state.viewY[0]/step)*step;
  ctx.fillStyle="#211b16";
  for(let gx=sx;gx<=state.viewX[1];gx+=step)for(let gy=sy;gy<=state.viewY[1];gy+=step){const p=toCanvas(gx,gy);ctx.fillRect(p.cx-.8*dpr,p.cy-.8*dpr,1.6*dpr,1.6*dpr);}
  const origin=toCanvas(0,0); ctx.strokeStyle="#3a3128"; ctx.lineWidth=1*dpr; ctx.beginPath(); if(origin.cy>=0&&origin.cy<=h){ctx.moveTo(0,origin.cy);ctx.lineTo(w,origin.cy);} if(origin.cx>=0&&origin.cx<=w){ctx.moveTo(origin.cx,0);ctx.lineTo(origin.cx,h);} ctx.stroke();
  ctx.fillStyle="#a89d8c"; ctx.font=`${12*dpr}px JetBrains Mono, monospace`; ctx.textAlign="center";
  for(let gx=sx;gx<=state.viewX[1];gx+=step){ if(Math.abs(gx)<step*.1)continue; const p=toCanvas(gx,0); if(!graphLabelFits(p.cx,w,12*dpr))continue; ctx.fillText(formatGraphNum(gx),p.cx,Math.min(Math.max(p.cy+15*dpr,12*dpr),h-4*dpr));}
  ctx.textAlign="right";
  for(let gy=sy;gy<=state.viewY[1];gy+=step){ if(Math.abs(gy)<step*.1)continue; const p=toCanvas(0,gy); if(!graphLabelFits(p.cy,h,8*dpr))continue; ctx.fillText(formatGraphNum(gy),Math.min(Math.max(p.cx-4*dpr,20*dpr),w-4*dpr),p.cy+3*dpr);}
  for(const expr of c.expressions||[]){ if(expr.visible===false||!expr.text||expr.error)continue; ctx.strokeStyle=expr.color; ctx.lineWidth=1.8*dpr; ctx.lineJoin="round"; ctx.lineCap="round"; ctx.setLineDash((expr.dash||[]).map(v=>v*dpr)); ctx.shadowColor=expr.color; ctx.shadowBlur=4*dpr; ctx.beginPath(); let down=false,prev=null; const steps=Math.min(1400,Math.max(360,Math.floor(w*1.5))); for(let i=0;i<=steps;i++){ const x=state.viewX[0]+(i/steps)*(state.viewX[1]-state.viewX[0]); const y=safeGraphEval(expr.text,x); if(y===null){down=false;prev=null;continue;} const p=toCanvas(x,y); if(prev!==null&&Math.abs(y-prev)>(state.viewY[1]-state.viewY[0])*2)down=false; if(!down){ctx.moveTo(p.cx,p.cy);down=true;} else ctx.lineTo(p.cx,p.cy); prev=y;} ctx.stroke(); ctx.setLineDash([]); ctx.shadowBlur=0; }
  if(origin.cx>=0&&origin.cx<=w&&origin.cy>=0&&origin.cy<=h){ctx.fillStyle="#a89d8c";ctx.beginPath();ctx.arc(origin.cx,origin.cy,2*dpr,0,Math.PI*2);ctx.fill();}
}
// A number at the very edge would be cut in half: "-8" would read "8".
export function graphLabelFits(at,size,room){ return at>=room && at<=size-room; }
function niceGraphStep(approx){const pow=Math.pow(10,Math.floor(Math.log10(Math.max(.0001,approx))));const frac=approx/pow;if(frac<1.5)return pow;if(frac<3.5)return 2*pow;if(frac<7.5)return 5*pow;return 10*pow;}
function formatGraphNum(n){return Number.isInteger(n)||Math.abs(n)>=1?parseFloat(Number(n).toPrecision(4)).toString():Number(n).toPrecision(2)}
function researchFindings(text){return String(text||"").split(/\n{2,}|(?<=\.)\s+(?=[A-Z])/).map(x=>x.replace(/^[-*\d. ]+/,"").trim()).filter(Boolean).slice(0,6)}
function renderMetricBody(c){
  const variant=String(c.variant||"line");
  if(variant==="bar") return renderMetricBars(c.bars||[]);
  if(variant==="donut") return renderMetricDonut(c.segments||[]);
  if(variant==="dependency") return renderMetricDependency(c.nodes||[]);
  return renderMetricLine(c.points||[],c.budget||[]);
}
function renderMetricLine(points=[],budget=[]){
  const series=points;
  return `<div class="metric-line-chart"><svg viewBox="0 0 320 150" aria-hidden="true"><path d="M18 118 H302 M18 82 H302 M18 46 H302" class="metric-grid-lines"></path>${budget.length?`<polyline class="metric-budget-line" points="${esc(metricPolyline(budget))}"></polyline>`:""}<polyline class="metric-main-line" points="${esc(metricPolyline(series))}"></polyline>${series.slice(-3,-1).map((_,i)=>{const p=metricPoint(series,series.length-3+i);return`<circle cx="${p.x}" cy="${p.y}" r="4"></circle>`}).join("")}</svg></div>`;
}
function renderMetricBars(bars=[]){
  const items=bars;
  const max=Math.max(1,...items.map(item=>Number(item.value)||0));
  return `<div class="metric-bars-chart">${items.map(item=>`<div><b>${esc(item.value??0)}</b><i style="height:${Math.max(0,Math.min(100,(Number(item.value)||0)/max*100))}px"></i><span>${esc(item.label||"")}</span></div>`).join("")}</div>`;
}
function renderMetricDonut(segments=[]){
  const items=segments;
  const total=Math.max(1,items.reduce((sum,item)=>sum+(Number(item.value)||0),0));
  let cursor=0;
  const gradient=items.map(item=>{const start=cursor; const pct=((Number(item.value)||0)/total)*100; cursor+=pct; return `${safeMetricColor(item.color)} ${start.toFixed(2)}% ${cursor.toFixed(2)}%`;}).join(", ");
  return `<div class="metric-donut-chart"><div class="metric-donut-ring" style="--donut:${esc(gradient)}"><b>${esc(Math.round((Number(items[0]?.value)||0)/total*100))}%</b></div><div class="metric-donut-legend">${items.map(item=>`<span><i style="background:${safeMetricColor(item.color)}"></i>${esc(item.label||"Segment")}<b>${esc(item.value||0)}</b></span>`).join("")}</div></div>`;
}
function renderMetricDependency(nodes=[]){
  const list=nodes;
  const positions={CORE:[50,18],VERA:[24,55],EXEC:[76,55],WEB:[14,82],MEM:[36,82],CAL:[64,82],LOG:[86,82]};
  const edges=[["CORE","VERA"],["CORE","EXEC"],["VERA","EXEC"],["VERA","WEB"],["VERA","MEM"],["EXEC","CAL"],["EXEC","LOG"]];
  return `<div class="metric-dependency-chart"><svg viewBox="0 0 100 100" aria-hidden="true">${edges.map(([a,b])=>positions[a]&&positions[b]?`<line x1="${positions[a][0]}" y1="${positions[a][1]}" x2="${positions[b][0]}" y2="${positions[b][1]}"></line>`:"").join("")}${list.map((node,i)=>{const p=positions[node]||[18+(i%4)*22,35+Math.floor(i/4)*26];return`<g><circle cx="${p[0]}" cy="${p[1]}" r="7"></circle><text x="${p[0]}" y="${p[1]+1.5}">${esc(node)}</text></g>`}).join("")}</svg></div>`;
}
function metricPolyline(values){
  return values.map((_,i)=>metricPoint(values,i)).map(p=>`${p.x},${p.y}`).join(" ");
}
function metricPoint(values,index){
  const nums=values.map(v=>Number(v)||0);
  const min=Math.min(...nums), max=Math.max(...nums), span=Math.max(1,max-min);
  const x=18+(index/Math.max(1,nums.length-1))*284;
  const y=124-((nums[index]-min)/span)*94;
  return {x:Number(x.toFixed(1)),y:Number(y.toFixed(1))};
}
function safeMetricColor(color){
  const value=String(color||"#c7b88a").trim();
  return /^#[0-9a-f]{3,8}$/i.test(value) ? value : "#c7b88a";
}
function defaultUpdateKey(type, content = {}, title = "") {
  if (type === "study_route") return `study_route:${content.fileId || title}`;
  if (type === "metric_graph" && title) return `metric_graph:${title}`;
  if (type === "file_workspace" && (content.sourceKey || content.fileId)) return `file_workspace:${content.sourceKey || content.fileId}`;
  if (type === "file_teach" && content.fileId) return `file_teach:${content.fileId}`;
  if (type === "file_quiz" && content.fileId) return `file_quiz:${content.fileId}:${content.scopeLabel || "all"}`;
  if (type === "file_answer" && content.fileId) return `file_answer:${content.fileId}:${String(content.query || "").toLowerCase().slice(0, 80)}`;
  if (type === "file_mastery" && content.fileId) return `file_mastery:${content.fileId}`;
  if (type === "schedule_review" && content.fileId) return `schedule_review:${content.fileId}`;
  if (type === "search_enhanced" && content.query) return `search_enhanced:${content.mode || "web_search"}:${content.query}`;
  if (type === "weather" && content.location) return `weather:${content.location}`;
  if (type === "location_globe") return "location_globe:active";
  if (type === "tool_result" && content.url) return `tool_result:${content.url}`;
  return "";
}

export function renderWidgetSpec(spec = {}) {
  const components = Array.isArray(spec.components) ? spec.components : [];
  return `<div class="system-card aata-card-body widget-spec ${esc(spec.type || "")}">${components.map(renderSpecComponent).join("")}</div>`;
}

function renderSpecComponent(component = {}) {
  const kind = component.kind || "text";
  if (kind === "header") return `<div class="card-title">${esc(component.text || "")}</div>`;
  if (kind === "code") return `<pre class="code-block"><code>${esc(component.text || "")}</code></pre>`;
  if (kind === "list") return `<div class="diagnostics-list">${(component.items || []).map(item => `<p class="muted">• ${esc(item)}</p>`).join("")}</div>`;
  if (kind === "actions") return `<div class="aata-widget-footer">${(component.buttons || []).map((btn, i, all) => `<button type="button" class="action-btn ${btn.style === "danger" ? "danger" : btn === all.find(item => item.style === "primary") ? "primary" : "secondary"}" data-follow-up="${esc(btn.prompt || "")}">${esc(btn.label || "Open")}</button>`).join("")}</div>`;
  return `<p>${esc(component.text || "")}</p>`;
}

export function scoreQuizAnswer(userAnswer, expectedAnswer, rubric = "", options = {}) {
  const questionType = String(options?.questionType || "").toLowerCase();
  if (questionType === "code_trace" || (!questionType && looksLikeCode(expectedAnswer))) {
    return scoreCodeAnswer(userAnswer, expectedAnswer, rubric);
  }
  const userTokens = answerTokens(userAnswer);
  const expectedTokens = answerTokens(`${expectedAnswer} ${rubric} ${(options.keyPoints || []).join(" ")}`);
  const topicTokens = answerTokens(options.topic || "");
  if (!userTokens.length) return { score: 0, feedback: "No answer was entered." };
  if (!expectedTokens.length) {
    const score = userTokens.length >= 12 ? 0.72 : 0.42;
    return { score, feedback: score >= 0.72 ? "Reasonable recall length. Review the file to confirm details." : "Add more specific detail from the file." };
  }
  const expandedUser = expandAnswerTokens(userTokens);
  const expandedExpected = expandAnswerTokens(expectedTokens);
  const expandedTopic = expandAnswerTokens(topicTokens);
  const uniqueExpected = new Set(expectedTokens);
  const directHits = userTokens.filter(token => uniqueExpected.has(token)).length;
  const conceptHits = [...expandedUser].filter(token => expandedExpected.has(token) || [...expandedExpected].some(expected => sharedStem(token, expected))).length;
  const semanticHits = [...uniqueExpected].filter(token => expandedUser.has(token) || [...expandedUser].some(user => sharedStem(token, user))).length;
  const directCoverage = directHits / Math.max(1, Math.min(uniqueExpected.size, 8));
  const conceptCoverage = Math.max(
    conceptHits / Math.max(1, Math.min(expandedExpected.size, 22)),
    semanticHits / Math.max(1, Math.min(uniqueExpected.size, 5))
  );
  const topicHits = [...expandedTopic].filter(token => expandedUser.has(token) || [...expandedUser].some(user => sharedStem(token, user))).length;
  const topicCoverage = expandedTopic.size ? topicHits / expandedTopic.size : conceptCoverage;
  const lengthSignal = Math.min(1, userTokens.length / 10);
  const answerText = String(userAnswer || "").toLowerCase();
  const typeSignal = questionType === "application"
    ? (/\b(for example|such as|suppose|imagine|when|if|scenario)\b/.test(answerText) || userTokens.length >= 12 ? 1 : 0.25)
    : questionType === "compare"
      ? (/\b(unlike|whereas|while|difference|compared|but|however)\b/.test(answerText) && userTokens.length >= 8 ? 1 : 0.35)
      : userTokens.length >= 6 ? 1 : 0.35;
  const shortPenalty = userTokens.length < 4 ? 0.2 : 0;
  const stuffPenalty = userTokens.length > 70 && directCoverage < 0.35 ? 0.12 : 0;
  const weighted = questionType === "application"
    ? directCoverage * 0.1 + conceptCoverage * 0.2 + topicCoverage * 0.35 + lengthSignal * 0.15 + typeSignal * 0.2
    : directCoverage * 0.2 + conceptCoverage * 0.3 + topicCoverage * 0.25 + lengthSignal * 0.1 + typeSignal * 0.15;
  let score = Math.max(0, Math.min(1, weighted - shortPenalty - stuffPenalty));
  if (directCoverage === 0 && conceptCoverage < 0.08 && topicCoverage === 0) score = Math.min(score, userTokens.length >= 14 ? 0.35 : 0.18);
  const keyPoints=[...new Set((options.keyPoints || expectedTokens).map(point=>String(point).toLowerCase()).filter(Boolean))].slice(0,8);
  const missedKeyPoints=keyPoints.filter(point=>![...expandedUser].some(token=>token===point || sharedStem(token,point))).slice(0,5);
  const misconception=score >= 0.72 ? "" : directCoverage === 0 && conceptCoverage < 0.08 ? "The answer does not yet connect to the source definition." : missedKeyPoints.length ? `Missing ${missedKeyPoints.join(", ")}.` : questionType === "application" ? "The example is not yet tied back to the source rule." : "The core idea is present, but the explanation is incomplete.";
  const remediation=score >= 0.72 ? "Add one precise source detail on the next review." : missedKeyPoints.length ? `Re-read ${missedKeyPoints.slice(0,3).join(", ")}, close the source, and answer again in one or two sentences.` : "Read the cited source once, then retry without looking.";
  if (score >= 0.82) return { score, feedback: "Strong recall. You hit the key ideas and gave enough detail.", missedKeyPoints, misconception, remediation };
  if (score >= 0.72) return { score, feedback: "Good enough for now. Tighten it with one more file-specific detail.", missedKeyPoints, misconception, remediation };
  if (score >= 0.45) return { score, feedback: "Partly there. Correct the identified gap, then explain it again without looking.", missedKeyPoints, misconception, remediation };
  return { score, feedback: "Weak recall logged. Re-teach this topic, then retry with a fresh example.", missedKeyPoints, misconception, remediation };
}

export function mergeQuizGrades(deterministic = {}, semantic = null) {
  const localScore=Math.max(0,Math.min(1,Number(deterministic.score || 0)));
  if(!semantic?.ok || !Number.isFinite(Number(semantic.score)))return {...deterministic,score:localScore,gradingMode:"deterministic"};
  const semanticScore=Math.max(0,Math.min(1,Number(semantic.score)));
  // The AI reads the meaning, so its grade decides. Matching words only moves it a little, and
  // never from one result (correct, partly, weak) to another.
  const [low,high]=semanticScore>=0.72 ? [0.72,1] : semanticScore>=0.45 ? [0.45,0.719] : [0,0.449];
  const score=Math.max(low,Math.min(high,semanticScore+Math.max(-0.05,Math.min(0.05,(localScore-semanticScore)*0.1))));
  // Only what the grader wrote is shown. The word check would call a right answer in other words "missing".
  const right=score>=0.72, said=value=>right ? "" : String(value || "");
  return {
    ...deterministic,
    score,
    feedback:String(semantic.feedback || ""),
    missedKeyPoints:right || !Array.isArray(semantic.missedKeyPoints) ? [] : semantic.missedKeyPoints,
    misconception:said(semantic.misconception),
    remediation:said(semantic.remediation),
    correction:said(semantic.correction),
    gradingMode:"semantic+deterministic",
    semanticScore,
    deterministicScore:localScore,
    modelInfo:semantic.model_info || null
  };
}

function sharedStem(left = "", right = "") {
  const a = String(left).replace(/(?:ing|tion|ions|ed|es|s)$/i, "");
  const b = String(right).replace(/(?:ing|tion|ions|ed|es|s)$/i, "");
  return a.length >= 5 && b.length >= 5 && (a === b || a.startsWith(b) || b.startsWith(a));
}

function looksLikeCode(value = "") {
  const text = String(value || "");
  if (/```|^\s*(?:def|class|function|import|from\s+\S+\s+import)\b/m.test(text)) return true;
  const keywords = text.match(/\b(?:public|private|protected|static|void|def|class|for|if|while|return|import|function|const|let|var|new)\b/g) || [];
  const structuralSyntax = /[{};]|=>|===|!==|\+\+|--|\b\w+\s*\([^\n)]*\)\s*\{/.test(text);
  return structuralSyntax && keywords.length >= 2;
}

function scoreCodeAnswer(userAnswer, expectedAnswer, rubric = "") {
  const user = normalizeCodeForScore(userAnswer);
  const expected = normalizeCodeForScore(`${expectedAnswer}\n${rubric}`);
  if (!user) return { score: 0, feedback: "No code answer was entered." };
  const keywords = ["public","private","static","void","def","class","for","if","while","return","import","function","const","let","var","new"].filter(k => expected.includes(k));
  const keywordScore = keywords.length ? keywords.filter(k => user.includes(k)).length / keywords.length : 0.55;
  const braceScore = braceBalance(userAnswer) ? 0.18 : 0;
  const structureScore = sharedCodeStructure(user, expected);
  const lengthSignal = Math.min(1, user.length / Math.max(20, Math.min(expected.length, 180)));
  const score = Math.max(0, Math.min(1, keywordScore * 0.45 + structureScore * 0.27 + braceScore + lengthSignal * 0.1));
  if (score >= 0.82) return { score, feedback: "Strong code answer. The key syntax and structure are present." };
  if (score >= 0.72) return { score, feedback: "Good code answer. Check one edge case or missing syntax detail." };
  if (score >= 0.45) return { score, feedback: "Partly correct. Compare the control flow and required keywords." };
  return { score, feedback: "Weak code recall logged. Re-trace the snippet and retry." };
}

function normalizeCodeForScore(value = "") {
  return String(value || "").toLowerCase().replace(/\s+/g, " ").replace(/[()[\]{};,]/g, " ").replace(/\s+/g, " ").trim();
}

function braceBalance(value = "") {
  const pairs = [["{","}"], ["(",")"], ["[","]"]];
  return pairs.every(([open, close]) => (String(value).match(new RegExp(`\\${open}`, "g")) || []).length === (String(value).match(new RegExp(`\\${close}`, "g")) || []).length);
}

function sharedCodeStructure(user = "", expected = "") {
  const expectedTokens = new Set(answerTokens(expected));
  if (!expectedTokens.size) return 0.5;
  const hits = answerTokens(user).filter(token => expectedTokens.has(token)).length;
  return hits / Math.max(1, Math.min(expectedTokens.size, 16));
}
function answerTokens(value) {
  const stop = new Set(["the","and","for","that","with","this","from","into","your","about","there","their","which","while","because","have","will","should","would","could","file","data","answer","example","using","used","finds","find","strong","connects","connect","idea"]);
  return String(value || "").toLowerCase().match(/\b[a-z0-9][a-z0-9'-]{2,}\b/g)?.filter(token => !stop.has(token)).slice(0, 80) || [];
}
function expandAnswerTokens(tokens = []) {
  const out = new Set(tokens);
  const groups = [
    ["derivative", "differentiate", "differentiation", "slope", "rate"],
    ["integral", "integration", "antiderivative", "area", "accumulation"],
    ["chain", "composition", "composite", "inside", "outside"],
    ["respiration", "mitochondria", "atp", "glycolysis", "krebs"],
    ["photosynthesis", "chloroplast", "chlorophyll", "calvin", "light"],
    ["recursion", "recursive", "base", "case", "stack"],
    ["array", "list", "index", "element", "collection"],
    ["inverse", "reverse", "undo", "domain", "range"],
    ["retrieval", "recall", "remember", "memory", "testing", "testing-effect"],
    ["spacing", "spaced", "interval", "separate", "delay", "distributed"],
    ["interleaving", "interleave", "alternate", "mix", "switch", "strategy", "problem-types"],
    ["worked", "example", "guidance", "scaffold", "novice", "cognitive", "load"],
    ["import", "package", "library", "class", "access", "reuse"],
    ["static", "class-level", "instance", "shared", "object"],
    ["system", "output", "println", "console", "print"]
  ];
  for (const group of groups) {
    if (group.some(token => out.has(token))) {
      for (const token of group) out.add(token);
    }
  }
  return out;
}
function cssEscape(value) {
  if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(String(value));
  return String(value).replace(/["\\\]]/g, "\\$&");
}
function renderTask(t){
  const done=t.status==="completed", due=t.dueDate?`Due ${formatDate(t.dueDate)}${t.dueTime?` at ${formatClock(t.dueTime)}`:""}`:"";
  return `<div class="task-row ${done?"completed":""}"><button type="button" class="task-toggle" data-task-toggle="${esc(t.id)}" aria-pressed="${done}" aria-label="${esc(`${done?"Mark not done":"Mark done"}: ${t.title}`)}"><span class="task-check ${done?"done":""}" aria-hidden="true">${done?iconMarkup("check"):""}</span><span class="task-label ${done?"done":""}">${esc(t.title)}${due?`<small>${esc(due)}</small>`:""}</span></button>${done?"":`<button type="button" class="mini-action" data-task-focus="${esc(t.id)}" aria-label="${esc(`Start focus on ${t.title}`)}">Focus</button>`}</div>`;
}
// Saying yes to one of these removes something, so the button is red instead of gold.
const TIMER_TYPES=new Set(["timer","pomodoro","focus"]);
const DELETING_ACTIONS=new Set(["calendar_cancel","memory_delete","task_delete","tasks_clear_completed","tasks_clear_all","clear_all"]);
function timerRing(seconds){return `<div class="aata-focus-ring"><svg class="timer-ring" viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="52"/><circle data-ring-progress cx="60" cy="60" r="52"/></svg><div class="timer-display" data-timer-display role="timer">${formatSeconds(seconds)}</div></div>`}
function timerButtons(endLabel){return `<div class="btn-row"><button type="button" class="action-btn on" data-timer-action="pause">Pause</button><button type="button" class="action-btn secondary" data-timer-action="add-five">+5 min</button><button type="button" class="action-btn secondary" data-timer-action="reset">Restart</button><button type="button" class="action-btn quiet" data-timer-action="cancel" data-label="${endLabel}">${endLabel}</button></div>`}
function timerPhaseLabel(c={}){
  if(c.status==="completed")return "Done";
  if(Number(c.prep_remaining)>0)return `Starts in ${c.prep_remaining}`;
  if(c.status==="paused")return "Paused";
  return c.phase==="break"?"Break":c.type==="timer"?"Running":"Work";
}
function renderFacts(rows){return `<dl class="facts">${rows.map(([name,value])=>`<dt>${esc(name)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>`}
function promptButtons(actions=[],firstIsMain=true){return actions.length?`<div class="aata-widget-footer">${actions.map((a,i)=>`<button type="button" class="action-btn ${i===0&&firstIsMain?"primary":"secondary"}" data-send="${esc(a.prompt||"")}">${esc(a.label||"Open")}</button>`).join("")}</div>`:""}
// What a finished quiz says. Partly right is its own number and never counts as right.
export function quizResult(questions=[]){
  const count=status=>questions.filter(q=>q.status===status).length, right=count("correct"), partly=count("partial");
  return { right, partly, missed:questions.length-right, text:`${right} of ${questions.length} right${partly?`, ${partly} partly right`:""}` };
}
// Said once with the result, and only about the parts an AI did.
export function quizCaution(questions=[]){
  const all=questions.length, wrote=questions.filter(q=>q.type==="short_answer").length, marked=questions.filter(q=>q.markedBy==="ai").length;
  const parts=[wrote&&`wrote ${wrote<all?"some of ":""}the questions`, marked&&`marked ${marked<all?`${marked} of the ${all}`:"the"} answers`].filter(Boolean);
  return parts.length ? `The AI ${parts.join(" and ")}. Check against your notes.` : "";
}
function isQuizChecked(q){return Boolean(q?.status) && q.status!=="unanswered"}
function quizIndex(c={}){
  const qs=c.questions||[];
  if(Number.isInteger(c.activeQuestion) && qs[c.activeQuestion])return c.activeQuestion;
  const current=qs.findIndex(q=>q.id===c.currentQuestionId), open=qs.findIndex(q=>!isQuizChecked(q));
  return Math.max(0,current>=0?current:open);
}
function fileKind(type,name){
  if(type==="web_page")return "Web page";
  const ending=String(name||"").includes(".")?String(name).split(".").pop():String(type||"").split("/").pop();
  return ending?ending.toUpperCase().slice(0,8):"File";
}
function calmScroll(){return typeof window!=="undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches?"auto":"smooth"}
export function formatDate(key){if(!key)return "";try{return new Date(parseDateKey(key)).toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"})}catch{return key}}
function formatSeconds(raw){const sec=Math.max(0,Math.floor(Number(raw)||0));const h=Math.floor(sec/3600),m=Math.floor((sec%3600)/60),s=sec%60;return h?`${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`:`${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`}
function safeUrl(v){try{const base=typeof location!=="undefined"&&location?.href?location.href:"http://127.0.0.1/";const u=new URL(String(v),base);return ["http:","https:"].includes(u.protocol)?u.href:""}catch{return""}}
function safeHost(v){try{return new URL(String(v),location.href).hostname}catch{return""}}
// 90 is "1 hour 30 minutes".
export function minuteWords(total) {
  const hours = Math.floor(total / 60), minutes = total % 60, count = (n, unit) => n ? `${n} ${unit}${n === 1 ? "" : "s"}` : "";
  return [count(hours, "hour"), count(minutes, "minute")].filter(Boolean).join(" ");
}
export function formatClock(value){
  const match=/^(\d{1,2}):(\d{2})/.exec(String(value||""));
  if(!match)return String(value||"");
  return new Intl.DateTimeFormat(undefined,{hour:"numeric",minute:"2-digit"}).format(new Date(2000,0,1,Number(match[1]),Number(match[2])));
}
// The card in the units chosen in Settings, also when they were changed after it was made.
export function weatherIn(content = {}, units = "fahrenheit") {
  const celsius=units==="celsius";
  const change=value=>typeof value!=="string" ? value : value
    .replace(/(-?\d+(?:\.\d+)?)\s*\u00b0\s*([FC])\b/g,(all,number,unit)=>(unit==="C")===celsius ? all : `${Math.round(celsius ? (Number(number)-32)*5/9 : Number(number)*9/5+32)}\u00b0${celsius?"C":"F"}`)
    .replace(/(\d+(?:\.\d+)?)\s*(mph|km\/h)/g,(all,number,unit)=>(unit==="km/h")===celsius ? all : `${Math.round(Number(number)*(celsius?1.609344:1/1.609344))} ${celsius?"km/h":"mph"}`);
  const each=record=>Object.fromEntries(Object.entries(record||{}).map(([key,value])=>[key,change(value)]));
  return { ...content, current:each(content.current), forecast:(content.forecast||[]).map(each) };
}
function sentenceCase(value){
  const text=String(value||"").replace(/_/g," ").trim();
  return text.charAt(0).toUpperCase()+text.slice(1);
}
// Cards that are part of the conversation: AATA asking, confirming, reporting or failing.
const INLINE_CARD_TYPES=new Set(["tasks","clarification","web_required","weather_location_required","weather_provider_missing","permission_gate","sci_confirmation","error_card","task_added","memory_saved","memory_candidate","check_in","focus_started"]);
// Reports made again with one press. Everything else can hold work, a file or an answer that took time.
const THROWAWAY_TYPES=new Set(["startup_diagnostics","diagnostics","input_history","strict_plan","priority_focus","sci_dashboard","study_route","study_session_summary","metric_graph"]);
const MAX_REPORTS=3;
const SAVED_FORMULAS_KEY="AATA_SavedFormulas_v1", FORMULA_DRAFT_KEY="AATA_FormulaDraft_v1";
function readStoredList(key){ try{ const list=JSON.parse(localStorage.getItem(key)||"[]"); return Array.isArray(list)?list:[]; }catch{ return []; } }
// The small mark before a card's title. Cards inside the chat do not show one.
const CARD_ICONS={
  tasks:"tasks",task_queue:"tasks",timer:"clock",pomodoro:"clock",focus:"clock",sci_dashboard:"layout",startup_diagnostics:"activity",diagnostics:"activity",memory_inbox:"brain",
  formula_scratchpad:"sigma",graph_widget:"curve",metric_graph:"activity",location_globe:"globe",file_workspace:"paperclip",file_teach:"paperclip",file_quiz:"paperclip",file_answer:"paperclip",file_mastery:"paperclip",
  schedule_review:"calendar",study_route:"route",strict_plan:"route",priority_focus:"flame",study_session_summary:"check",claim_verifier:"check",comparison_matrix:"layout",
  deep_research:"search",web_search:"search",search_enhanced:"search",tool_result:"globe",weather:"globe"
};
export function cardIcon(type,data={}){ return data.content?.mode==="route_audit" ? "note" : CARD_ICONS[type] || "note"; }
// What each kind of card is called on screen. The internal names stay in saved data and commands.
const CARD_LABELS={
  tasks:"Tasks",task_queue:"Tasks",timer:"Timer",pomodoro:"Focus timer",focus:"Focus",focus_started:"Focus",
  sci_dashboard:"Study overview",startup_diagnostics:"System check",diagnostics:"App numbers",memory_inbox:"Memories to review",memory_saved:"Memory",memory_candidate:"Memory",
  formula_scratchpad:"Formula",graph_widget:"Graph",concept_graph:"Concept",concept_visual:"Picture",metric_graph:"Chart",location_globe:"Globe",
  file_workspace:"File",file_teach:"Explanation",file_quiz:"Quiz",file_answer:"File answer",file_mastery:"Mastery",schedule_review:"Class schedule",
  study_route:"Plan",study_result:"Study",study_session_summary:"Session done",priority_focus:"Top priority",strict_plan:"Plan for today",check_in:"Check-in",
  quick_query:"Answer",deep_research:"Research",web_search:"Wikipedia",search_enhanced:"Wikipedia",tool_result:"Web page",weather:"Weather",weather_location_required:"Weather",weather_provider_missing:"Weather",
  claim_verifier:"Check a claim",comparison_matrix:"Compare",input_history:"Past inputs",code_review:"Check this code",result:"Code result",preview:"Preview",
  clarification:"Question",web_required:"Needs the internet",permission_gate:"Permission",sci_confirmation:"Please confirm",error_card:"Problem",task_added:"Task added",
  system_fix:"Message",system_recovery:"Message",__active__:"active"
};
function cardLabel(type){return CARD_LABELS[type] || formatWidgetTitle(type)}
// These cards name themselves after what is in them; every other card uses its label.
const OWN_TITLE_TYPES=new Set(["timer","pomodoro","focus","diagnostics","concept_graph","concept_visual","metric_graph","location_globe","file_workspace","file_teach","file_quiz","schedule_review","study_route","strict_plan","system_fix","system_recovery","task_queue"]);
export function cardTitle(type,data={}){
  if(type==="tool_result")return safeHost(data.content?.url)||"Web page";
  // Two lookups are told apart by what was looked up.
  if(["web_search","search_enhanced"].includes(type)){ const about=(data.content?.results||[]).find(item=>item?.title)?.title || data.content?.query; return about ? `Wikipedia: ${String(about).slice(0,60)}` : cardLabel(type); }
  return OWN_TITLE_TYPES.has(type) && data.title ? formatWidgetTitle(data.title) : cardLabel(type);
}
// Only internal names like "file_quiz" are rewritten; a title such as "cell-transport.pdf" is kept as is.
function formatWidgetTitle(value){
  const text=String(value||"Card").trim();
  return /^[a-z]+(_[a-z]+)*$/.test(text)?sentenceCase(text):text;
}
function statusWords(value){return ({ready:"OK",online:"OK",on:"On",off:"Off",offline:"Off",missing:"Not installed",not_local:"Set to an online model",unknown:"Not checked",checking:"Checking",degraded:"Problem",blocked:"Blocked",file:"Opened as a file",wrong_server:"Different address"})[value] || sentenceCase(value||"Not checked")}
function statusClass(value){const v=String(value||"").toLowerCase();if(["ready","online","on"].includes(v))return"status-ready";if(["missing","offline","unavailable","file","wrong_server"].includes(v))return"status-bad";return"status-warn"}
function errorActionLabel(value){return ({retry:"Try again",retry_sage:"Try with SAGE",retry_vera:"Try with VERA",work_offline:"Close",upload_different:"Upload a different file"})[value] || value}
function fallbackCopy(text){const area=document.createElement("textarea");area.value=text;area.setAttribute("readonly","");area.style.position="fixed";area.style.opacity="0";document.body.appendChild(area);area.select();document.execCommand("copy");area.remove()}
function iconMarkup(name){return `<svg class="icon" aria-hidden="true"><use href="#icon-${esc(name)}"></use></svg>`}
function formatReviewDue(value){
  const due=Number(value||0), delta=due-Date.now();
  if(!Number.isFinite(due) || due<=0)return "Unscheduled";
  if(delta<=0)return "Now";
  if(delta<86400000)return `${Math.max(1,Math.ceil(delta/3600000))}h`;
  return `${Math.max(1,Math.ceil(delta/86400000))}d`;
}
function esc(v){return String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#039;")}
