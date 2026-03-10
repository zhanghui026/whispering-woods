import * as readline from "node:readline";
import chalk from "chalk";
import { WhisperingWoodsCommunity } from "./community.js";
import { CHARACTERS } from "./characters.js";
import { loadPiModel } from "./model-config.js";
import { StreamRenderer, renderCharHeader, renderSwitchReason, renderGrammarHint, renderLessonStart, renderLessonStepTransition, renderLessonEnd, renderLectureStart, renderLecturePageHeader, renderLectureNav, CHARACTER_COLORS, ui } from "./theme.js";

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function prompt(question: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      resolve(answer);
    });
  });
}

async function main(): Promise<void> {
  const overrideProvider = process.env.LLM_PROVIDER;
  const overrideModel = process.env.LLM_MODEL;

  console.log(ui.info("Loading model from pi config..."));
  const resolved = loadPiModel(overrideProvider, overrideModel);
  console.log(ui.info(`Using model: ${chalk.bold(resolved.label)}`));

  const community = new WhisperingWoodsCommunity(
    resolved.model,
    resolved.apiKey,
  );

  console.log(community.getWelcomeMessage());
  console.log(ui.info("  💡 Type 'learn' for interactive lessons, 'lecture' for structured courses!\n"));

  while (true) {
    let promptLabel = "You > ";
    if (community.isInLessonMode()) {
      const mode = community.getLessonMode();
      if (mode === "lecture") {
        promptLabel = community.isOnPracticePage() ? "You (practice) > " : "You (lecture) > ";
      } else {
        promptLabel = "You (lesson) > ";
      }
    }
    const input = await prompt(ui.userPrompt(promptLabel));
    const trimmed = input.trim();

    if (!trimmed) continue;

    if (trimmed.toLowerCase() === "quit") {
      console.log(
        `\n${ui.tree("🌲")} ${ui.subtitle("The creatures of Whispering Woods wave goodbye. See you next time, learner!")} ${ui.tree("🌲")}\n`,
      );
      break;
    }

    // "learn" or "learn <topic>" — start lesson mode
    if (trimmed.toLowerCase().startsWith("learn")) {
      const topic = trimmed.slice(5).trim() || undefined;
      try {
        let renderer = null as StreamRenderer | null;
        const currentChar = community.getCurrentCharacter();
        const charName = currentChar?.name || "your guide";
        const charEmoji = currentChar?.emoji || "📖";

        console.log(ui.info("\n  Preparing lesson plan..."));

        await community.startLesson(topic, undefined, {
          onStart(character, _switchReason) {
            console.log(renderLessonStart(topic || character.name + "'s specialty", character.name, character.emoji));
            console.log(renderLessonStepTransition(1));
            const header = renderCharHeader(character.emoji, character.name, character.name.toLowerCase());
            process.stdout.write(`\n${header}`);
            renderer = new StreamRenderer((s) => process.stdout.write(s));
          },
          onToken(token) {
            renderer?.feed(token);
          },
        });
        renderer?.flush();
        console.log("\n");
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`\n${ui.error(`[Error] ${message}`)}\n`);
      }
      continue;
    }

    // "lecture" or "lecture <topic>" — start lecture mode
    if (trimmed.toLowerCase().startsWith("lecture")) {
      const topic = trimmed.slice(7).trim() || undefined;
      try {
        let renderer = null as StreamRenderer | null;

        console.log(ui.info("\n  Preparing lecture curriculum..."));

        await community.startLecture(topic, undefined, {
          onStart(character, _switchReason) {
            const header = renderCharHeader(character.emoji, character.name, character.name.toLowerCase());
            process.stdout.write(`\n${header}`);
            renderer = new StreamRenderer((s) => process.stdout.write(s));
          },
          onToken(token) {
            renderer?.feed(token);
          },
          onPageReady(page, totalPages, title) {
            // First page: show lecture banner + page header
            if (page === 1) {
              const char = community.getCurrentCharacter()!;
              console.log(renderLectureStart(topic || char.name + "'s specialty", char.name, char.emoji, totalPages));
            }
            console.log(renderLecturePageHeader(page, totalPages, title));
          },
        });
        renderer?.flush();
        // Show navigation hint after first page
        const step = community.getLessonStep();
        const total = community.getLessonTotalSteps();
        console.log(renderLectureNav(step, total));
        console.log();
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`\n${ui.error(`[Error] ${message}`)}\n`);
      }
      continue;
    }

    // "stop" — exit lesson/lecture mode early
    if (trimmed.toLowerCase() === "stop" && community.isInLessonMode()) {
      community.endLesson();
      console.log(renderLessonEnd());
      console.log();
      continue;
    }

    if (trimmed.toLowerCase() === "who") {
      console.log();
      for (const [key, char] of Object.entries(CHARACTERS)) {
        const colors = CHARACTER_COLORS[key];
        console.log(
          `  ${char.emoji} ${colors.name(char.name)} ${chalk.dim("—")} ${colors.text(char.role)} ${chalk.dim("|")} ${colors.highlight(char.englishFocus)}`,
        );
      }
      console.log();
      continue;
    }

    try {
      let renderer = null as StreamRenderer | null;
      const wasInLesson = community.isInLessonMode();
      const prevStep = community.getLessonStep();
      const prevMode = community.getLessonMode();

      await community.chat(trimmed, {
        onGrammarHint(hint) {
          console.log(`\n${renderGrammarHint(hint)}`);
        },
        onStart(character, switchReason) {
          if (switchReason) {
            console.log(`\n${renderSwitchReason(switchReason)}`);
          }
          const header = renderCharHeader(character.emoji, character.name, character.name.toLowerCase());
          process.stdout.write(`\n${header}`);
          renderer = new StreamRenderer((s) => process.stdout.write(s));
        },
        onToken(token) {
          renderer?.feed(token);
        },
        onPageReady(page, totalPages, title) {
          // Lecture page advanced — show page header before streaming
          console.log(renderLecturePageHeader(page, totalPages, title));
        },
      });

      renderer?.flush();
      console.log("\n");

      // Show transitions based on mode
      if (wasInLesson) {
        if (!community.isInLessonMode()) {
          // Lesson/lecture completed
          console.log(renderLessonEnd());
          console.log();
          community.clearLessonEndFlag();
        } else if (prevMode === "lecture") {
          // Show navigation hint after lecture pages
          const step = community.getLessonStep();
          const total = community.getLessonTotalSteps();
          if (!community.isOnPracticePage()) {
            console.log(renderLectureNav(step, total));
            console.log();
          }
        } else {
          // Interactive lesson step transition
          const newStep = community.getLessonStep();
          if (newStep > prevStep) {
            console.log(renderLessonStepTransition(newStep));
            console.log();
          }
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`\n${ui.error(`[Error] ${message}`)}\n`);
    }
  }

  rl.close();
}

main().catch(console.error);
