import { Agent } from "@mariozechner/pi-agent-core";
import type { Model } from "@mariozechner/pi-ai";
import { CHARACTERS, type Character } from "./characters.js";

function buildRouterPrompt(): string {
  const charDescriptions = Object.entries(CHARACTERS)
    .map(([key, char]) => `- **${key}**: ${char.role} — ${char.englishFocus}`)
    .join("\n");

  const charNames = Object.keys(CHARACTERS).join(", ");

  return `You are a routing system for "Whispering Woods", an English learning community.

Your job: Given a user's message, decide which character should respond.

## Characters
${charDescriptions}

## Rules
1. Respond with ONLY the character name in lowercase: ${charNames}
2. Match the topic of the user's message to the character's specialty
3. If the topic is ambiguous or general (like greetings), pick the character that hasn't spoken recently based on the conversation history
4. If the user explicitly asks to talk to a character, choose that character
5. Consider the conversation flow — don't switch too frequently for no reason
6. Output ONLY the character name, nothing else.`;
}

let lastCharacter: string = "";

export type Confidence = "high" | "medium" | "low";

export async function routeMessage(
  userMessage: string,
  conversationSummary: string,
  routerModel?: Model<any>,
  routerApiKey?: string,
): Promise<{ character: Character; reason: string; confidence: Confidence }> {
  // Check for explicit character mentions
  for (const [key, char] of Object.entries(CHARACTERS)) {
    const namePattern = new RegExp(
      `\\b${char.name}\\b|${char.emoji}|talk to ${key}|找${char.name}`,
      "i",
    );
    if (namePattern.test(userMessage)) {
      lastCharacter = key;
      return {
        character: char,
        reason: `You asked to talk to ${char.name}!`,
        confidence: "high",
      };
    }
  }

  // Keyword-based scoring as primary routing (fast, no LLM call needed)
  const scores: Record<string, number> = {};
  const lowerMessage = userMessage.toLowerCase();

  for (const [key, char] of Object.entries(CHARACTERS)) {
    scores[key] = 0;
    for (const keyword of char.topicKeywords) {
      if (lowerMessage.includes(keyword.toLowerCase())) {
        scores[key] += 1;
      }
    }
    // Slight bonus for not being the last speaker (variety)
    if (key !== lastCharacter) {
      scores[key] += 0.3;
    }
  }

  const maxScore = Math.max(...Object.values(scores));

  // If keywords give a clear winner, use it
  if (maxScore >= 1.5) {
    const winner = Object.entries(scores).sort((a, b) => b[1] - a[1])[0][0];
    const char = CHARACTERS[winner];
    lastCharacter = winner;
    return {
      character: char,
      reason: topicMatchReason(char),
      confidence: "high",
    };
  }

  // For ambiguous cases, use LLM router if a model is provided
  if (routerModel) {
    try {
      const routerAgent = new Agent({
        initialState: {
          systemPrompt: buildRouterPrompt(),
          model: routerModel,
        },
        getApiKey: () => routerApiKey || undefined,
      });

      let response = "";
      const unsubscribe = routerAgent.subscribe((event) => {
        if (
          event.type === "message_update" &&
          event.assistantMessageEvent.type === "text_delta"
        ) {
          response += event.assistantMessageEvent.delta;
        }
      });

      const contextMessage = conversationSummary
        ? `Recent conversation context: ${conversationSummary}\n\nNew user message: ${userMessage}`
        : userMessage;

      try {
        await routerAgent.prompt(contextMessage);
      } finally {
        unsubscribe();
      }

      const chosen = response.trim().toLowerCase();
      if (CHARACTERS[chosen]) {
        lastCharacter = chosen;
        return {
          character: CHARACTERS[chosen],
          reason: topicMatchReason(CHARACTERS[chosen]),
          confidence: "medium",
        };
      }
    } catch {
      // Fallback: if router fails, use scoring or round-robin
    }
  }

  // Fallback: pick the one with highest score, or round-robin
  const isLowConfidence = maxScore < 0.5;
  const fallbackKey =
    maxScore > 0
      ? Object.entries(scores).sort((a, b) => b[1] - a[1])[0][0]
      : getNextCharacter();

  const char = CHARACTERS[fallbackKey];
  lastCharacter = fallbackKey;
  return {
    character: char,
    reason: topicMatchReason(char),
    confidence: isLowConfidence ? "low" : "medium",
  };
}

function getNextCharacter(): string {
  const keys = Object.keys(CHARACTERS);
  if (!lastCharacter) return keys[0];
  const idx = keys.indexOf(lastCharacter);
  return keys[(idx + 1) % keys.length];
}

function topicMatchReason(char: Character): string {
  return `${char.emoji} ${char.name} (${char.role}) steps forward — this seems like a topic about ${char.englishFocus.toLowerCase()}.`;
}
