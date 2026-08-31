/**
 * Pi Permission Gate Extension
 *
 * Config-driven allow/ask/deny rules for Pi agents.
 * Every matching rule and parsed shell command is evaluated; aggregate precedence is deny, ask, then allow.
 * Temporary deletions are allow candidates, not whole-call early exits.
 * Ambiguous shell syntax requires approval.
 * Policies merge from global and project scopes:
 * ~/.pi/permissions.json
 * ~/.pi/agent/permissions.json
 * .pi/permissions.json
 * .pi/permissions.local.json
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, normalize, relative, sep } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  redact as baseRedact,
  DEFAULT_PATTERNS,
  type SecretPattern,
} from "secret-sniff";
import { showQuestionDialog } from "../../utils/question-dialog.ts";

type Mode = "allow" | "ask" | "deny";

interface PathRules {
  allow?: string[];
  ask?: string[];
  deny?: string[];
}

interface ToolRule {
  default?: Mode;
  allow?: string[];
  ask?: string[];
  deny?: string[];
  temporaryPaths?: string[];
  paths?: PathRules;
}

interface Policy {
  defaultMode: Mode;
  logPath?: string;
  permissions: {
    tools: Record<string, Mode | ToolRule>;
  };
}

type ShellAnalysis =
  | { kind: "parsed"; commands: string[] }
  | { kind: "ambiguous"; reason: string };

interface PermissionEvidence {
  decision: Mode;
  subject: string;
  reason: string;
}

interface PermissionEvaluation {
  decision: Mode;
  evidence: PermissionEvidence[];
}

interface ToolRuleMatch {
  pattern: string;
  rule: Mode | ToolRule;
}

const DEFAULT_POLICY: Policy = {
  defaultMode: "deny",
  permissions: { tools: {} },
};

const MAX_LOG_INPUT_LENGTH = 200;

const envAssignment = (names: string) =>
  new RegExp(`(?:${names})[\\s]*[=:][\\s]*["']?([^\\s"',]{8,})["']?`, "gi");

const EXTRA_SECRET_PATTERNS: SecretPattern[] = [
  {
    id: "env.secret-value",
    regex: envAssignment("SECRET|_KEY|_TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH"),
    label: "secret env value",
  },
  {
    id: "env.connection-string",
    regex: envAssignment("DATABASE_URL|REDIS_URL|CONNECTION_STRING"),
    label: "connection string",
  },
  {
    id: "bearer.header",
    regex: /[Bb]earer\s+[A-Za-z0-9._~+/=-]{20,}/g,
    label: "Bearer token",
  },
];

const ALL_SECRET_PATTERNS: readonly SecretPattern[] = [
  ...DEFAULT_PATTERNS,
  ...EXTRA_SECRET_PATTERNS,
];

function redact(text: string): string {
  return baseRedact(text, { patterns: ALL_SECRET_PATTERNS });
}

function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const regexSource = escaped.replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${regexSource}$`, "s");
}

function expandPattern(pattern: string): string {
  return pattern.startsWith("~/") ? join(homedir(), pattern.slice(2)) : pattern;
}

function matchGlob(pattern: string, value: string): boolean {
  if (!value) return false;
  const expanded = expandPattern(pattern);
  const regex = globToRegex(expanded);
  if (regex.test(value)) return true;

  if (expanded !== pattern) {
    if (globToRegex(pattern).test(value)) return true;
  }

  const base = value.split("/").pop() ?? value;
  return regex.test(base);
}

function expandTemporaryPath(path: string): string {
  const root = normalize(tmpdir());
  if (path === "$TMPDIR" || path === "${TMPDIR}") return root;
  if (path.startsWith("$TMPDIR/")) {
    return join(root, path.slice("$TMPDIR/".length));
  }
  if (path.startsWith("${TMPDIR}/")) {
    return join(root, path.slice("${TMPDIR}/".length));
  }
  return expandPattern(path);
}

function isWithinTemporaryPath(
  path: string,
  roots: readonly string[],
): boolean {
  const isTmpdirExpression =
    path === "$TMPDIR" ||
    path.startsWith("$TMPDIR/") ||
    path === "${TMPDIR}" ||
    path.startsWith("${TMPDIR}/");
  if (path.includes("$") && !isTmpdirExpression) return false;

  const expandedPath = expandTemporaryPath(path);
  if (!isAbsolute(expandedPath)) return false;

  const normalizedPath = normalize(expandedPath);
  return roots.some((root) => {
    const normalizedRoot = normalize(expandTemporaryPath(root));
    return (
      normalizedPath !== normalizedRoot &&
      normalizedPath.startsWith(`${normalizedRoot}${sep}`)
    );
  });
}

function parseSimpleShellWords(command: string): string[] | undefined {
  const words: string[] = [];
  let current = "";
  let tokenStarted = false;
  let escaped = false;
  let quote: "'" | '"' | undefined;

  const pushWord = () => {
    if (!tokenStarted) return;
    words.push(current);
    current = "";
    tokenStarted = false;
  };

  for (const char of command) {
    if (escaped) {
      current += char;
      tokenStarted = true;
      escaped = false;
      continue;
    }

    if (quote === "'") {
      if (char === "'") quote = undefined;
      else current += char;
      continue;
    }

    if (quote === '"') {
      if (char === '"') quote = undefined;
      else current += char;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      tokenStarted = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      tokenStarted = true;
      continue;
    }
    if (char === "\n" || char === "\r") return undefined;
    if (/\s/.test(char)) {
      pushWord();
      continue;
    }
    if (";&|<>`()".includes(char)) return undefined;

    current += char;
    tokenStarted = true;
  }

  if (escaped || quote !== undefined) return undefined;
  pushWord();
  return words;
}

function isSimpleTemporaryRemovalCommand(
  command: string,
  temporaryPaths: readonly string[],
): boolean {
  const words = parseSimpleShellWords(command);
  if (!words) return false;

  let index = 0;
  if (words[index] === "command") index += 1;

  const executable = words[index];
  if (
    executable !== "rm" &&
    executable !== "/bin/rm" &&
    executable !== "/usr/bin/rm"
  ) {
    return false;
  }
  index += 1;

  let recursive = false;
  let force = false;
  let endOptions = false;
  const paths: string[] = [];

  for (; index < words.length; index += 1) {
    const word = words[index];
    if (!word) return false;

    if (!endOptions && word === "--") {
      endOptions = true;
      continue;
    }

    if (!endOptions && word.startsWith("-")) {
      if (word === "-") return false;
      if (word === "--recursive") {
        recursive = true;
        continue;
      }
      if (word === "--force") {
        force = true;
        continue;
      }
      if (word.startsWith("--")) return false;

      const shortOptions = word.slice(1);
      if (
        !shortOptions ||
        [...shortOptions].some(
          (option) => option !== "r" && option !== "R" && option !== "f",
        )
      ) {
        return false;
      }
      recursive ||= shortOptions.includes("r") || shortOptions.includes("R");
      force ||= shortOptions.includes("f");
      continue;
    }

    paths.push(word);
  }

  return (
    recursive &&
    force &&
    paths.length > 0 &&
    paths.every((path) => isWithinTemporaryPath(path, temporaryPaths))
  );
}

function isTemporaryRemovalCommand(
  command: string,
  temporaryPaths: readonly string[],
): boolean {
  return isSimpleTemporaryRemovalCommand(command, temporaryPaths);
}

function isIndirectShellExecution(command: string): boolean {
  if (command.includes("\n") || command.includes("\r")) return true;

  const words = parseSimpleShellWords(command);
  if (!words || words.length === 0) return true;

  const first = words[0];
  if (!first) return true;
  const executable = first.split("/").pop() ?? first;
  const shellExecutables = ["bash", "dash", "fish", "ksh", "sh", "zsh"];
  const evalFlags = ["-c", "--command", "-e", "--eval"];
  const controlKeywords = [
    "case",
    "coproc",
    "do",
    "done",
    "elif",
    "else",
    "esac",
    "fi",
    "for",
    "function",
    "if",
    "select",
    "then",
    "until",
    "while",
  ];

  if (controlKeywords.includes(executable)) return true;
  if ([".", "eval", "exec", "source", "xargs"].includes(executable)) {
    return true;
  }
  if (
    shellExecutables.includes(executable) &&
    words.some((word) => evalFlags.includes(word))
  ) {
    return true;
  }
  if (
    ["node", "nodejs", "perl", "python", "python3", "ruby"].includes(
      executable,
    ) &&
    words.some((word) => evalFlags.includes(word))
  ) {
    return true;
  }
  if (
    executable === "find" &&
    words.some((word) => word === "-exec" || word === "-execdir")
  ) {
    return true;
  }
  if (executable === "env") {
    const nestedShell = words.some(
      (word, index) =>
        index > 0 && shellExecutables.includes(word.split("/").pop() ?? word),
    );
    if (nestedShell) return true;
  }

  return false;
}

function analyzeShellCommand(command: string): ShellAnalysis {
  const commands: string[] = [];
  let current = "";
  let escaped = false;
  let quote: "'" | '"' | undefined;

  const pushCommand = () => {
    const trimmed = current.trim();
    if (trimmed) commands.push(trimmed);
    current = "";
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];

    if (escaped) {
      if (char === "\r" && next === "\n") {
        current += " ";
        index += 1;
      } else if (char === "\n" || char === "\r") {
        current += " ";
      } else {
        current += char;
      }
      escaped = false;
      continue;
    }

    if (quote === "'") {
      current += char;
      if (char === "'") quote = undefined;
      continue;
    }

    if (quote === '"') {
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char === '"') {
        quote = undefined;
        current += char;
        continue;
      }
      if ((char === "$" && next === "(") || char === "`") {
        return {
          kind: "ambiguous",
          reason: "Shell command substitution requires approval",
        };
      }
      current += char;
      continue;
    }

    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if ((char === "$" && next === "(") || char === "`") {
      return {
        kind: "ambiguous",
        reason: "Shell command substitution requires approval",
      };
    }
    if ("<>(){}".includes(char)) {
      return {
        kind: "ambiguous",
        reason: "Shell grouping or redirection requires approval",
      };
    }
    if (
      char === "#" &&
      (current.trim() === "" || /\s/.test(command[index - 1] ?? ""))
    ) {
      while (
        index + 1 < command.length &&
        command[index + 1] !== "\n" &&
        command[index + 1] !== "\r"
      ) {
        index += 1;
      }
      continue;
    }
    if (char === "\r" && next === "\n") {
      pushCommand();
      index += 1;
      continue;
    }
    if (char === "\n" || char === "\r") {
      pushCommand();
      continue;
    }
    if (char === ";" || char === "|" || char === "&") {
      pushCommand();
      if (next === char || (char === "|" && next === "&")) index += 1;
      continue;
    }

    current += char;
  }

  if (escaped || quote !== undefined) {
    return {
      kind: "ambiguous",
      reason: "Unterminated shell quote or escape requires approval",
    };
  }

  pushCommand();
  if (commands.some((item) => isIndirectShellExecution(item))) {
    return {
      kind: "ambiguous",
      reason: "Indirect or unsupported command execution requires approval",
    };
  }

  return { kind: "parsed", commands };
}

let moduleLogPath = "";

function initLog(cwd: string, policy: Policy): string {
  const dir = policy.logPath
    ? join(cwd, policy.logPath)
    : join(cwd, ".pi", "logs");
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  moduleLogPath = join(dir, `permission-gate_${ts}.jsonl`);
  return moduleLogPath;
}

function logDecision(
  tool: string,
  input: string,
  decision: Mode,
  reason?: string,
  targetLogPath?: string,
): void {
  const path = targetLogPath ?? moduleLogPath;
  if (!path) return;
  const entry = {
    ts: new Date().toISOString(),
    tool,
    input: redact(input.slice(0, MAX_LOG_INPUT_LENGTH)),
    decision,
    reason: reason ? redact(reason) : undefined,
  };
  try {
    appendFileSync(path, `${JSON.stringify(entry)}\n`);
  } catch {
    /* best-effort logging */
  }
}

function block(reason: string): BlockResult {
  return { block: true, reason };
}

function ask(reason: string): AskResult {
  return { ask: true, reason };
}

function normalizePath(path: string, cwd: string): string {
  if (!path) return path;
  const expanded = path.startsWith("~/")
    ? join(homedir(), path.slice(2))
    : path;
  const resolved = isAbsolute(expanded)
    ? relative(cwd, expanded)
    : normalize(expanded);
  return resolved.startsWith("..") ? expanded : resolved;
}

function extractInput(
  tool: string,
  input: Record<string, unknown>,
  cwd: string,
): string {
  switch (tool) {
    case "bash":
      return String(input.command ?? "");
    case "read":
    case "write":
    case "edit":
      return normalizePath(String(input.path ?? ""), cwd);
    case "grep":
      return String(input.pattern ?? "");
    case "find":
      return String(input.glob ?? "");
    default: {
      const serialized = JSON.stringify(input);
      return serialized ?? "";
    }
  }
}

type ResolvedToolCall = {
  toolName: string;
  input: Record<string, unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function resolveToolCall(
  toolName: string,
  input: Record<string, unknown>,
): ResolvedToolCall {
  if (toolName !== "mcp" || typeof input.tool !== "string" || !input.tool) {
    return { toolName, input };
  }

  if (typeof input.args !== "string") {
    return { toolName: input.tool, input: {} };
  }

  try {
    const parsed: unknown = JSON.parse(input.args);
    return {
      toolName: input.tool,
      input: isRecord(parsed) ? parsed : {},
    };
  } catch {
    return { toolName: input.tool, input: {} };
  }
}

function loadJsonFile(path: string): Policy | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Policy;
  } catch {
    return null;
  }
}

function mergeToolRules(
  base: Mode | ToolRule | undefined,
  local: Mode | ToolRule,
): Mode | ToolRule {
  if (typeof local === "string") return local;
  if (typeof base === "string" || base === undefined) return local;

  const merged: ToolRule = { ...base, ...local };
  if (base.allow || local.allow) {
    merged.allow = [...(base.allow ?? []), ...(local.allow ?? [])];
  }
  if (base.ask || local.ask) {
    merged.ask = [...(base.ask ?? []), ...(local.ask ?? [])];
  }
  if (base.deny || local.deny) {
    merged.deny = [...(base.deny ?? []), ...(local.deny ?? [])];
  }
  if (base.temporaryPaths || local.temporaryPaths) {
    merged.temporaryPaths = [
      ...(base.temporaryPaths ?? []),
      ...(local.temporaryPaths ?? []),
    ];
  }
  if (base.paths || local.paths) {
    merged.paths = {
      allow: [...(base.paths?.allow ?? []), ...(local.paths?.allow ?? [])],
      ask: [...(base.paths?.ask ?? []), ...(local.paths?.ask ?? [])],
      deny: [...(base.paths?.deny ?? []), ...(local.paths?.deny ?? [])],
    };
  }
  return merged;
}

function mergePolicies(base: Policy | null, local: Policy | null): Policy {
  if (!base && !local) return DEFAULT_POLICY;
  if (!base) return local ?? DEFAULT_POLICY;
  if (!local) return base;

  const merged: Policy = {
    defaultMode: local.defaultMode ?? base.defaultMode,
    permissions: { tools: { ...base.permissions.tools } },
  };

  for (const [tool, localRule] of Object.entries(
    local.permissions?.tools ?? {},
  )) {
    merged.permissions.tools[tool] = mergeToolRules(
      base.permissions.tools[tool],
      localRule,
    );
  }

  return merged;
}

function getPolicyPaths(cwd: string): string[] {
  const homePi = join(homedir(), ".pi");
  return [
    join(homePi, "permissions.json"),
    join(homePi, "permissions.local.json"),
    join(homePi, "agent", "permissions.json"),
    join(homePi, "agent", "permissions.local.json"),
    join(cwd, ".pi", "permissions.json"),
    join(cwd, ".pi", "permissions.local.json"),
  ];
}

function loadPolicy(cwd: string): Policy {
  let policy: Policy | null = null;
  for (const path of getPolicyPaths(cwd)) {
    policy = mergePolicies(policy, loadJsonFile(path));
  }
  return policy ?? DEFAULT_POLICY;
}

function getToolRules(toolName: string, policy: Policy): ToolRuleMatch[] {
  const matches: ToolRuleMatch[] = [];
  const exact = policy.permissions.tools[toolName];
  if (exact !== undefined) {
    matches.push({ pattern: toolName, rule: exact });
  }

  for (const [pattern, rule] of Object.entries(policy.permissions.tools)) {
    if (
      (pattern.includes("*") || pattern.includes("?")) &&
      matchGlob(pattern, toolName)
    ) {
      matches.push({ pattern, rule });
    }
  }

  return matches;
}

function getToolRule(
  toolName: string,
  policy: Policy,
): Mode | ToolRule | undefined {
  return getToolRules(toolName, policy)[0]?.rule;
}

function isToolAllowedAtSessionLevel(
  toolName: string,
  policy: Policy,
): boolean {
  const rules = getToolRules(toolName, policy);
  if (rules.some(({ rule }) => rule === "deny")) return false;
  if (rules.length === 0) return policy.defaultMode !== "deny";
  return true;
}

type BlockResult = { block: true; reason: string };
type AskResult = { ask: true; reason: string };
type EvaluationResult = AskResult | BlockResult | undefined;

function matchingPattern(
  patterns: readonly string[] | undefined,
  value: string,
): string | undefined {
  if (!patterns) return undefined;

  for (const pattern of patterns) {
    if (matchGlob(pattern, value)) return pattern;
  }

  if (value.includes("\n")) {
    for (const line of value.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      for (const pattern of patterns) {
        if (matchGlob(pattern, trimmed)) return pattern;
      }
    }
  }

  return undefined;
}

function evidence(
  decision: Mode,
  subject: string,
  reason: string,
): PermissionEvidence {
  return { decision, subject, reason };
}

function evaluateRuleMatch(
  toolName: string,
  value: string,
  policy: Policy,
  match: ToolRuleMatch,
): PermissionEvidence {
  const rule = match.rule;
  const source = ` (rule '${match.pattern}')`;

  if (rule === "deny") {
    return evidence("deny", value, `Tool '${toolName}' is denied${source}`);
  }
  if (rule === "ask") {
    return evidence(
      "ask",
      value,
      `Tool '${toolName}' requires approval${source}`,
    );
  }
  if (rule === "allow") {
    return evidence("allow", value, `Tool '${toolName}' is allowed${source}`);
  }

  const denyPattern = matchingPattern(rule.deny, value);
  if (denyPattern !== undefined) {
    return evidence(
      "deny",
      value,
      `'${value}' matches deny pattern '${denyPattern}' for ${toolName}${source}`,
    );
  }

  const deniedPath = matchingPattern(rule.paths?.deny, value);
  if (deniedPath !== undefined) {
    return evidence(
      "deny",
      value,
      `Path '${value}' is protected by '${deniedPath}'${source}`,
    );
  }

  if (
    toolName === "bash" &&
    rule.temporaryPaths &&
    isTemporaryRemovalCommand(value, rule.temporaryPaths)
  ) {
    return evidence("allow", value, `Temporary path removal allowed${source}`);
  }

  const askPattern = matchingPattern(rule.ask, value);
  if (askPattern !== undefined) {
    return evidence(
      "ask",
      value,
      `'${value}' matches ask pattern '${askPattern}' for ${toolName}${source}`,
    );
  }

  const askedPath = matchingPattern(rule.paths?.ask, value);
  if (askedPath !== undefined) {
    return evidence(
      "ask",
      value,
      `Path '${value}' requires approval by '${askedPath}'${source}`,
    );
  }

  const allowedPattern = matchingPattern(rule.allow, value);
  if (allowedPattern !== undefined) {
    return evidence(
      "allow",
      value,
      `'${value}' allowed by '${allowedPattern}'${source}`,
    );
  }

  const allowedPath = matchingPattern(rule.paths?.allow, value);
  if (allowedPath !== undefined) {
    return evidence(
      "allow",
      value,
      `Path '${value}' allowed by '${allowedPath}'${source}`,
    );
  }

  const toolDefault = rule.default ?? policy.defaultMode;
  if (toolDefault === "deny") {
    return evidence(
      "deny",
      value,
      `'${value}' is not in the allowlist for ${toolName}${source}`,
    );
  }
  if (toolDefault === "ask") {
    return evidence(
      "ask",
      value,
      `${value ? `'${value}'` : `Tool '${toolName}'`} requires approval${source}`,
    );
  }
  return evidence("allow", value, `Tool default allows '${value}'${source}`);
}

function evaluateSubject(
  toolName: string,
  value: string,
  policy: Policy,
): PermissionEvidence[] {
  const rules = getToolRules(toolName, policy);
  if (rules.length === 0) {
    return [
      evidence(
        policy.defaultMode,
        value,
        policy.defaultMode === "allow"
          ? `Default policy allows '${value}'`
          : policy.defaultMode === "ask"
            ? `Tool '${toolName}' requires approval by default`
            : `Tool '${toolName}' is not in the allowlist`,
      ),
    ];
  }

  return rules.map((match) =>
    evaluateRuleMatch(toolName, value, policy, match),
  );
}

function aggregateEvidence(
  evidenceItems: PermissionEvidence[],
): PermissionEvaluation {
  const decision = evidenceItems.some((item) => item.decision === "deny")
    ? "deny"
    : evidenceItems.some((item) => item.decision === "ask")
      ? "ask"
      : "allow";
  return { decision, evidence: evidenceItems };
}

function evaluationReason(evaluation: PermissionEvaluation): string {
  const reasons: string[] = [];
  for (const item of evaluation.evidence) {
    if (
      item.decision !== evaluation.decision ||
      reasons.includes(item.reason)
    ) {
      continue;
    }
    reasons.push(item.reason);
  }
  return reasons.join("; ");
}

function evaluateToolCallDetails(
  toolName: string,
  input: Record<string, unknown>,
  policy: Policy,
  cwd: string,
): PermissionEvaluation {
  const resolved = resolveToolCall(toolName, input);
  const value = extractInput(resolved.toolName, resolved.input, cwd);
  let subjects = [value];
  let ambiguityReason: string | undefined;

  if (resolved.toolName === "bash") {
    const analysis = analyzeShellCommand(value);
    if (analysis.kind === "parsed" && analysis.commands.length > 0) {
      subjects = analysis.commands;
    } else if (analysis.kind === "ambiguous") {
      ambiguityReason = analysis.reason;
    }
  }

  const evidenceItems = subjects.flatMap((subject) =>
    evaluateSubject(resolved.toolName, subject, policy),
  );
  if (ambiguityReason !== undefined) {
    evidenceItems.push(evidence("ask", value, ambiguityReason));
  }

  const evaluation = aggregateEvidence(evidenceItems);
  logDecision(
    resolved.toolName,
    value,
    evaluation.decision,
    evaluationReason(evaluation),
  );
  return evaluation;
}

function evaluateToolCall(
  toolName: string,
  input: Record<string, unknown>,
  policy: Policy,
  cwd: string,
): EvaluationResult {
  const evaluation = evaluateToolCallDetails(toolName, input, policy, cwd);
  const reason = evaluationReason(evaluation);

  if (evaluation.decision === "deny") return block(reason);
  if (evaluation.decision === "ask") return ask(reason);
  return undefined;
}

async function promptForPermission(
  toolName: string,
  input: string,
  reason: string,
  ctx: ExtensionContext,
): Promise<BlockResult | undefined> {
  const deny = (message: string) => {
    logDecision(toolName, input, "deny", message);
    return block(message);
  };

  if (!ctx.hasUI) {
    return deny(
      `Permission required but no interactive UI is available: ${reason}`,
    );
  }
  if (ctx.signal?.aborted) {
    return deny(`Permission request cancelled: ${reason}`);
  }

  const question = input
    ? `${reason}\n\n${toolName}: ${input}`
    : `${reason}\n\nAllow this tool call?`;
  const allowLabel = "Allow once";
  let allowed = false;

  try {
    if (ctx.mode === "tui") {
      const result = await showQuestionDialog(ctx.ui, {
        title: "Permission required",
        question,
        options: [
          {
            label: allowLabel,
            description: "Run this tool call",
          },
          {
            label: "Deny",
            description: "Block this tool call",
          },
        ],
        signal: ctx.signal,
      });
      allowed = result?.answer === allowLabel;
    } else {
      const allowChoice = `${allowLabel} — Run this tool call`;
      const choice = await ctx.ui.select(
        `Permission required\n\n${question}`,
        [allowChoice, "Deny — Block this tool call"],
        { signal: ctx.signal },
      );
      allowed = choice === allowChoice;
    }
  } catch {
    return deny(`Permission prompt failed: ${reason}`);
  }

  if (!allowed) {
    const outcome = ctx.signal?.aborted ? "cancelled" : "denied by user";
    return deny(`Permission ${outcome}: ${reason}`);
  }

  logDecision(toolName, input, "allow", `Approved by user: ${reason}`);
  return undefined;
}

export default function (pi: ExtensionAPI) {
  let policy: Policy = DEFAULT_POLICY;
  let projectCwd = "";

  pi.on("session_start", async (_event, ctx) => {
    projectCwd = ctx.cwd;
    policy = loadPolicy(projectCwd);
    initLog(projectCwd, policy);
  });

  pi.on("before_agent_start", async (_event, _ctx) => {
    const allowed = pi
      .getAllTools()
      .map((tool) => tool.name)
      .filter((name) => isToolAllowedAtSessionLevel(name, policy));
    pi.setActiveTools(allowed);
  });

  pi.on("tool_call", async (event, ctx) => {
    const resolved = resolveToolCall(event.toolName, event.input);
    const input = extractInput(resolved.toolName, resolved.input, projectCwd);
    const result = evaluateToolCall(
      event.toolName,
      event.input,
      policy,
      projectCwd,
    );
    if (!result || "block" in result) return result;

    return promptForPermission(resolved.toolName, input, result.reason, ctx);
  });
}

export type {
  AskResult,
  BlockResult,
  EvaluationResult,
  Mode,
  PathRules,
  PermissionEvidence,
  PermissionEvaluation,
  Policy,
  ShellAnalysis,
  ToolRule,
};
export {
  DEFAULT_POLICY,
  analyzeShellCommand,
  evaluateToolCall,
  evaluateToolCallDetails,
  expandPattern,
  extractInput,
  globToRegex,
  initLog,
  isToolAllowedAtSessionLevel,
  getPolicyPaths,
  loadJsonFile,
  loadPolicy,
  logDecision,
  MAX_LOG_INPUT_LENGTH,
  matchGlob,
  isTemporaryRemovalCommand,
  getToolRule,
  mergePolicies,
  mergeToolRules,
  normalizePath,
  promptForPermission,
  redact,
};
