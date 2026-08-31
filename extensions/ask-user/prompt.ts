/** Model-facing schema descriptions for the Question tool. */
export const QUESTION_TOOL_PARAMETER_DESCRIPTIONS = {
  optionLabel: "Short display label for this option",
  optionDescription: "Optional one-line description shown below the label",
  question: "One question to ask the user",
  options:
    "Between 2 and 5 answer options. A free-form 'write my own answer' option is always appended automatically - never include one yourself.",
};

/** Describes the one-question interaction and dismissible free-form fallback. */
export const QUESTION_TOOL_DESCRIPTION =
  "Question tool: ask the user one multiple-choice question (2-5 options). A free-form 'write my own answer' option is always added automatically, and the user may dismiss the question without answering. Ask exactly one question per call.";

/** Adds the Question tool capability to the model's available-tools prompt. */
export const QUESTION_TOOL_PROMPT_SNIPPET =
  "Use Question tool for one structured decision question (2-5 options plus a free-form answer)";

/** Guides the model to use one structured question at a time. */
export const QUESTION_TOOL_PROMPT_GUIDELINES = [
  "Use the Question tool (registered as question_tool) for enumerable decisions instead of asking in plain text.",
  "Ask one question per Question tool call; ask follow-up questions in subsequent calls.",
  "For push, PR creation, external comments/replies, or review-thread resolution, present exact target and action first, then use Question tool and wait for approval.",
];

/** Builds the behavioral tool-result message returned for a Question tool outcome. */
export function buildQuestionToolResultMessage(
  outcome:
    | { kind: "no-ui" }
    | { kind: "cancelled" }
    | { kind: "dismissed" }
    | { kind: "custom"; answer: string }
    | { kind: "selected"; answer: string; index: number | undefined },
) {
  switch (outcome.kind) {
    case "no-ui":
      return "No interactive UI is available, so the Question tool could not be shown. Ask the user in plain text instead.";
    case "cancelled":
      return "Cancelled";
    case "dismissed":
      return "User dismissed the Question tool without answering. Do not assume an answer; proceed accordingly or ask differently.";
    case "custom":
      return `User wrote their own answer: ${outcome.answer}`;
    case "selected":
      return `User selected option ${outcome.index}: ${outcome.answer}`;
  }
}
