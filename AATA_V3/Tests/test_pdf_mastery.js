// This test mocks the AATA_AI singleton, so it must load the *same* module instance
// AATA_App.js loads — see Tests/module_specifiers.js for why a version query string
// silently produces a second copy and breaks the mock.
import { core, widgets } from "./module_specifiers.js";
const { AATA_AI, AATASCI, SCI_TRIGGERS } = core;
const { validateWidgetContent, isAllowedWidgetType, scoreQuizAnswer, mergeQuizGrades, WidgetManager } = widgets;
import { deflateSync } from "node:zlib";
import { extractPdfText, extractPdfTextWithBackend, recordWeakTopicScore, scheduleSpacedReview, buildFileTeachContent, buildAdaptiveFileQuestions, buildFileChunks, compactFilePages, buildGroundedFileAnswer, scopeFileForStudy, hasMeaningfulFileText, extractFileConcepts, analyzeFileTextQuality, refreshStoredStudyFileConcepts } from "../App/AATA_App.js";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function bytesFromParts(parts) {
  return Buffer.concat(parts.map(part => Buffer.isBuffer(part) ? part : Buffer.from(part, "latin1")));
}

function compressedPdfWithText(text) {
  const stream = `BT (${text.replace(/[()\\]/g, "\\$&")}) Tj ET`;
  const compressed = deflateSync(Buffer.from(stream, "latin1"));
  return bytesFromParts([
    "%PDF-1.4\n1 0 obj\n<< /Length ",
    String(compressed.length),
    " /Filter /FlateDecode >>\nstream\n",
    compressed,
    "\nendstream\nendobj\n%%EOF"
  ]);
}

const studyText = Array.from({ length: 14 }, (_, i) =>
  `Chain Rule Optimization section ${i + 1} explains derivative composition, constraints, practice examples, and common mistakes for calculus test preparation.`
).join(" ");

const fragmentedPdfText = `${"A B C D E F G H I J ".repeat(18)}\u0000\u0001 System Import Static`;
const fragmentedQuality = analyzeFileTextQuality(fragmentedPdfText);
assert(fragmentedQuality.status === "corrupted", "fragmented glyph extraction should fail closed instead of being marked ready");
assert(!hasMeaningfulFileText(fragmentedPdfText, { status:"corrupted", confidence:"none", qualityScore:fragmentedQuality.score }), "corrupted PDF text must not enter teaching or quizzing");

const cleanStudyFixture = `
EVIDENCE-BASED STUDY METHODS
1. RETRIEVAL PRACTICE
Retrieval practice means attempting to recall information before checking notes. It strengthens memory and exposes gaps.
2. SPACING AND INTERLEAVING
Spacing separates sessions over time. Interleaving alternates problem types so learners choose the right strategy.
3. COGNITIVE LOAD AND WORKED EXAMPLES
Worked examples reduce cognitive load for novices, then guidance should fade.
`;
const fixtureConcepts = extractFileConcepts(cleanStudyFixture, cleanStudyFixture.split(/\n/));
assert(JSON.stringify(fixtureConcepts.map(item => item.term)) === JSON.stringify(["Retrieval Practice", "Spacing", "Interleaving", "Cognitive Load", "Worked Examples"]), "concept extraction should keep real study concepts and reject heading fragments");
const flattenedStudyFixture = cleanStudyFixture.replace(/\s+/g, " ").trim();
const flattenedConcepts = extractFileConcepts(flattenedStudyFixture, [flattenedStudyFixture]);
assert(JSON.stringify(flattenedConcepts.map(item => item.term)) === JSON.stringify(["Retrieval Practice", "Spacing", "Interleaving", "Cognitive Load", "Worked Examples"]), "concept extraction should recover numbered headings flattened by PDF chunking");
const migratedFixture = refreshStoredStudyFileConcepts({
  fileId:"stale_fixture",
  fileName:"stale_fixture.pdf",
  pages:[],
  chunks:buildFileChunks(flattenedStudyFixture, 35, [{ pageNumber:1, text:flattenedStudyFixture }]),
  concepts:[{ term:"Evidence" }, { term:"Based Study Methods" }]
});
assert(JSON.stringify(migratedFixture.concepts.map(item => item.term)) === JSON.stringify(["Retrieval Practice", "Spacing", "Interleaving", "Cognitive Load", "Worked Examples"]), "durable files should migrate stale derived concepts from their stored source text");
const groundedFixture = {
  fileId:"fixture",
  fileName:"fixture.pdf",
  canTeach:true,
  chunks:buildFileChunks(cleanStudyFixture, 35, [{ pageNumber:1, text:cleanStudyFixture }]),
  concepts:fixtureConcepts,
  summary:"Evidence-based study methods."
};
const exactSummary = buildGroundedFileAnswer(groundedFixture, "Summarize retrieval practice from this PDF in exactly two sentences.", null, "summary");
assert((exactSummary.response.match(/[.!?](?:\s|$)/g) || []).length === 2, "grounded local summaries should obey exact sentence counts");
assert(/retrieval practice/i.test(exactSummary.response), "constrained PDF summaries should remain centered on the requested concept");
const feedbackAnswer = buildGroundedFileAnswer(groundedFixture, "What is retrieval practice and why does feedback matter?");
assert(/recall information/i.test(feedbackAnswer.response) && /correct|gap/i.test(feedbackAnswer.response), "grounded answers should cover both the definition and requested rationale");
const noisyConcepts = extractFileConcepts("A practical example is closing the book before recall. As expertise grows, guidance should fade. Retrieval practice means recalling before checking notes.", []);
assert(!noisyConcepts.some(item => /practical example|expertise grows/i.test(item.term)), "sentence fragments should not be promoted to PDF concepts");

const biologyFixture = `
AATA PDF STUDY FIXTURE TOPIC
Photosynthesis stores light energy in glucose within chloroplasts.
Cellular respiration releases usable energy from glucose in mitochondria.
Glycolysis occurs in the cytoplasm and begins glucose breakdown.
The electron transport chain uses energized electrons to build a proton gradient.
That proton gradient drives ATP synthesis through ATP synthase.
`;
const biologyConcepts = extractFileConcepts(biologyFixture, biologyFixture.split(/\n/)).map(item => item.term);
assert(!biologyConcepts.includes("Aata Pdf Study Fixture Topic"), "fixture titles must not outrank academic PDF concepts");
for (const expected of ["Photosynthesis", "Cellular Respiration", "Glycolysis", "Electron Transport Chain", "Proton Gradient"]) {
  assert(biologyConcepts.includes(expected), `PDF concepts should include ${expected}`);
}

const compressed = compressedPdfWithText(studyText);
const extracted = await extractPdfText(compressed);
assert(!extracted.limited, "compressed FlateDecode PDF text should extract without limited mode");
assert(extracted.confidence === "high", "compressed PDF extraction should be high confidence when enough text is found");
assert(/Chain Rule Optimization/.test(extracted.text), "compressed PDF extraction should preserve study text");

const scannedLike = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Subtype /Image /Length 5 >>\nstream\nabcde\nendstream\nendobj\n%%EOF", "latin1");
const unreadable = await extractPdfText(scannedLike);
assert(unreadable.limited, "scanned/image PDF should be limited");
assert(unreadable.confidence === "none", "scanned/image PDF should not pretend to be teachable");

let protectedPdfRequest = null;
const originalProtectedFetch = AATA_AI.fetchWithBackendAuth.bind(AATA_AI);
AATA_AI.fetchWithBackendAuth = async (url, options) => {
  protectedPdfRequest = { url, options };
  return { ok:true, async json() { return { text:studyText, confidence:"high", method:"pypdf", pageCount:2, pages:[{ pageNumber:1, text:studyText.slice(0, studyText.length / 2) }, { pageNumber:2, text:studyText.slice(studyText.length / 2) }] }; } };
};
const backendExtracted = await extractPdfTextWithBackend(compressed, "calculus.pdf");
AATA_AI.fetchWithBackendAuth = originalProtectedFetch;
assert(protectedPdfRequest?.url.endsWith("/extract-pdf"), "PDF fallback should use the protected backend endpoint");
assert(protectedPdfRequest?.options?.method === "POST", "PDF fallback should POST through the authenticated transport");
assert(backendExtracted?.confidence === "high", "authenticated PDF fallback should preserve extraction metadata");
assert(backendExtracted?.pageCount === 2 && backendExtracted?.pages?.[1]?.pageNumber === 2, "PDF fallback should preserve page metadata");

const pageChunks = buildFileChunks(studyText, 50, backendExtracted.pages);
assert(pageChunks.some(chunk => chunk.label.startsWith("Page 1")), "PDF chunks should retain page-one labels");
assert(pageChunks.some(chunk => chunk.pageStart === 2), "PDF chunks should retain later page numbers");
assert(pageChunks.every(chunk => chunk.wordCount <= 50), "PDF chunks should respect the retrieval chunk limit");

const compactPages = compactFilePages([
  { pageNumber:1, text:"A".repeat(15000) },
  { pageNumber:2, text:"B".repeat(15000) }
], { maxCharsPerPage:10000, maxTotalChars:15000 });
assert(compactPages.length === 2, "page compaction should preserve page boundaries while capacity remains");
assert(compactPages.reduce((total, page) => total + page.text.length, 0) <= 15000, "page compaction should cap total durable PDF text");
assert(compactPages.every(page => page.truncated), "page compaction should disclose truncated page text");

const state = { weakTopics: [] };
recordWeakTopicScore(state, "file_calc", "calc.pdf", "Chain Rule", false, { score: 0.2, question: "Apply the chain rule." });
recordWeakTopicScore(state, "file_calc", "calc.pdf", "Chain Rule", false, { score: 0.25, question: "Explain derivative composition." });
const weak = state.weakTopics.find(item => item.topic === "Chain Rule");
assert(weak, "weak topic should be stored after quiz scoring");
assert(weak.recallScore < 0.72, "repeated weak answers should keep recall score below target");
assert(weak.failures === 2, "weak topic should count failed attempts");
assert(weak.nextReviewAt > weak.lastTestedAt && weak.intervalDays < 1, "weak answers should schedule a near-term review");

const strongReview = scheduleSpacedReview({ repetitions:1, intervalDays:1, easeFactor:2.5 }, 0.92, 1_000_000);
assert(strongReview.repetitions === 2 && strongReview.intervalDays === 3, "a second strong recall should advance to a three-day interval");
assert(strongReview.nextReviewAt === 1_000_000 + 3 * 86400000, "review timestamp should be derived from the interval");

const file = {
  fileId: "file_calc",
  fileName: "calc.pdf",
  canTeach: true,
  summary: "A calculus file about chain rule optimization.",
  weakTopicFlags: ["Chain Rule"],
  concepts: [{ term: "Chain Rule", definition: "Derivative of composed functions.", sourceSnippet: "The chain rule handles derivatives of composed functions.", sourceCitation: "Page 4", sourcePage: 4 }],
  studyPlan: ["Explain the rule.", "Apply it to a fresh example."],
  chunks: [{ label: "Section 1", preview: "The chain rule handles derivatives of composed functions." }]
};
const teach = buildFileTeachContent(file);
assert(teach.sections.length >= 3, "file teaching content should provide structured sections");
assert(teach.weakTopics.includes("Chain Rule"), "file teaching content should preserve weak topic focus");
assert(validateWidgetContent("file_teach", teach).valid, "file_teach widget content should pass schema");

const questions = buildAdaptiveFileQuestions(file, "hard");
assert(questions[0].topic === "Chain Rule", "adaptive questions should prioritize weak file topics");
const quizValidation = validateWidgetContent("file_quiz", { fileId: "file_calc", fileName: "calc.pdf", sourceGrounded:true, questions });
assert(quizValidation.valid, "interactive file_quiz content should pass schema");
assert(quizValidation.content.questions[0].status === "unanswered", "file_quiz schema should initialize answer status");
assert(quizValidation.content.questions[0].citation === "Page 4", "file_quiz schema should preserve page citations");
assert(isAllowedWidgetType("file_teach"), "file_teach should be a registered widget");

const groundedFile = {
  ...file,
  fileName: "physics.pdf",
  pages: [
    { pageNumber: 10, text: "Quantum entanglement links the measured states of particles even when the particles are separated. The file distinguishes correlation from ordinary communication." },
    { pageNumber: 11, text: "Thermodynamics studies energy transfer, heat, work, and equilibrium in physical systems. Entropy measures the number of possible microscopic arrangements." }
  ],
  chunks: [
    { id:"p10", label:"Page 10", pageStart:10, pageEnd:10, text:"Quantum entanglement links the measured states of particles even when the particles are separated. The file distinguishes correlation from ordinary communication.", preview:"Quantum entanglement links the measured states of particles even when the particles are separated." },
    { id:"p11", label:"Page 11", pageStart:11, pageEnd:11, text:"Thermodynamics studies energy transfer, heat, work, and equilibrium in physical systems. Entropy measures the number of possible microscopic arrangements.", preview:"Thermodynamics studies energy transfer, heat, work, and equilibrium in physical systems." }
  ],
  concepts: [
    { term:"Quantum entanglement", sourcePage:10, sourceCitation:"Page 10", sourceSnippet:"Quantum entanglement links measured particle states." },
    { term:"Thermodynamics", sourcePage:11, sourceCitation:"Page 11", sourceSnippet:"Thermodynamics studies energy transfer." }
  ]
};
const pageTen = scopeFileForStudy(groundedFile, { pageStart:10, pageEnd:10 });
assert(!pageTen.scopeNotFound && pageTen.chunks.length === 1, "page-scoped study should exclude chunks outside the requested range");
assert(pageTen.concepts.every(concept => concept.sourcePage === 10), "page-scoped study should retain concepts grounded on that page");
const groundedAnswer = buildGroundedFileAnswer(groundedFile, "what does the document say about quantum entanglement?");
assert(!groundedAnswer.notFound && /measured states/.test(groundedAnswer.response), "grounded file queries should answer from matching file text");
assert(groundedAnswer.citations[0].label === "Page 10", "grounded file answers should expose the supporting page");
for (const overviewQuery of [
  "what does this document say?",
  "what is this PDF about?",
  "give me an overview of this file",
  "what is the main idea of this document?"
]) {
  const overview = buildGroundedFileAnswer(groundedFile, overviewQuery);
  assert(!overview.notFound && overview.citations.length > 0, `whole-document overview should be grounded for: ${overviewQuery}`);
}
const absentAnswer = buildGroundedFileAnswer(groundedFile, "what does the document say about cryptocurrency?");
assert(absentAnswer.notFound && /could not find/i.test(absentAnswer.response), "missing file topics should return an explicit not-found answer");
assert(validateWidgetContent("file_answer", groundedAnswer).valid, "grounded file answers should pass the file_answer widget schema");
assert(!validateWidgetContent("file_answer", { fileId:"file_calc", fileName:"calc.pdf", response:"Unsupported answer", notFound:false, citations:[] }).valid, "successful file answers should fail closed without evidence");
assert(!validateWidgetContent("file_quiz", { fileName:"calc.pdf", questions:[{ question:"Question", answer:"Answer" }] }).valid, "file quizzes should fail closed without a canonical file id");
assert(isAllowedWidgetType("file_answer"), "file_answer should be a registered widget");

const fallbackQuestions = buildAdaptiveFileQuestions({
  fileId:"file_fallback",
  fileName:"notes.pdf",
  canTeach:true,
  summary:"A short source with a central argument.",
  concepts:[],
  chunks:[{ label:"Page 1", text:"A short source with a central argument." }]
});
assert(fallbackQuestions.every(question => question.citation === "Page 1"), "fallback quiz questions should retain source citations");

const synonymScore = scoreQuizAnswer(
  "The derivative gives the slope or rate of change at a point.",
  "Differentiation finds the derivative.",
  "A strong answer connects differentiation to slope or rate."
);
assert(synonymScore.score >= 0.72, "quiz scoring should reward synonym-level math explanations");
const misconceptionScore = scoreQuizAnswer(
  "It helps memory.",
  "Interleaving alternates related problem types and requires choosing a strategy.",
  "Preserve mixed practice and strategy selection.",
  { questionType:"application", topic:"Interleaving", keyPoints:["alternate", "problem", "strategy"] }
);
assert(misconceptionScore.score < 0.72 && misconceptionScore.misconception && misconceptionScore.remediation, "weak answers should produce an actionable misconception diagnosis");
assert(Array.isArray(misconceptionScore.missedKeyPoints) && misconceptionScore.missedKeyPoints.length, "grading should preserve missed evidence points for durable remediation");
const mergedGrade = mergeQuizGrades({ score:0.4, feedback:"Local partial", missedKeyPoints:["strategy"] }, { ok:true, score:0.9, feedback:"Meaning is correct.", missedKeyPoints:[] });
assert(mergedGrade.gradingMode === "semantic+deterministic" && mergedGrade.score > 0.4 && mergedGrade.score < 0.9, "semantic grading should improve paraphrase handling without discarding the deterministic sanity anchor");
const interleavingScore = scoreQuizAnswer(
  "It mixes different kinds of problems so the learner must decide which strategy fits each new case.",
  "Interleaving alternates related problem types and helps learners identify which strategy fits a new problem.",
  "Preserve both mixed practice and strategy selection.",
  { questionType:"application", topic:"Interleaving", keyPoints:["alternate", "problem types", "strategy"] }
);
assert(interleavingScore.score >= 0.72, "quiz scoring should reward accurate semantic paraphrases instead of requiring source wording");
const proseWhileScore = scoreQuizAnswer(
  "I do not know yet.",
  "Glycolysis splits glucose while producing a small amount of ATP and NADH.",
  "Connect glycolysis to cellular respiration.",
  { questionType:"application" }
);
assert(!/code/i.test(proseWhileScore.feedback), "academic prose containing programming keywords should not receive code feedback");
const explicitCodeScore = scoreQuizAnswer(
  "return n * factorial(n - 1);",
  "return n * factorial(n - 1);",
  "Trace the recursive return.",
  { questionType:"code_trace" }
);
assert(/code/i.test(explicitCodeScore.feedback), "code-trace questions should use code-aware scoring");

const javaText = `
public class RecursionDemo {
  public static int factorial(int n) {
    if (n <= 1) {
      return 1;
    }
    return n * factorial(n - 1);
  }
}
`;
assert(hasMeaningfulFileText(javaText, { confidence: "low" }), "code-dense uploads should be considered meaningful study text");
const codeConcepts = extractFileConcepts(javaText, javaText.split(/\n/));
assert(codeConcepts.some(item => item.term === "Class RecursionDemo"), "code concept extraction should detect classes");
assert(codeConcepts.some(item => item.term === "Method factorial"), "code concept extraction should detect methods");
const codeQuestions = buildAdaptiveFileQuestions({
  fileId: "file_code",
  fileName: "RecursionDemo.java",
  canTeach: true,
  textPreview: javaText,
  concepts: codeConcepts
}, "hard");
assert(codeQuestions.some(item => item.type === "code_trace"), "code uploads should produce code-trace quiz questions");

const sci = new AATASCI({ updateSCISuggestion() {} });
sci.state = { ...sci.state, weakTopics: state.weakTopics, currentFocus: null };
const decision = sci.decide(SCI_TRIGGERS.STANDBY_TICK);
assert(decision.action === "STUDY_MODE", "SCI should surface weak topics for idle study mode");
assert(decision.payload.topic === "Chain Rule", "SCI weak-topic decision should target the failed quiz topic");

// When VERA cannot grade, the learner sees why and no score is saved; a second click waits.
{
  const question = { id:"q1", topic:"DNA", question:"What does DNA do?", answer:"Stores hereditary information", status:"unanswered" };
  const other = { id:"q2", question:"Another?", answer:"x", status:"unanswered" };
  const boxes = [{ dataset:{ quizAnswer:"q1" }, value:"It keeps the genetic code parents pass on" }, { dataset:{ quizAnswer:"q2" }, value:"half typed" }];
  const element = { querySelector:selector => selector.includes("quiz-answer") ? boxes[0] : null, querySelectorAll:() => boxes };
  const recorded = [], toasts = [];
  let calls = 0, reply = { ok:false, code:"MODEL_MISSING", message:"To install it, run: ollama pull llama3.1:8b" };
  const manager = Object.create(WidgetManager.prototype);
  Object.assign(manager, {
    widgets:new Map([["w1", { element, data:{ content:{ questions:[question, other] } } }]]),
    refresh() {}, persistPinned() {},
    app:{ toast:text => toasts.push(text), recordQuizScore:async (...args) => recorded.push(args), gradeQuizAnswer:async () => { calls += 1; await new Promise(done => setTimeout(done, 5)); return reply; } }
  });
  await Promise.all([manager.verifyQuizAnswer("w1", "q1"), manager.verifyQuizAnswer("w1", "q1")]);
  assert(calls === 1 && toasts.includes("Still checking your last answer."), "a second click must not start another check");
  assert(recorded.length === 0 && question.status === "unanswered" && question.score === undefined, "an unchecked answer must not get a score");
  assert(question.checkProblem.includes("ollama pull llama3.1:8b"), "the learner should see the command that fixes it");
  assert(other.userAnswer === "half typed", "text typed in another question should survive the check");
  reply = { ok:true, score:0.95, feedback:"Correct." };
  await manager.verifyQuizAnswer("w1", "q1");
  assert(recorded.length === 1 && question.checkProblem === "" && question.score > 0, "checking should work again once VERA answers");
}

console.log("AATA PDF mastery tests passed.");
