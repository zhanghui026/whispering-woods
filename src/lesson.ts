import { Agent } from "@mariozechner/pi-agent-core";
import type { Model } from "@mariozechner/pi-ai";
import type { Character } from "./characters.js";

// ─── Shared Types ───────────────────────────────

export type LessonMode = "interactive" | "lecture";

export interface LessonVocab {
  word: string;
  chinese: string;
  example: string;
  // Lecture mode extras
  synonyms?: string[];
  antonyms?: string[];
  phrases?: string[];
}

export interface LessonStep {
  type: "introduce" | "interact" | "wrapup" | "vocabulary" | "phrases" | "sentences" | "scenarios" | "practice";
  title?: string;
  instruction: string;
}

export interface LessonPlan {
  topic: string;
  character: string;
  vocabulary: LessonVocab[];
  steps: LessonStep[];
}

export interface LessonState {
  plan: LessonPlan;
  currentStep: number;
  turnInStep: number;
  started: boolean;
  mode: LessonMode;
}

// ─── Navigation helpers ─────────────────────────

const NAV_PATTERN = /^(next|继续|下一[页步节]|continue)$/i;

export function isNavigationCommand(msg: string): boolean {
  return NAV_PATTERN.test(msg.trim());
}

// ─── Interactive Lesson Plan Generation ─────────

const LESSON_PLAN_PROMPT = `You are a lesson planner for "Whispering Woods", an English learning app where woodland characters teach English to Chinese-speaking learners.

Given a topic and a character, generate a structured 3-step lesson plan as JSON.

Output ONLY valid JSON (no markdown fences, no extra text) with this structure:
{
  "topic": "the lesson topic",
  "vocabulary": [
    { "word": "English word/phrase", "chinese": "中文翻译", "example": "Example sentence using the word" }
  ],
  "steps": [
    { "type": "introduce", "instruction": "Instruction for the character on how to present the vocabulary naturally, in-character" },
    { "type": "interact", "instruction": "Instruction for 2-3 exercises: fill-in-blank, use-in-sentence, or mini-dialogue" },
    { "type": "wrapup", "instruction": "Instruction to review what was learned and encourage the learner" }
  ]
}

Rules:
- Include 3-5 target vocabulary words with Chinese translations and example sentences.
- Step 1 (introduce): Character presents vocab naturally in-character with examples and Chinese translations.
- Step 2 (interact): 2-3 exercises (fill-in-blank, use-in-sentence, mini-dialogue). Give ONE exercise at a time.
- Step 3 (wrapup): Review learned words, praise effort, suggest what to learn next.
- Keep instructions concise but specific enough for the character to follow.
- Tailor vocabulary to the topic and the character's personality/specialty.`;

export async function generateLessonPlan(
  topic: string,
  characterKey: string,
  character: Character,
  model: Model<any>,
  apiKey: string,
): Promise<LessonPlan | null> {
  try {
    const agent = new Agent({
      initialState: {
        systemPrompt: LESSON_PLAN_PROMPT,
        model,
      },
      getApiKey: () => apiKey || undefined,
    });

    let response = "";
    const unsubscribe = agent.subscribe((event) => {
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent.type === "text_delta"
      ) {
        response += event.assistantMessageEvent.delta;
      }
    });

    const prompt = `Topic: "${topic}"
Character: ${character.name} ${character.emoji} (${character.role})
Character personality: ${character.personality}
Character English focus: ${character.englishFocus}

Generate a lesson plan for this character to teach this topic.`;

    try {
      await agent.prompt(prompt);
    } finally {
      unsubscribe();
    }

    return parseInteractivePlan(response, characterKey);
  } catch {
    return null;
  }
}

function parseInteractivePlan(jsonStr: string, characterKey: string): LessonPlan | null {
  try {
    const cleaned = jsonStr
      .replace(/^```(?:json)?\s*\n?/m, "")
      .replace(/\n?```\s*$/m, "")
      .trim();
    const data = JSON.parse(cleaned);

    if (!data.topic || !Array.isArray(data.vocabulary) || !Array.isArray(data.steps)) {
      return null;
    }
    if (data.vocabulary.length === 0 || data.steps.length !== 3) {
      return null;
    }

    return {
      topic: data.topic,
      character: characterKey,
      vocabulary: data.vocabulary,
      steps: data.steps.map((s: any, i: number) => ({
        type: (["introduce", "interact", "wrapup"] as const)[i],
        instruction: s.instruction || s.content || "",
      })),
    };
  } catch {
    return null;
  }
}

// ─── Lecture Plan Generation ────────────────────

const LECTURE_PLAN_PROMPT = `You are a curriculum designer for "Whispering Woods", an English learning app where woodland characters teach English to Chinese-speaking learners.

Given a topic and a character, generate a structured 5-page LECTURE plan as JSON. This is a teacher-led course where the character teaches in depth, progressing from basic vocabulary to real-world application.

Output ONLY valid JSON (no markdown fences, no extra text) with this structure:
{
  "topic": "the lesson topic",
  "vocabulary": [
    {
      "word": "English word or phrase",
      "chinese": "中文翻译",
      "example": "Example sentence",
      "synonyms": ["synonym1", "synonym2"],
      "antonyms": ["antonym1"],
      "phrases": ["common phrase using this word", "another phrase"]
    }
  ],
  "steps": [
    { "type": "vocabulary", "title": "Core Vocabulary (核心词汇)", "instruction": "detailed teaching instruction for this page" },
    { "type": "phrases", "title": "Key Phrases (关键短语)", "instruction": "..." },
    { "type": "sentences", "title": "Sentence Patterns (实用句型)", "instruction": "..." },
    { "type": "scenarios", "title": "Real Scenarios (场景应用)", "instruction": "..." },
    { "type": "practice", "title": "Practice Time (互动练习)", "instruction": "..." }
  ]
}

Rules:
- Include 5-8 target vocabulary words, each with Chinese translation, synonyms (2-3), antonyms (1-2), common phrases (2-3), and an example sentence.
- Page 1 (vocabulary): Present each word in depth — meaning, synonyms, antonyms, example sentences, collocations.
- Page 2 (phrases): Teach 4-6 key phrases/idioms using the vocabulary. Include synonymous expressions.
- Page 3 (sentences): Teach 3-4 useful sentence patterns with multiple example variations.
- Page 4 (scenarios): Present 2-3 realistic scenarios/dialogues using the vocabulary and patterns.
- Page 5 (practice): Design 3-4 exercises (fill-in-blank, translation, build-a-sentence, scenario response).
- Each page instruction should be detailed enough for the character to generate rich, structured teaching content.
- Tailor everything to the topic and the character's personality/teaching style.`;

export async function generateLecturePlan(
  topic: string,
  characterKey: string,
  character: Character,
  model: Model<any>,
  apiKey: string,
): Promise<LessonPlan | null> {
  try {
    const agent = new Agent({
      initialState: {
        systemPrompt: LECTURE_PLAN_PROMPT,
        model,
      },
      getApiKey: () => apiKey || undefined,
    });

    let response = "";
    const unsubscribe = agent.subscribe((event) => {
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent.type === "text_delta"
      ) {
        response += event.assistantMessageEvent.delta;
      }
    });

    const prompt = `Topic: "${topic}"
Character: ${character.name} ${character.emoji} (${character.role})
Character personality: ${character.personality}
Character English focus: ${character.englishFocus}

Generate a 5-page lecture plan. Make the vocabulary rich with synonyms, antonyms, and common phrases.`;

    try {
      await agent.prompt(prompt);
    } finally {
      unsubscribe();
    }

    return parseLecturePlan(response, characterKey);
  } catch {
    return null;
  }
}

function parseLecturePlan(jsonStr: string, characterKey: string): LessonPlan | null {
  try {
    const cleaned = jsonStr
      .replace(/^```(?:json)?\s*\n?/m, "")
      .replace(/\n?```\s*$/m, "")
      .trim();
    const data = JSON.parse(cleaned);

    if (!data.topic || !Array.isArray(data.vocabulary) || !Array.isArray(data.steps)) {
      return null;
    }
    if (data.vocabulary.length === 0 || data.steps.length < 4) {
      return null;
    }

    const pageTypes: LessonStep["type"][] = ["vocabulary", "phrases", "sentences", "scenarios", "practice"];

    return {
      topic: data.topic,
      character: characterKey,
      vocabulary: data.vocabulary.map((v: any) => ({
        word: v.word,
        chinese: v.chinese,
        example: v.example,
        synonyms: v.synonyms || [],
        antonyms: v.antonyms || [],
        phrases: v.phrases || [],
      })),
      steps: data.steps.map((s: any, i: number) => ({
        type: pageTypes[i] || s.type || "vocabulary",
        title: s.title || "",
        instruction: s.instruction || s.content || "",
      })),
    };
  } catch {
    return null;
  }
}

// ─── Interactive Context Builder ────────────────

export function buildLessonContext(state: LessonState): string {
  if (state.mode === "lecture") {
    return buildLecturePageContext(state);
  }

  const { plan, currentStep, turnInStep } = state;
  const step = plan.steps[currentStep];
  const stepLabel = step.type.charAt(0).toUpperCase() + step.type.slice(1);

  const vocabList = plan.vocabulary
    .map((v) => `${v.word} (${v.chinese})`)
    .join(", ");

  return `[LESSON MODE — Step ${currentStep + 1}/3: ${stepLabel}]
Topic: ${plan.topic}
Target vocabulary: ${vocabList}
Current instruction: ${step.instruction}
Turns in this step: ${turnInStep}

Rules:
- Stay in character while following the lesson plan.
- For "introduce": Present the vocabulary naturally, with examples and Chinese translations.
- For "interact": Give the learner ONE exercise at a time. Wait for their answer, give feedback, then the next exercise.
- For "wrapup": Review what was learned, praise effort, suggest what to learn next.
- When you feel the current step is complete (2-3 exchanges), end your message with [STEP_DONE].
- Keep responses concise. One exercise at a time.`;
}

// ─── Lecture Context Builder ────────────────────

function buildLecturePageContext(state: LessonState): string {
  const { plan, currentStep } = state;
  const step = plan.steps[currentStep];
  const totalPages = plan.steps.length;
  const isPractice = step.type === "practice";

  // Build rich vocabulary reference
  const vocabRef = plan.vocabulary.map((v) => {
    let entry = `• ${v.word} (${v.chinese}) — "${v.example}"`;
    if (v.synonyms?.length) entry += `\n    Synonyms: ${v.synonyms.join(", ")}`;
    if (v.antonyms?.length) entry += `\n    Antonyms: ${v.antonyms.join(", ")}`;
    if (v.phrases?.length) entry += `\n    Phrases: ${v.phrases.join("; ")}`;
    return entry;
  }).join("\n");

  // Page-specific instructions
  const pageRules = getLecturePageRules(step.type);

  let context = `[LECTURE MODE — Page ${currentStep + 1}/${totalPages}: ${step.title || step.type}]
Topic: ${plan.topic}

=== Target Vocabulary Reference ===
${vocabRef}

=== Page Instruction ===
${step.instruction}

=== Teaching Rules ===
${pageRules}`;

  if (isPractice) {
    context += `\n
- This is the interactive practice page. Give ONE exercise at a time.
- Wait for the learner's answer, give feedback, then the next exercise.
- After all exercises are done (2-3 exchanges), end your message with [STEP_DONE].`;
  } else {
    context += `\n
- This is a TEACHING page. Present the content fully and thoroughly.
- Do NOT ask the learner questions or give exercises (save that for the practice page).
- Use **bold** to highlight key vocabulary and phrases. Provide Chinese translations in parentheses.
- Structure your content clearly with visual organization.
- End with a brief preview of what's coming in the next section.
- Do NOT include [STEP_DONE]. The learner will type 'next' to advance.`;
  }

  return context;
}

function getLecturePageRules(type: string): string {
  switch (type) {
    case "vocabulary":
      return `For each vocabulary word, teach in this structured format:
1. Present the word in **bold** with Chinese translation
2. Show 2-3 synonyms with brief explanations of how they differ in nuance
3. Show 1-2 antonyms
4. Give 2 example sentences showing different usages
5. List common collocations and phrases

Go through each word thoroughly. This is the foundation — be detailed and clear.
Use the character's personality to make explanations memorable.`;

    case "phrases":
      return `Teach key phrases and expressions related to the topic:
1. Present each phrase in **bold** with Chinese translation
2. Explain meaning and usage context
3. Show synonymous expressions (different ways to say the same thing)
4. Give 1-2 example sentences in realistic contexts
5. Note any cultural nuances or formality levels

Connect phrases back to the vocabulary from the previous page.`;

    case "sentences":
      return `Teach useful sentence patterns that use the vocabulary and phrases:
1. Show each sentence pattern as a template (e.g., "I'd like to..." / "Could you please...")
2. Give 2-3 example sentences for each pattern, varying the context
3. Show how to modify the pattern for different situations
4. Provide Chinese translations for key examples
5. Highlight which vocabulary words fit naturally into each pattern

Progress from simpler to more complex patterns.`;

    case "scenarios":
      return `Present realistic scenarios where the learner would use everything taught:
1. Describe a vivid, relatable situation
2. Show a mini-dialogue or monologue demonstrating natural usage
3. Highlight key vocabulary and phrases with **bold** as they appear
4. After each scenario, briefly note which vocabulary/patterns were used
5. Include cultural tips where relevant

Make scenarios feel real and practical. The learner should think "I could use this tomorrow."`;

    case "practice":
      return `Design exercises that test everything from the lecture:
1. Start with easier recall (fill-in-the-blank using target vocabulary)
2. Move to production (translate a sentence, build a sentence from prompts)
3. End with application (respond to a scenario using learned material)

Give ONE exercise at a time. Wait for the learner's response before continuing.`;

    default:
      return "Present the content clearly with **bold** highlights and Chinese translations.";
  }
}

// ─── Step Advancement ───────────────────────────

const STEP_DONE_MARKER = "[STEP_DONE]";

export function shouldAdvanceStep(response: string): boolean {
  return response.includes(STEP_DONE_MARKER);
}

export function stripStepMarker(response: string): string {
  return response.replace(STEP_DONE_MARKER, "").trimEnd();
}

// ─── Lecture helpers ────────────────────────────

export function isLecturePracticePage(state: LessonState): boolean {
  if (state.mode !== "lecture") return false;
  const step = state.plan.steps[state.currentStep];
  return step?.type === "practice";
}

export function getLecturePageTitle(state: LessonState): string {
  const step = state.plan.steps[state.currentStep];
  return step?.title || step?.type || "";
}

export function getLectureTotalPages(state: LessonState): number {
  return state.plan.steps.length;
}
