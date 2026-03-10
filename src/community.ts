import { Agent } from "@mariozechner/pi-agent-core";
import type { Model } from "@mariozechner/pi-ai";
import { CHARACTERS, type Character, registerCharacter, buildCharacterGenerationPrompt, parseGeneratedCharacter, getAllCharacterNames, GRAMMAR_CHECK_PROMPT } from "./characters.js";
import { routeMessage } from "./router.js";
import { renderWelcome, registerCharacterColor } from "./theme.js";
import {
  type LessonState, type LessonMode,
  generateLessonPlan, generateLecturePlan,
  buildLessonContext,
  shouldAdvanceStep, stripStepMarker,
  isNavigationCommand, isLecturePracticePage,
  getLecturePageTitle, getLectureTotalPages,
} from "./lesson.js";

interface ConversationEntry {
  speaker: string; // "user" or character name
  message: string;
}

export class WhisperingWoodsCommunity {
  private agents: Map<string, Agent> = new Map();
  private conversationHistory: ConversationEntry[] = [];
  private currentCharacter: Character | null = null;
  private previousCharacterKey: string | null = null;
  private lessonState: LessonState | null = null;
  private lessonSuggestionPending = false;
  private consecutiveGrammarErrors = 0;
  private sameTopicCount = 0;
  private lastRoutedCharKey: string | null = null;

  constructor(
    private model: Model<any>,
    private apiKey: string,
    /** A lighter/cheaper model for routing decisions (optional, falls back to keyword routing) */
    private routerModel?: Model<any>,
    private routerApiKey?: string,
  ) {
    this.initializeAgents();
  }

  private initializeAgents(): void {
    for (const [key, char] of Object.entries(CHARACTERS)) {
      const apiKey = this.apiKey;
      const agent = new Agent({
        initialState: {
          systemPrompt: char.systemPrompt,
          model: this.model,
        },
        getApiKey: () => apiKey || undefined,
      });
      this.agents.set(key, agent);
    }
  }

  getRouterModel(): { model: Model<any>; apiKey: string } | undefined {
    if (this.routerModel) {
      return { model: this.routerModel, apiKey: this.routerApiKey ?? this.apiKey };
    }
    // Use the main model for routing too
    return { model: this.model, apiKey: this.apiKey };
  }

  async chat(
    userMessage: string,
    callbacks?: {
      /** Called once after routing, before streaming starts */
      onStart?: (character: Character, switchReason: string) => void;
      /** Called for each streamed token */
      onToken?: (token: string) => void;
      /** Called with grammar correction hint (if any errors found) */
      onGrammarHint?: (hint: string) => void;
      /** Called when lecture mode advances to a new page */
      onPageReady?: (page: number, totalPages: number, title: string) => void;
    },
  ): Promise<{ character: Character; response: string; switchReason: string }> {
    // Lesson mode — delegate to lesson handler
    if (this.lessonState) {
      return this.handleLessonTurn(userMessage, callbacks);
    }

    // Build conversation summary for context
    const summary = this.getConversationSummary();

    // Run grammar check and routing in parallel
    const routerConfig = this.getRouterModel();
    const [routeResult, grammarHint] = await Promise.all([
      routeMessage(
        userMessage,
        summary,
        routerConfig?.model,
        routerConfig?.apiKey,
      ),
      this.checkGrammar(userMessage),
    ]);

    // Show grammar hint before character responds & track errors
    if (grammarHint) {
      this.consecutiveGrammarErrors++;
      callbacks?.onGrammarHint?.(grammarHint);
    } else {
      this.consecutiveGrammarErrors = 0;
    }

    const { character: routedCharacter, reason, confidence } = routeResult;

    // If confidence is low, try creating a dynamic character
    let character = routedCharacter;
    if (confidence === "low") {
      const dynamic = await this.createDynamicCharacter(userMessage);
      if (dynamic) {
        character = dynamic.character;
        callbacks?.onStart?.(character, `🌿 A rustling in the undergrowth... a new friend emerges from the deeper woods!`);
        // Skip the normal onStart below since we already called it
        const charKey = dynamic.key;
        const agent = this.agents.get(charKey)!;
        const contextPrefix = this.buildContextPrefix(character);
        const fullPrompt = contextPrefix
          ? `${contextPrefix}\n\nThe learner says: ${userMessage}`
          : userMessage;

        let response = "";
        const unsubscribe = agent.subscribe((event) => {
          if (
            event.type === "message_update" &&
            event.assistantMessageEvent.type === "text_delta"
          ) {
            const delta = event.assistantMessageEvent.delta;
            response += delta;
            callbacks?.onToken?.(delta);
          }
        });

        try {
          await agent.prompt(fullPrompt);
        } finally {
          unsubscribe();
        }

        this.conversationHistory.push({ speaker: "user", message: userMessage });
        this.conversationHistory.push({ speaker: character.name, message: response });
        if (this.conversationHistory.length > 30) {
          this.conversationHistory = this.conversationHistory.slice(-20);
        }

        if (this.currentCharacter) {
          this.previousCharacterKey = this.currentCharacter.name.toLowerCase();
        }
        this.currentCharacter = character;

        return { character, response, switchReason: reason };
      }
    }

    const switched = this.currentCharacter?.name !== character.name;
    const switchReason = switched ? reason : "";
    if (switched && this.currentCharacter) {
      this.previousCharacterKey = this.currentCharacter.name.toLowerCase();
    }
    this.currentCharacter = character;

    // Notify caller which character was selected before streaming begins
    callbacks?.onStart?.(character, switchReason);

    const charKey = character.name.toLowerCase();
    const agent = this.agents.get(charKey);
    if (!agent) {
      throw new Error(`Agent not found for character: ${charKey}`);
    }

    // Inject conversation context if there's history from other characters
    let contextPrefix = this.buildContextPrefix(character);

    // Check if we should suggest a lesson, then inject hint
    this.shouldSuggestLesson();
    const suggestionHint = this.getLessonSuggestionContext();
    if (suggestionHint) {
      contextPrefix += suggestionHint;
    }

    const fullPrompt = contextPrefix
      ? `${contextPrefix}\n\nThe learner says: ${userMessage}`
      : userMessage;

    // Collect response
    let response = "";
    const unsubscribe = agent.subscribe((event) => {
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent.type === "text_delta"
      ) {
        const delta = event.assistantMessageEvent.delta;
        response += delta;
        callbacks?.onToken?.(delta);
      }
    });

    try {
      await agent.prompt(fullPrompt);
    } finally {
      unsubscribe();
    }

    // Record history
    this.conversationHistory.push({ speaker: "user", message: userMessage });
    this.conversationHistory.push({
      speaker: character.name,
      message: response,
    });

    // Keep history manageable
    if (this.conversationHistory.length > 30) {
      this.conversationHistory = this.conversationHistory.slice(-20);
    }

    // Track same-topic engagement for lesson suggestion
    const currentCharKey = character.name.toLowerCase();
    if (currentCharKey === this.lastRoutedCharKey) {
      this.sameTopicCount++;
    } else {
      this.sameTopicCount = 1;
      this.lastRoutedCharKey = currentCharKey;
    }

    return {
      character,
      response,
      switchReason,
    };
  }

  private async checkGrammar(userMessage: string): Promise<string | null> {
    // Skip grammar check for very short messages or commands
    if (userMessage.length < 5) return null;

    try {
      const grammarAgent = new Agent({
        initialState: {
          systemPrompt: GRAMMAR_CHECK_PROMPT,
          model: this.model,
        },
        getApiKey: () => this.apiKey || undefined,
      });

      let response = "";
      const unsubscribe = grammarAgent.subscribe((event) => {
        if (
          event.type === "message_update" &&
          event.assistantMessageEvent.type === "text_delta"
        ) {
          response += event.assistantMessageEvent.delta;
        }
      });

      try {
        await grammarAgent.prompt(userMessage);
      } finally {
        unsubscribe();
      }

      const trimmed = response.trim();
      if (trimmed === "OK" || trimmed.toLowerCase() === "ok") return null;
      return trimmed;
    } catch {
      return null; // Grammar check is non-critical, silently fail
    }
  }

  private async createDynamicCharacter(userMessage: string): Promise<{ character: Character; key: string } | null> {
    try {
      const existingNames = getAllCharacterNames().map((k) => CHARACTERS[k].name);
      const prompt = buildCharacterGenerationPrompt(userMessage, existingNames);

      const genAgent = new Agent({
        initialState: {
          systemPrompt: "You are a JSON generator. Output only valid JSON, no extra text.",
          model: this.model,
        },
        getApiKey: () => this.apiKey || undefined,
      });

      let response = "";
      const unsubscribe = genAgent.subscribe((event) => {
        if (
          event.type === "message_update" &&
          event.assistantMessageEvent.type === "text_delta"
        ) {
          response += event.assistantMessageEvent.delta;
        }
      });

      try {
        await genAgent.prompt(prompt);
      } finally {
        unsubscribe();
      }

      const character = parseGeneratedCharacter(response);
      if (!character) return null;

      const key = character.name.toLowerCase();
      registerCharacter(key, character);
      registerCharacterColor(key);

      // Create agent for the new character
      const agent = new Agent({
        initialState: {
          systemPrompt: character.systemPrompt,
          model: this.model,
        },
        getApiKey: () => this.apiKey || undefined,
      });
      this.agents.set(key, agent);

      return { character, key };
    } catch {
      return null;
    }
  }

  private buildContextPrefix(currentChar: Character): string {
    if (this.conversationHistory.length === 0) return "";

    const recent = this.conversationHistory.slice(-6);
    const contextLines = recent.map((entry) => {
      if (entry.speaker === "user") {
        return `Learner: ${entry.message}`;
      }
      return `${entry.speaker}: ${entry.message}`;
    });

    let prefix = `[Previous conversation in Whispering Woods — you are ${currentChar.name} ${currentChar.emoji}, joining the conversation]\n${contextLines.join("\n")}`;

    // Add relationship context when switching from another character
    if (this.previousCharacterKey && currentChar.relationships) {
      const relationship = currentChar.relationships[this.previousCharacterKey];
      if (relationship) {
        const prevChar = CHARACTERS[this.previousCharacterKey];
        if (prevChar) {
          prefix += `\n[You are continuing from ${prevChar.name}'s conversation — ${relationship}]`;
        }
      }
    }

    return prefix;
  }

  private getConversationSummary(): string {
    if (this.conversationHistory.length === 0) return "";
    const recent = this.conversationHistory.slice(-6);
    return recent
      .map((e) =>
        e.speaker === "user"
          ? `User: ${e.message}`
          : `${e.speaker}: ${e.message.substring(0, 80)}...`,
      )
      .join(" | ");
  }

  getWelcomeMessage(): string {
    const charLines = Object.entries(CHARACTERS).map(([key, char]) => ({
      key,
      emoji: char.emoji,
      name: char.name,
      role: char.role,
      personality: char.personality,
      focus: char.englishFocus,
    }));
    return renderWelcome(charLines);
  }

  // ─── Lesson / Lecture Mode ─────────────────────

  private resolveCharKey(characterKey?: string): string {
    return characterKey
      || this.currentCharacter?.name.toLowerCase()
      || Object.keys(CHARACTERS)[0];
  }

  private lockCharacter(charKey: string): { character: Character; agent: Agent } {
    const character = CHARACTERS[charKey];
    if (!character) throw new Error(`Character not found: ${charKey}`);
    const agent = this.agents.get(charKey);
    if (!agent) throw new Error(`Agent not found: ${charKey}`);

    if (this.currentCharacter) {
      this.previousCharacterKey = this.currentCharacter.name.toLowerCase();
    }
    this.currentCharacter = character;
    return { character, agent };
  }

  private async streamAgentResponse(
    agent: Agent,
    prompt: string,
    callbacks?: { onToken?: (token: string) => void },
  ): Promise<string> {
    let response = "";
    const unsubscribe = agent.subscribe((event) => {
      if (
        event.type === "message_update" &&
        event.assistantMessageEvent.type === "text_delta"
      ) {
        const delta = event.assistantMessageEvent.delta;
        response += delta;
        callbacks?.onToken?.(delta);
      }
    });
    try {
      await agent.prompt(prompt);
    } finally {
      unsubscribe();
    }
    return response;
  }

  private recordHistory(speaker: string, userMsg: string, charResponse: string): void {
    this.conversationHistory.push({ speaker: "user", message: userMsg });
    this.conversationHistory.push({ speaker, message: charResponse });
    if (this.conversationHistory.length > 30) {
      this.conversationHistory = this.conversationHistory.slice(-20);
    }
  }

  // ─── Interactive Lesson ───────────────────────

  async startLesson(
    topic?: string,
    characterKey?: string,
    callbacks?: {
      onStart?: (character: Character, switchReason: string) => void;
      onToken?: (token: string) => void;
    },
  ): Promise<void> {
    const charKey = this.resolveCharKey(characterKey);
    const { character, agent } = this.lockCharacter(charKey);
    const lessonTopic = topic || character.englishFocus;

    const plan = await generateLessonPlan(lessonTopic, charKey, character, this.model, this.apiKey);
    if (!plan) throw new Error("Failed to generate lesson plan. Please try again.");

    this.lessonState = { plan, currentStep: 0, turnInStep: 0, started: true, mode: "interactive" };

    callbacks?.onStart?.(character, "");

    const lessonContext = buildLessonContext(this.lessonState);
    const introPrompt = `${lessonContext}\n\nThe learner wants to start a lesson on "${lessonTopic}". Begin the lesson by introducing the vocabulary.`;

    let response = await this.streamAgentResponse(agent, introPrompt, callbacks);

    if (shouldAdvanceStep(response)) {
      response = stripStepMarker(response);
      this.lessonState.currentStep++;
    }
    this.lessonState.turnInStep++;
    this.recordHistory(character.name, `[Starting lesson: ${lessonTopic}]`, stripStepMarker(response));
  }

  // ─── Lecture Mode ─────────────────────────────

  async startLecture(
    topic?: string,
    characterKey?: string,
    callbacks?: {
      onStart?: (character: Character, switchReason: string) => void;
      onToken?: (token: string) => void;
      onPageReady?: (page: number, totalPages: number, title: string) => void;
    },
  ): Promise<void> {
    const charKey = this.resolveCharKey(characterKey);
    const { character, agent } = this.lockCharacter(charKey);
    const lectureTopic = topic || character.englishFocus;

    const plan = await generateLecturePlan(lectureTopic, charKey, character, this.model, this.apiKey);
    if (!plan) throw new Error("Failed to generate lecture plan. Please try again.");

    this.lessonState = { plan, currentStep: 0, turnInStep: 0, started: true, mode: "lecture" };

    callbacks?.onStart?.(character, "");
    callbacks?.onPageReady?.(1, plan.steps.length, getLecturePageTitle(this.lessonState));

    // Generate first page content
    const pageContext = buildLessonContext(this.lessonState);
    const firstPagePrompt = `${pageContext}\n\nThe learner is starting a lecture on "${lectureTopic}". Present Page 1 now.`;

    const response = await this.streamAgentResponse(agent, firstPagePrompt, callbacks);
    this.lessonState.turnInStep++;
    this.recordHistory(character.name, `[Starting lecture: ${lectureTopic}]`, response);
  }

  // ─── Unified Lesson Turn Handler ──────────────

  private async handleLessonTurn(
    userMessage: string,
    callbacks?: {
      onStart?: (character: Character, switchReason: string) => void;
      onToken?: (token: string) => void;
      onGrammarHint?: (hint: string) => void;
      onPageReady?: (page: number, totalPages: number, title: string) => void;
    },
  ): Promise<{ character: Character; response: string; switchReason: string }> {
    const state = this.lessonState!;

    if (state.mode === "lecture") {
      return this.handleLectureTurn(userMessage, callbacks);
    }

    return this.handleInteractiveLessonTurn(userMessage, callbacks);
  }

  private async handleInteractiveLessonTurn(
    userMessage: string,
    callbacks?: {
      onStart?: (character: Character, switchReason: string) => void;
      onToken?: (token: string) => void;
      onGrammarHint?: (hint: string) => void;
    },
  ): Promise<{ character: Character; response: string; switchReason: string }> {
    const state = this.lessonState!;
    const charKey = state.plan.character;
    const character = CHARACTERS[charKey];
    const agent = this.agents.get(charKey);
    if (!agent || !character) throw new Error(`Lesson character not found: ${charKey}`);

    const grammarPromise = this.checkGrammar(userMessage);
    callbacks?.onStart?.(character, "");

    grammarPromise.then((hint) => {
      if (hint) {
        this.consecutiveGrammarErrors++;
        callbacks?.onGrammarHint?.(hint);
      } else {
        this.consecutiveGrammarErrors = 0;
      }
    });

    const lessonContext = buildLessonContext(state);
    const contextPrefix = this.buildContextPrefix(character);
    const fullPrompt = contextPrefix
      ? `${contextPrefix}\n\n${lessonContext}\n\nThe learner says: ${userMessage}`
      : `${lessonContext}\n\nThe learner says: ${userMessage}`;

    const response = await this.streamAgentResponse(agent, fullPrompt, callbacks);
    await grammarPromise;

    const advance = shouldAdvanceStep(response);
    const cleanResponse = stripStepMarker(response);

    if (advance) {
      state.currentStep++;
      state.turnInStep = 0;
    } else {
      state.turnInStep++;
    }

    this.recordHistory(character.name, userMessage, cleanResponse);

    if (state.currentStep > 2) {
      this.lessonState = null;
    }

    return { character, response: cleanResponse, switchReason: "" };
  }

  private async handleLectureTurn(
    userMessage: string,
    callbacks?: {
      onStart?: (character: Character, switchReason: string) => void;
      onToken?: (token: string) => void;
      onGrammarHint?: (hint: string) => void;
      onPageReady?: (page: number, totalPages: number, title: string) => void;
    },
  ): Promise<{ character: Character; response: string; switchReason: string }> {
    const state = this.lessonState!;
    const charKey = state.plan.character;
    const character = CHARACTERS[charKey];
    const agent = this.agents.get(charKey);
    if (!agent || !character) throw new Error(`Lecture character not found: ${charKey}`);

    const isNav = isNavigationCommand(userMessage);
    const isPractice = isLecturePracticePage(state);
    const totalPages = getLectureTotalPages(state);

    // Case 1: "next" on a teaching page → advance to next page
    if (isNav && !isPractice) {
      state.currentStep++;
      state.turnInStep = 0;

      if (state.currentStep >= totalPages) {
        // Lecture fully complete
        this.lessonState = null;
        this.lastLessonJustEnded = true;
        return {
          character,
          response: "",
          switchReason: "",
        };
      }

      // Notify page change
      callbacks?.onPageReady?.(
        state.currentStep + 1,
        totalPages,
        getLecturePageTitle(state),
      );
      callbacks?.onStart?.(character, "");

      // Generate this page's content
      const pageContext = buildLessonContext(state);
      const pagePrompt = `${pageContext}\n\nThe learner is ready for the next section. Present Page ${state.currentStep + 1} now.`;

      const response = await this.streamAgentResponse(agent, pagePrompt, callbacks);
      state.turnInStep++;
      this.recordHistory(character.name, `[next → page ${state.currentStep + 1}]`, response);

      return { character, response, switchReason: "" };
    }

    // Case 2: Practice page — interactive mode with grammar check
    if (isPractice) {
      const grammarPromise = this.checkGrammar(userMessage);
      callbacks?.onStart?.(character, "");

      grammarPromise.then((hint) => {
        if (hint) {
          this.consecutiveGrammarErrors++;
          callbacks?.onGrammarHint?.(hint);
        } else {
          this.consecutiveGrammarErrors = 0;
        }
      });

      const pageContext = buildLessonContext(state);
      const fullPrompt = `${pageContext}\n\nThe learner says: ${userMessage}`;

      const response = await this.streamAgentResponse(agent, fullPrompt, callbacks);
      await grammarPromise;

      const advance = shouldAdvanceStep(response);
      const cleanResponse = stripStepMarker(response);

      if (advance) {
        // Practice done → lecture complete
        this.lessonState = null;
        this.lastLessonJustEnded = true;
      } else {
        state.turnInStep++;
      }

      this.recordHistory(character.name, userMessage, cleanResponse);
      return { character, response: cleanResponse, switchReason: "" };
    }

    // Case 3: Question during a teaching page (not "next", not practice)
    callbacks?.onStart?.(character, "");

    const pageContext = buildLessonContext(state);
    const questionPrompt = `${pageContext}\n\n[The learner has a question about the current teaching content. Answer it briefly and in-character, then remind them to type 'next' to continue.]\n\nThe learner asks: ${userMessage}`;

    const response = await this.streamAgentResponse(agent, questionPrompt, callbacks);
    state.turnInStep++;
    this.recordHistory(character.name, userMessage, response);

    return { character, response, switchReason: "" };
  }

  // ─── Lesson State Accessors ───────────────────

  isInLessonMode(): boolean {
    return this.lessonState !== null;
  }

  getLessonMode(): LessonMode | null {
    return this.lessonState?.mode ?? null;
  }

  getLessonStep(): number {
    return this.lessonState ? this.lessonState.currentStep + 1 : 0;
  }

  getLessonTotalSteps(): number {
    return this.lessonState ? this.lessonState.plan.steps.length : 0;
  }

  getLessonPageTitle(): string {
    return this.lessonState ? getLecturePageTitle(this.lessonState) : "";
  }

  isOnPracticePage(): boolean {
    return this.lessonState ? isLecturePracticePage(this.lessonState) : false;
  }

  isLessonComplete(): boolean {
    return this.lessonState === null && this.lastLessonJustEnded;
  }

  private lastLessonJustEnded = false;

  endLesson(): void {
    this.lessonState = null;
    this.lastLessonJustEnded = true;
  }

  clearLessonEndFlag(): void {
    this.lastLessonJustEnded = false;
  }

  shouldSuggestLesson(): boolean {
    if (this.lessonState || this.lessonSuggestionPending) return false;
    if (this.sameTopicCount >= 3 || this.consecutiveGrammarErrors >= 2) {
      this.lessonSuggestionPending = true;
      return true;
    }
    return false;
  }

  getLessonSuggestionContext(): string | null {
    if (!this.lessonSuggestionPending || !this.lastRoutedCharKey) return null;
    const char = CHARACTERS[this.lastRoutedCharKey];
    if (!char) return null;
    this.lessonSuggestionPending = false;
    return `\n[Hint: The learner seems very interested in this topic! At the end of your response, naturally suggest: "You seem really into this! Want me to give you a proper lesson? Just say 'learn' for interactive practice, or 'lecture' for a full structured course!" — keep it brief and in-character.]`;
  }

  getCurrentCharacter(): Character | null {
    return this.currentCharacter;
  }
}
