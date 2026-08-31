---
name: plan
description: "Build an implementation-ready spec through bounded clarification, evidence, trade-offs, and refinement. Triggers: planning, feature specs, architecture decisions, RFCs, work scoping, or 'is this worth it?'."
---

# Plan

Plan resolves decision-changing ambiguity before implementation. Keep default context small; load references only when needed.

## Phases

```text
CLARIFY → DISCOVER → DRAFT → REFINE → DONE
```

State phase and waiting condition at the end of each response.

### CLARIFY

- Ask only questions that can change scope, design, constraints, edge cases, or success criteria.
- Ask at most 3–5 pointed questions per round.
- Use the Question tool (`question_tool` in Pi), one question per call, with 2–5 numbered options. Never dump an interview into one message.
- Do not write a spec before at least one answered clarification round, except mechanical requests.

### DISCOVER

- Read the relevant files and current configuration before proposing changes.
- Load `librarian` for factual repository, library, or code-flow evidence.
- Load `domain-modeling` for terminology, relationships, bounded contexts, glossary updates, or ADRs.
- If both are needed, use Librarian evidence before Domain modeler language decisions.
- Do not use a separate skepticism skill or unavailable subagent/tool calls.

### DRAFT

Include:

- problem, users, and cost of inaction;
- constraints and non-goals;
- target architecture and ownership;
- ordered deliverables with dependencies and S/M/L/XL effort;
- behavioral/data contracts and integration points;
- acceptance criteria and test strategy;
- risks, mitigations, trade-offs, and assigned open items.

Use the relevant reference under `references/` for decisions, estimation, technical debt, or templates.

### REFINE

Reject the draft if any item is missing:

- bounded scope;
- resolved ambiguity or an assigned owner;
- testable acceptance criteria;
- ordered dependencies;
- explicit data shapes/interfaces where relevant;
- effort estimate;
- at least two realistic risks and mitigations.

Write the spec to `specs/<kebab-case-name>.md`. Plan approval does not approve remote mutations or implementation of an unrelated scope.

### DONE

Present concise discovery, recommendation, trade-offs, ordered deliverables, open items, and the spec path. Implementation starts only after user approval.
