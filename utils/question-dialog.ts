import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  Editor,
  type EditorTheme,
  Key,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";

export interface QuestionDialogOption {
  label: string;
  description?: string;
}

export interface QuestionDialogResult {
  answer: string;
  wasCustom: boolean;
  index?: number;
}

interface QuestionDialogOptions {
  question: string;
  options: readonly QuestionDialogOption[];
  title?: string;
  customAnswerLabel?: string;
  signal?: AbortSignal;
}

type DisplayOption = QuestionDialogOption & { isCustom?: boolean };

type QuestionDialogUI = ExtensionContext["ui"];

function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      lines.push("");
      continue;
    }

    let current = "";
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length > width && current) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

export function showQuestionDialog(
  ui: QuestionDialogUI,
  options: QuestionDialogOptions,
): Promise<QuestionDialogResult | null> {
  if (options.options.length === 0) {
    throw new Error("Question dialog requires at least one option");
  }

  const allOptions: DisplayOption[] = [...options.options];
  if (options.customAnswerLabel) {
    allOptions.push({
      label: options.customAnswerLabel,
      isCustom: true,
    });
  }

  return ui.custom<QuestionDialogResult | null>(
    (tui, theme, keybindings, done) => {
      let optionIndex = 0;
      let editMode = false;
      let cachedWidth: number | undefined;
      let cachedLines: string[] | undefined;
      let settled = false;

      const signal = options.signal;

      function finish(result: QuestionDialogResult | null) {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", cancel);
        done(result);
      }

      function cancel() {
        finish(null);
      }

      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) queueMicrotask(cancel);

      const editorTheme: EditorTheme = {
        borderColor: (text) => theme.fg("accent", text),
        selectList: {
          selectedPrefix: (text) => theme.fg("accent", text),
          selectedText: (text) => theme.fg("accent", text),
          description: (text) => theme.fg("muted", text),
          scrollInfo: (text) => theme.fg("dim", text),
          noMatch: (text) => theme.fg("warning", text),
        },
      };
      const editor = new Editor(tui, editorTheme);

      editor.onSubmit = (value) => {
        const trimmed = value.trim();
        if (trimmed) {
          finish({ answer: trimmed, wasCustom: true });
        } else {
          editMode = false;
          editor.setText("");
          refresh();
        }
      };

      function refresh() {
        cachedWidth = undefined;
        cachedLines = undefined;
        tui.requestRender();
      }

      function selectOption(index: number) {
        const selected = allOptions[index];
        if (selected.isCustom) {
          optionIndex = index;
          editMode = true;
          refresh();
        } else {
          finish({
            answer: selected.label,
            wasCustom: false,
            index: index + 1,
          });
        }
      }

      function handleInput(data: string) {
        if (editMode) {
          if (matchesKey(data, Key.escape)) {
            editMode = false;
            editor.setText("");
            refresh();
            return;
          }
          editor.handleInput(data);
          refresh();
          return;
        }

        if (keybindings.matches(data, "tui.select.up")) {
          optionIndex =
            (optionIndex - 1 + allOptions.length) % allOptions.length;
          refresh();
          return;
        }
        if (keybindings.matches(data, "tui.select.down")) {
          optionIndex = (optionIndex + 1) % allOptions.length;
          refresh();
          return;
        }

        if (
          data.length === 1 &&
          data >= "1" &&
          data <= String(allOptions.length)
        ) {
          selectOption(Number(data) - 1);
          return;
        }

        if (keybindings.matches(data, "tui.select.confirm")) {
          selectOption(optionIndex);
          return;
        }

        if (keybindings.matches(data, "tui.select.cancel")) {
          finish(null);
        }
      }

      function render(width: number): string[] {
        if (cachedLines && cachedWidth === width) return cachedLines;

        const renderWidth = Math.max(1, width);
        const lines: string[] = [];
        const add = (text: string) =>
          lines.push(truncateToWidth(text, renderWidth));

        const title = ` ${options.title ?? "Question"} `;
        add(
          theme.fg(
            "accent",
            `─${title}${"─".repeat(Math.max(0, renderWidth - title.length - 1))}`,
          ),
        );
        for (const line of wrapText(
          options.question,
          Math.max(10, renderWidth - 2),
        )) {
          add(` ${theme.fg("text", theme.bold(line))}`);
        }
        lines.push("");

        for (let i = 0; i < allOptions.length; i++) {
          const option = allOptions[i];
          const selected = i === optionIndex;
          const prefix = selected ? theme.fg("accent", " ❯ ") : "   ";
          const marker = option.isCustom ? "✎" : `${i + 1}.`;
          const label = `${marker} ${option.label}`;

          if (selected || (option.isCustom && editMode)) {
            add(prefix + theme.fg("accent", label));
          } else {
            add(prefix + theme.fg(option.isCustom ? "muted" : "text", label));
          }

          if (option.description) {
            add(`      ${theme.fg("muted", option.description)}`);
          }
        }

        if (editMode) {
          lines.push("");
          add(theme.fg("muted", " Your answer:"));
          for (const line of editor.render(Math.max(1, renderWidth - 2))) {
            add(` ${line}`);
          }
        }

        lines.push("");
        if (editMode) {
          add(theme.fg("dim", " Enter submit • Esc back to options"));
        } else {
          add(
            theme.fg(
              "dim",
              ` ↑↓ or 1-${allOptions.length} select • Enter confirm • Esc dismiss`,
            ),
          );
        }
        add(theme.fg("accent", "─".repeat(renderWidth)));

        cachedWidth = width;
        cachedLines = lines;
        return lines;
      }

      return {
        render,
        invalidate: () => {
          cachedWidth = undefined;
          cachedLines = undefined;
        },
        handleInput,
        dispose: () => {
          signal?.removeEventListener("abort", cancel);
        },
      };
    },
  );
}
