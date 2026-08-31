/**
 * question_tool - Lets the model ask a single multiple-choice question.
 *
 * - 2 to 5 model-provided options, plus an always-present "Write my own answer" option
 * - Popup UI: configured selection keys or number keys to pick
 * - "Write my own answer" opens an inline editor (Esc returns to the options)
 * - Esc on the options dismisses the question (the model is told you declined)
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import {
  QUESTION_TOOL_PARAMETER_DESCRIPTIONS,
  QUESTION_TOOL_PROMPT_GUIDELINES,
  QUESTION_TOOL_PROMPT_SNIPPET,
  QUESTION_TOOL_DESCRIPTION,
  buildQuestionToolResultMessage,
} from "./prompt.ts";
import {
  type QuestionDialogOption,
  showQuestionDialog,
} from "../../utils/question-dialog.ts";

const MIN_OPTIONS = 2;
const MAX_OPTIONS = 5;

const OptionSchema = Type.Object({
  label: Type.String({
    description: QUESTION_TOOL_PARAMETER_DESCRIPTIONS.optionLabel,
  }),
  description: Type.Optional(
    Type.String({
      description: QUESTION_TOOL_PARAMETER_DESCRIPTIONS.optionDescription,
    }),
  ),
});

const QuestionToolParams = Type.Object({
  question: Type.String({
    description: QUESTION_TOOL_PARAMETER_DESCRIPTIONS.question,
  }),
  options: Type.Array(OptionSchema, {
    minItems: MIN_OPTIONS,
    maxItems: MAX_OPTIONS,
    description: QUESTION_TOOL_PARAMETER_DESCRIPTIONS.options,
  }),
});

export type QuestionToolInput = Static<typeof QuestionToolParams>;

interface QuestionToolDetails {
  question: string;
  options: string[];
  answer: string | null;
  wasCustom: boolean;
  cancelled: boolean;
}

export default function questionTool(pi: ExtensionAPI) {
  pi.registerTool({
    name: "question_tool",
    label: "Question tool",
    description: QUESTION_TOOL_DESCRIPTION,
    promptSnippet: QUESTION_TOOL_PROMPT_SNIPPET,
    promptGuidelines: QUESTION_TOOL_PROMPT_GUIDELINES,
    parameters: QuestionToolParams,

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const reply = (
        text: string,
        answer: string | null = null,
        wasCustom = false,
      ) => ({
        content: [{ type: "text" as const, text }],
        details: {
          question: params.question,
          options: params.options.map((o) => o.label),
          answer,
          wasCustom,
          cancelled: answer === null,
        } satisfies QuestionToolDetails,
      });

      if (
        params.options.length < MIN_OPTIONS ||
        params.options.length > MAX_OPTIONS
      ) {
        throw new Error(
          `question_tool requires between ${MIN_OPTIONS} and ${MAX_OPTIONS} options (got ${params.options.length}). Retry with a valid number of options.`,
        );
      }

      if (ctx.mode !== "tui") {
        return reply(buildQuestionToolResultMessage({ kind: "no-ui" }));
      }

      if (signal?.aborted) {
        return reply(buildQuestionToolResultMessage({ kind: "cancelled" }));
      }

      const showQuestion = (uiSignal: AbortSignal) =>
        showQuestionDialog(ctx.ui, {
          question: params.question,
          options: params.options,
          customAnswerLabel: "Write my own answer…",
          signal: uiSignal,
        });

      let result: Awaited<ReturnType<typeof showQuestion>>;
      try {
        result = await showQuestion(signal ?? new AbortController().signal);
      } catch (error) {
        if (signal?.aborted) {
          return reply(buildQuestionToolResultMessage({ kind: "cancelled" }));
        }
        throw error;
      }

      if (!result) {
        return reply(buildQuestionToolResultMessage({ kind: "dismissed" }));
      }

      if (result.wasCustom) {
        return reply(
          buildQuestionToolResultMessage({
            kind: "custom",
            answer: result.answer,
          }),
          result.answer,
          true,
        );
      }

      return reply(
        buildQuestionToolResultMessage({
          kind: "selected",
          answer: result.answer,
          index: result.index,
        }),
        result.answer,
      );
    },

    renderCall(args, theme, _context) {
      let text = theme.fg("toolTitle", theme.bold("Question tool "));
      text += theme.fg(
        "muted",
        typeof args.question === "string" ? args.question : "",
      );
      const opts = Array.isArray(args.options)
        ? (args.options as QuestionDialogOption[])
        : [];
      if (opts.length > 0) {
        const numbered = opts.map((o, i) => `${i + 1}. ${o.label}`);
        text += `\n${theme.fg("dim", `  ${numbered.join("  ")}`)}`;
      }
      return new Text(text, 0, 0);
    },

    renderResult(result, _options, theme, _context) {
      const details = result.details as QuestionToolDetails | undefined;
      if (!details) {
        const first = result.content[0];
        return new Text(first?.type === "text" ? first.text : "", 0, 0);
      }

      if (details.cancelled || details.answer === null) {
        return new Text(theme.fg("warning", "✗ dismissed"), 0, 0);
      }

      if (details.wasCustom) {
        return new Text(
          theme.fg("success", "✓ ") +
            theme.fg("muted", "(wrote) ") +
            theme.fg("accent", details.answer),
          0,
          0,
        );
      }

      const idx = details.options.indexOf(details.answer) + 1;
      const display = idx > 0 ? `${idx}. ${details.answer}` : details.answer;
      return new Text(
        theme.fg("success", "✓ ") + theme.fg("accent", display),
        0,
        0,
      );
    },
  });
}
