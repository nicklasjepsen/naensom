# Nænsom — instructions for Claude

**All communication in this repo is in English** — prompts, commits, code, comments, docs, issues. The product UI is Danish-first (`da`) with English (`en`); that is the only place Danish appears.

## What this is

An open-source (AGPL-3.0) web app for one person with diabetes and the people around them: carb lookup (Danish products, barcodes, own dishes), a child-friendly `simpleMode`, and meals shown on the live glucose curve. **Mobile and desktop are both first-class** — installable PWA on phones for logging in the moment, a full desktop layout for review and admin; one responsive codebase, layouts designed per breakpoint. **It never takes a dose and never works out or suggests a dose to give now; it may show what the pump reports, and the one place it proposes anything about insulin is the advisory review of pump settings in the iPhone app.**

## Where things stand

- Application code and Azure resources exist. `main` includes the v0.1.0 foundation (passkeys, roles, settings, Dexcom Share and live glucose), v0.2.0 food/library/photos and meal logging, v0.3.0 meal curves, editing/comparison and day/week history, v0.3.1 the Dexcom Clarity CSV import (`shared/src/glucose/import/`, owner-only, readings and carb entries only), and v0.4.1 the AI features (`shared/src/ai/`, provider plugins, Say entry, photo estimate, meal observations, weekly summaries, evals under `evals/`; off until a provider is configured). v0.5.0 adds Nightscout and manual glucose sources, Open Food Facts corrections, the poller's managed identity, the deploy-your-own walkthrough and plugin guides, and Docker Compose (`docker/`). v0.6.x adds symptoms, dishes from recipes, food categories and the meal symbol. v0.7.0 adds the pump's own record (`shared/src/pump/`, `NightscoutPumpSource`, the 15-minute `pump-poll` timer, Settings → Pumpehistorik): boluses with their time and delivered units on the curves and their meals, unverified pump meals from the pump's carbs, owners and carers only, outside simpleMode.
- The **advisory review** in the iPhone app (`docs/superpowers/plans/2026-12-14-ios-advisory-review.md`; `shared/src/schemas/review.ts`, `shared/src/ai/review/`) ships in v0.8.12 (the relay) and in the iPhone build after it. It is off unless the server operator sets a provider (`LIVE_REVIEW_PROVIDER`) and lists the Nightscout host (`LIVE_REVIEW_HOSTS`).
- A merge or a push to `main` runs fast CI and deploys nothing. A version tag runs `release.yml`: full suites, infrastructure when changed, deployment and smoke checks, then a GitHub release and milestone closure. Check published GitHub releases for shipped versions; a failed run can leave Azure resources and a tag without a published release. See `docs/agent-workflow.md` §4–6.
- `README.md` describes current features; `CONTRIBUTING.md` covers contributing; `docs/operations.md` is the runbook; `infra/README.md` covers Azure/fork setup and `poller/README.md` the timer, adapter wiring and local CLI.
- `docs/superpowers/specs/2026-10-14-naensom-design.md` is the original design spec. **Read it before doing anything**, but distinguish its historical status and planned features from the implementation. `docs/ui-brief.md` is the original UI brief; `docs/design/` holds the hand-in and tokens; `docs/superpowers/plans/` holds versioned plans and the roadmap.

## Sequence for future milestones

1. **UI design in Claude Design** where new screens need it, building on `docs/design/` (exports, tokens, component list).
2. **Implementation plan** via the `writing-plans` skill from the spec + design. Save under `docs/superpowers/plans/`.
3. **Implement** milestone by milestone. Each plan names a milestone (`vX.Y.Z`); `/create-issues` puts it on the board, `/start-milestone` builds it as 4–6 vertical-slice lanes and releases it. TDD.

Do not skip to code before the plan exists and the owner has approved it.

## Working with agents

The operating model for building Nænsom with agent teams is `docs/agent-workflow.md`: who builds, who
reviews, what the owner decides. The pieces live in the repo:

- `.claude/agents/` — `planner`, `implementer`, `spec-guardian`, `reviewer`, `copy-reviewer`, `triage`. Each names the model it runs on; the workflows pass the same per role (`docs/agent-workflow.md` §2, "Which model runs which role").
- `.claude/workflows/` — `plan-to-issues`, `build-lanes`, `ship-milestone`, `review-pr`, `housekeeping-sweep` (run with the Workflow tool).
- `.claude/skills/` — `/create-issues`, `/start-milestone`, `/release`, `/gate-pr`, `/land`, `/housekeeping`: the procedures around them.
- `.github/workflows/ci.yml` — the fast suite, the only required check. `release.yml` — the only path to production, on a `vX.Y.Z` tag. `housekeeping.yml` — daily background triage and cleanup, outside PR CI.
- `.github/copilot-instructions.md` — the one set of review rules, shared by Codex, Copilot and the gate agents.

Codex lanes are always allowed to finish end to end (`docs/agent-workflow.md` §12). The Claude gate agents are off until the pre-1.0 audit; CI and Codex's review still gate every PR (`docs/agent-workflow.md` §5).

A milestone is a release: its title is the version, every issue carries it, and the tag with the same
name deploys production and creates the GitHub release. A lane owns only the paths its task names and
merges itself when the gates are green; nothing deploys on merge; anything labelled `needs-owner` waits
for the owner.

## Ad-hoc mode until v1.0.0

Decided 2026-10-15 to build faster before anyone uses the app (`docs/agent-workflow.md` §5):

- The owner, and an interactive Claude Code session running with the owner's `gh` credentials, may commit and push straight to `main`. The `main` ruleset keeps every rule for everyone else; only the Repository admin role bypasses it.
- Before any push, the local pre-push hook (`scripts/git-hooks/pre-push`, installed with `pnpm hooks:install`; needs gitleaks) runs the `ci.yml` gates: gitleaks on the pushed commits, typecheck, lint and unit tests on affected packages (including the dosing-vocabulary test), the docs checker tests and the Prisma schema check. About a minute. Never push to `main` with `--no-verify`.
- An ad-hoc commit still follows the conventions: conventional commit, DCO sign-off, tests next to code, docs updated in the same commit. The PR docs-declaration check does not run on a direct push, so check the docs list yourself. Codex review is optional for ad-hoc commits, required for lane PRs.
- The PR path stays for milestone lanes (`build-lanes`, implementer agents, `/land`), outside contributors, Dependabot and anything on the GitHub Actions token (`housekeeping.yml`, the triage agent).
- Nothing deploys from `main`. `release.yml` on a version tag is still the only path to production; the CI push job on `main` is the tripwire, and a red `main` is fixed forward within the hour or reverted.
- The mode ends at v1.0.0 with the pre-1.0 audit: the bypass is removed from the ruleset.

## Stack (decided)

pnpm monorepo: `web/` Next.js (App Router, TypeScript) on Azure Static Web Apps (Standard) · `poller/` Azure Function (Node 22, timer every 5 min) · `shared/` types and domain logic · `infra/` Bicep + GitHub Actions. Azure SQL **Basic** via Prisma. Azure Web PubSub for live push with an `events` table as source of truth. Key Vault + managed identity for all secrets. Blob Storage for photos. App Insights.

`desktop/` is the one piece outside pnpm: a .NET 10 WPF app for Windows (`desktop/README.md`) that shows the current glucose in the notification area, read from a Nightscout site with a read-only token until Nænsom has device tokens. The same hard rules apply (age with every value, no alarms that pretend to be a monitor, no dose advice). It builds in `.github/workflows/desktop.yml` on changes under `desktop/` and releases on a `desktop-vX.Y.Z` tag; `release.yml` and the `vX.Y.Z` tags never touch it.

`ios/` is the iPhone app, also outside pnpm (`ios/README.md`, plan `docs/superpowers/plans/2026-11-08-ios-follower-app.md`): XcodeGen's `project.yml` (the `.xcodeproj` is generated, never committed), the `FollowCore` Swift package whose `swift test` runs on Linux, a SwiftUI app and a Live Activity extension that build only on a Mac. Its Live Activity is kept current by Apple push from the poller (`poller/src/live/`), never by the app running in the background. Same hard rules; tags `ios-vX.Y.Z`.

Azure: owner's Proxus subscription, **dedicated resource group `frejsi`** (West Europe), domain `naensom.jepsen.ninja` from v0.7.8; `frejsi.jepsen.ninja` keeps answering and stays the passkey RP ID (`infra/README.md`, "Moving to a new address"). Nothing else goes in that resource group. The one exception to "everything in `frejsi`": the production database lives on an existing SQL server outside it (repository variable `SQL_SERVER_ID`), because Azure SQL is restricted in West Europe on the subscription (`infra/README.md`, "An existing SQL server"; issue #23).

The product was called Frejsi until 2026-11-08. These names keep `frejsi` on purpose, because changing them would sign people out, lose data or need Azure resources recreated, and no one sees them: the cookies (`frejsi_session`, `frejsi_theme`, `frejsi_locale`, `frejsi_space`), the database `frejsi` and its user `frejsi_app`, the Web PubSub hub `frejsi`, the resource group and every Azure resource name, the Entra app `frejsi-deploy`, and the Docker Compose project and volume names. Write "Nænsom" in prose and copy, and "naensom" where only ASCII works (package scope `@naensom/*`, user agents, file names).

## Hard rules

- **Insulin.** Nænsom never takes a dose and never changes anything on a pump or a site: it only reads. It never works out or suggests a dose to give now, for a meal or a correction. The one place it proposes anything about insulin is the **advisory review** in the iPhone app: asked for by the user, built from computed statistics over at least 14 days, it may propose changes to pump settings (basal rate, carb ratio, correction factor), each within the bounds the code enforces and each to be gone through with the diabetes team. Only that review gives an AI model insulin figures, and only it gets any back. Everywhere else the rule of 2026-11-19 stands: showing what the pump reports is allowed, and nothing else in code, AI output schemas, prompts or copy calculates or suggests anything about insulin. (Owner, 2026-12-14.) A test asserts that, outside the review, dosing vocabulary and unit amounts are absent from AI prompts and insight text, that no pump field reaches an AI input, that no copy pairs an insulin figure with advice, and that no schema key or enum value suggests anything; it holds the carve-out to exactly the review's schema module `shared/src/schemas/review.ts`, service folder `shared/src/ai/review/` and AI use `review` (`shared/src/dosing.test.ts`).
- Anything from OFF, Frida, AI or free text is `verified: false` until a human ticks it. `simpleMode` shows verified foods only.
- A glucose value is never rendered without its age.
- `viewer` role never receives glucose data — enforce in the API, not the UI.
- Raw readings never go to an AI model; only computed statistics. The one exception is the advisory review in the iPhone app (owner, 2026-12-15): when the phone's user has agreed to it in the app, the review's model is also given the fourteen days' records themselves (glucose readings, boluses and delivered basal, each with its date and time of day), with no name and nothing of the site. No other AI use gets a reading, and a phone that has not said its user agreed gets a review from the statistics alone. Photos/text only on an explicit user action. Per-space daily cap on AI calls.
- No secrets in the repo; no real people in seed data or docs; no PII in logs.
- Glucose sources and food sources are plugins behind interfaces (`GlucoseSource`, `FoodSource`). Nothing Danish is hard-coded.
- Glucose sources are read-only: Nænsom never writes to a CGM or glucose service (no uploads, no follower or alert changes), even when the credential would allow it; the Dexcom adapter calls only allow-listed endpoints. The one exception (owner, 2026-11-09) is the iPhone app's **invites**: with an admin token the owner adds on his own phone, it creates and deletes read-only (`readable`) Nightscout subjects marked as its own, through `/api/v2/authorization/subjects`, and nothing else (`ios/Packages/FollowCore/Sources/FollowCore/NightscoutInvites.swift`). That admin token stays in the phone's Keychain and never reaches the relay, the web app or a log.
- Every write goes through `emit(spaceId, type, payload)` so it reaches the `events` table and Web PubSub.

## The owner's vault

Nænsom is the owner's personal project. Its note in the owner's SecondBrain vault is
`90-personal/projects/Frejsi.md` (the vault keeps the old name), on the personal side. Never create a work-side note (`10-projects/`),
never add it to the vault root's active-projects list, and never link it from a work-side note. A lane
that wants to log something appends one row to that personal note's `## Log` table, or leaves it to
the orchestrating session.

## Conventions

- TypeScript strict everywhere. Zod schemas in `shared/` are the contract between web, poller and AI output.
- Conventional commits, DCO sign-off (`git commit -s`).
- Tests next to code; fixtures for external APIs (Dexcom Share, OFF); AI evals under `evals/` run in CI.
- Update affected docs in the same PR as the code. Every PR has `## Docs`, listing doc paths its diff actually changes, or `None needed: <concrete reason>`; Dependabot is exempt. Docs are `README.md`, `CONTRIBUTING.md`, `CLAUDE.md`, `AGENTS.md`, `docs/**` except `docs/design/**` and `docs/superpowers/plans/**`, `infra/README.md`, `poller/README.md` and `.env.example`. CI checks the declaration before installing dependencies; design exports and plans alone do not count.
- One PR per lane, and a lane is a vertical slice (adapter + poller + API + screen), not a layer. The gate agents read every line; the owner reads the PR summary and the gate reports. PR CI stays under five minutes; anything slower runs at release.
