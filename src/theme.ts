import chalk, { type ChalkInstance } from "chalk";

/** Each character gets a unique color scheme */
export const CHARACTER_COLORS: Record<string, { name: ChalkInstance; text: ChalkInstance; highlight: ChalkInstance }> = {
  pi: {
    name: chalk.bold.yellow,
    text: chalk.yellow,
    highlight: chalk.bold.yellowBright,
  },
  lyra: {
    name: chalk.bold.magenta,
    text: chalk.magenta,
    highlight: chalk.bold.magentaBright,
  },
  cogsworth: {
    name: chalk.bold.cyan,
    text: chalk.cyan,
    highlight: chalk.bold.cyanBright,
  },
  flora: {
    name: chalk.bold.green,
    text: chalk.green,
    highlight: chalk.bold.greenBright,
  },
};

const DYNAMIC_PALETTES = [
  { name: chalk.bold.red, text: chalk.red, highlight: chalk.bold.redBright },
  { name: chalk.bold.blue, text: chalk.blue, highlight: chalk.bold.blueBright },
  { name: chalk.bold.white, text: chalk.white, highlight: chalk.bold.whiteBright },
  { name: chalk.bold.gray, text: chalk.gray, highlight: chalk.bold.blackBright },
  { name: chalk.bold.redBright, text: chalk.redBright, highlight: chalk.bold.red },
  { name: chalk.bold.blueBright, text: chalk.blueBright, highlight: chalk.bold.blue },
];

let dynamicPaletteIndex = 0;

export function registerCharacterColor(key: string): void {
  if (CHARACTER_COLORS[key]) return; // already registered
  const palette = DYNAMIC_PALETTES[dynamicPaletteIndex % DYNAMIC_PALETTES.length];
  CHARACTER_COLORS[key] = palette;
  dynamicPaletteIndex++;
}

export const ui = {
  title: chalk.bold.whiteBright,
  subtitle: chalk.dim,
  info: chalk.gray,
  error: chalk.red,
  switchArrow: chalk.dim.italic,
  userPrompt: chalk.bold.blueBright,
  vocab: chalk.bold.whiteBright.underline,
  vocabChinese: chalk.dim.italic,
  separator: chalk.dim,
  tree: chalk.green,
};

// ─── ANSI styles for streaming ──────────────────────────
// Use chalk.level to ensure consistency with chalk's color detection
const BOLD_ON = "\x1b[1;4;97m";     // bold + underline + bright white
const BOLD_OFF = "\x1b[22;24;39m";  // reset bold + underline + default fg
const ITALIC_ON = "\x1b[3m";        // italic
const ITALIC_OFF = "\x1b[23m";      // reset italic
const DIM_ON = "\x1b[2;3m";         // dim + italic
const DIM_OFF = "\x1b[22;23m";      // reset dim + italic

/**
 * Streaming markdown renderer.
 * Buffers potential markdown markers (* and **) and emits styled ANSI output.
 * Handles both **bold** and *italic* markers.
 * Call feed() with each token, flush() when streaming ends.
 */
export class StreamRenderer {
  private buffer = "";
  private inBold = false;
  private inItalic = false;
  private writer: (s: string) => void;

  constructor(writer: (s: string) => void) {
    this.writer = writer;
  }

  feed(token: string): void {
    this.buffer += token;
    this.drain();
  }

  flush(): void {
    // Force flush any remaining buffer
    if (this.inBold) {
      this.writer(this.buffer + BOLD_OFF);
      this.inBold = false;
    } else if (this.inItalic) {
      this.writer(this.buffer + ITALIC_OFF);
      this.inItalic = false;
    } else {
      this.writer(this.buffer);
    }
    this.buffer = "";
  }

  private drain(): void {
    while (this.buffer.length > 0) {
      if (this.inBold) {
        this.drainBold();
        return;
      } else if (this.inItalic) {
        this.drainItalic();
        return;
      } else {
        if (!this.drainNormal()) return;
        // drainNormal returns true if it changed state and we should loop
      }
    }
  }

  /** In bold mode: looking for closing ** */
  private drainBold(): void {
    while (this.buffer.length > 0) {
      const closeIdx = this.buffer.indexOf("**");
      if (closeIdx === -1) {
        if (this.buffer.endsWith("*")) {
          // Could be start of ** — hold it
          const safe = this.buffer.slice(0, -1);
          if (safe) this.writer(safe);
          this.buffer = "*";
          return;
        }
        this.writer(this.buffer);
        this.buffer = "";
        return;
      }
      // Emit content up to **, then close bold
      const boldContent = this.buffer.slice(0, closeIdx);
      this.writer(boldContent + BOLD_OFF);
      this.buffer = this.buffer.slice(closeIdx + 2);
      this.inBold = false;

      // Check for trailing (中文翻译) — peek ahead
      this.drainParenAnnotation();
      return;
    }
  }

  /** In italic mode: looking for closing * (but not **) */
  private drainItalic(): void {
    while (this.buffer.length > 0) {
      const starIdx = this.buffer.indexOf("*");
      if (starIdx === -1) {
        // No * yet — emit everything in italic
        this.writer(this.buffer);
        this.buffer = "";
        return;
      }
      // Check if it's ** (not a closing italic)
      if (starIdx + 1 < this.buffer.length && this.buffer[starIdx + 1] === "*") {
        // ** inside italic — unlikely in practice, emit up to it and close italic
        const content = this.buffer.slice(0, starIdx);
        this.writer(content + ITALIC_OFF);
        this.buffer = this.buffer.slice(starIdx);
        this.inItalic = false;
        return;
      }
      if (starIdx + 1 === this.buffer.length) {
        // * at end of buffer — might be start of **, hold it
        const safe = this.buffer.slice(0, starIdx);
        if (safe) this.writer(safe);
        this.buffer = "*";
        return;
      }
      // Single * followed by non-* — closing italic
      const content = this.buffer.slice(0, starIdx);
      this.writer(content + ITALIC_OFF);
      this.buffer = this.buffer.slice(starIdx + 1);
      this.inItalic = false;
      return;
    }
  }

  /**
   * In normal mode: looking for opening * or **.
   * Returns true if state changed (caller should loop), false if we need more tokens.
   */
  private drainNormal(): boolean {
    const starIdx = this.buffer.indexOf("*");
    if (starIdx === -1) {
      // No * at all — emit everything
      this.writer(this.buffer);
      this.buffer = "";
      return false;
    }
    if (starIdx + 1 === this.buffer.length) {
      // Single * at very end — could be start of ** or *, hold it
      const safe = this.buffer.slice(0, starIdx);
      if (safe) this.writer(safe);
      this.buffer = "*";
      return false;
    }
    // Emit text before the marker
    const before = this.buffer.slice(0, starIdx);
    if (before) this.writer(before);

    if (this.buffer[starIdx + 1] === "*") {
      // ** → bold
      this.writer(BOLD_ON);
      this.buffer = this.buffer.slice(starIdx + 2);
      this.inBold = true;
      return true;
    } else {
      // Single * → italic
      this.writer(ITALIC_ON);
      this.buffer = this.buffer.slice(starIdx + 1);
      this.inItalic = true;
      return true;
    }
  }

  /** After closing **, style any immediately following (annotation) as dim */
  private drainParenAnnotation(): void {
    // Match optional whitespace + (content)
    const match = this.buffer.match(/^(\s*)\(([^)]*)\)/);
    if (match) {
      const ws = match[1];
      const annotation = match[2];
      this.writer(`${ws}${DIM_ON}(${annotation})${DIM_OFF}`);
      this.buffer = this.buffer.slice(match[0].length);
      return;
    }
    // Could be partial — check if starts with whitespace+( but no closing )
    const partial = this.buffer.match(/^(\s*\([^)]*)$/);
    if (partial) {
      // Hold buffer, wait for more tokens
      return;
    }
  }
}

/**
 * Render a grammar correction hint below the user's input.
 * Styled as a subtle, non-intrusive learning hint.
 */
export function renderGrammarHint(hint: string): string {
  const lines = hint.split("\n").filter((l) => l.trim());
  const styled = lines
    .map((line) => `  ${chalk.dim("│")} ${chalk.dim.italic(line)}`)
    .join("\n");
  return `  ${chalk.dim("╭─ 💡 Language hint ──────────────────")}\n${styled}\n  ${chalk.dim("╰─────────────────────────────────────")}`;
}

/**
 * Render the character header line with color.
 */
export function renderCharHeader(emoji: string, name: string, charKey: string): string {
  const colors = CHARACTER_COLORS[charKey] ?? CHARACTER_COLORS.pi;
  return `${emoji} ${colors.name(name)} ${chalk.dim(">")} `;
}

/**
 * Render the switch reason line.
 */
export function renderSwitchReason(reason: string): string {
  return `  ${chalk.dim("→")} ${ui.switchArrow(reason)}`;
}

/**
 * Render lesson start banner.
 */
export function renderLessonStart(topic: string, charName: string, charEmoji: string): string {
  return `\n  ${chalk.dim("╭─ 📖 Lesson time! ───────────────────")}\n  ${chalk.dim("│")} ${charEmoji} ${chalk.bold(charName)} ${chalk.dim("will guide you through:")} ${chalk.bold.whiteBright(topic)}\n  ${chalk.dim("│")} ${chalk.dim.italic("Type 'stop' to end the lesson anytime")}\n  ${chalk.dim("╰─────────────────────────────────────")}`;
}

/**
 * Render step transition indicator.
 */
export function renderLessonStepTransition(step: number): string {
  const labels = ["Introduce", "Practice", "Wrap-up"];
  const label = labels[step - 1] || `Step ${step}`;
  return `\n  ${chalk.dim(`── Step ${step}/3: ${label} ──────────────────`)}`;
}

/**
 * Render lesson end banner.
 */
export function renderLessonEnd(): string {
  return `\n  ${chalk.dim("╭─────────────────────────────────────")}\n  ${chalk.dim("│")} 📖 ${chalk.dim("Lesson complete! Back to free chat.")}\n  ${chalk.dim("╰─────────────────────────────────────")}`;
}

/**
 * Render lecture start banner.
 */
export function renderLectureStart(topic: string, charName: string, charEmoji: string, totalPages: number): string {
  return `\n  ${chalk.dim("╭─ 🎓 Lecture Mode ───────────────────")}\n  ${chalk.dim("│")} ${charEmoji} ${chalk.bold(charName)} ${chalk.dim("will teach you:")} ${chalk.bold.whiteBright(topic)}\n  ${chalk.dim("│")} ${chalk.dim(`${totalPages} pages — from basics to real scenarios`)}\n  ${chalk.dim("│")} ${chalk.dim.italic("Type 'next' or '继续' to advance, 'stop' to exit")}\n  ${chalk.dim("╰─────────────────────────────────────")}`;
}

/**
 * Render lecture page header.
 */
export function renderLecturePageHeader(page: number, totalPages: number, title: string): string {
  const bar = "━".repeat(38);
  const pageType = page < totalPages ? "📝" : "✏️";
  return `\n  ${chalk.dim(bar)}\n  ${pageType} ${chalk.bold.whiteBright(`Page ${page}/${totalPages}`)} ${chalk.dim("—")} ${chalk.bold(title)}\n  ${chalk.dim(bar)}`;
}

/**
 * Render lecture page navigation hint.
 */
export function renderLectureNav(currentPage: number, totalPages: number): string {
  if (currentPage >= totalPages) {
    return `  ${chalk.dim("📖 Lecture complete!")}`;
  }
  const nextPage = currentPage + 1;
  const isLastTeaching = nextPage === totalPages;
  const hint = isLastTeaching
    ? `Type ${chalk.bold("'next'")} to start practice exercises`
    : `Type ${chalk.bold("'next'")} or ${chalk.bold("'继续'")} for the next page`;
  return `\n  ${chalk.dim("─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─ ─")}\n  ${chalk.dim("👉")} ${chalk.dim.italic(hint)}`;
}

/**
 * Render the welcome banner.
 */
export function renderWelcome(charLines: { emoji: string; name: string; role: string; personality: string; focus: string; key: string }[]): string {
  const lines: string[] = [];

  lines.push("");
  lines.push(ui.tree("  🌲 ") + ui.title("Welcome to Whispering Woods") + ui.tree(" 🌲"));
  lines.push(ui.subtitle("  A magical forest where four friends help you learn English!"));
  lines.push("");
  lines.push(ui.info("  Meet the residents:"));
  lines.push("");

  for (const c of charLines) {
    const colors = CHARACTER_COLORS[c.key];
    lines.push(
      `  ${c.emoji}  ${colors.name(c.name)} ${chalk.dim("—")} ${colors.text(c.role)} ${chalk.dim("|")} ${chalk.italic.dim(c.personality)}`,
    );
    lines.push(
      `      ${chalk.dim("Focus:")} ${colors.highlight(c.focus)}`,
    );
    lines.push("");
  }

  lines.push(ui.separator("  ─".repeat(25)));
  lines.push(`  ${ui.info("Just start talking! The right character will step forward.")}`);
  lines.push(`  ${ui.info('Say a name to pick one (e.g., "Hey Lyra"). Type')} ${chalk.bold("quit")} ${ui.info("to leave.")}`);
  lines.push("");

  return lines.join("\n");
}
