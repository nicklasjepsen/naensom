# Instructions for Codex and other agents

Code review in this repository follows `.github/copilot-instructions.md`. Read that file first and
apply it as written: what to report, what not to report, and how to behave on a re-review. It is the
one place the review rules live, shared with Copilot and with Claude Code's gate agents; do not add
rules of your own beside it.

The working rules (hard rules, stack, conventions) are in `CLAUDE.md`. How the agent teams build
this project, and what they must never do, is in `docs/agent-workflow.md`. All of it applies to you.

The insulin rule was rewritten on 2026-12-14: Nænsom never takes a dose, never changes anything on
a pump or a site, and never works out or suggests a dose to give now. The one place it proposes
anything about insulin is the advisory review in the iPhone app, which may propose changes to pump
settings within the bounds the code enforces; only that review gives an AI model insulin figures or
gets any back. Showing what the pump reports is allowed. The full wording is under "Hard rules" in
`CLAUDE.md`; outside the review the rule of 2026-11-19 stands, and nothing else about it is looser.
