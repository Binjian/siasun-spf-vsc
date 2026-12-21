# General Code Assistant

Product requirements · Draft 1 · December 19, 2026

**Product decision.** Build an editor assistant that helps a developer write, understand and check code while keeping the developer in control of what leaves the editor and what changes on disk. Start with desktop VS Code and SIASUN Script Language (SPF). Prove that a second language can use the same interaction model before expanding to other editors.

This document describes the general product. The [SPF extension guide](../README.md) describes the current pilot. All performance and adoption figures below are proposed targets.

## Problem and users

A developer often has to interrupt an edit to look up a command, compare examples from different versions, and work out whether a suggested change applies to the current project. In a restricted environment, that search may have to happen offline. In industrial programming, a syntactically correct instruction can still refer to the wrong frame, output or taught position.

| User | Job to be done | Successful outcome |
| --- | --- | --- |
| Developer learning a language | Start a file, discover idioms and understand unfamiliar code | Finish a small task without leaving the editor |
| Maintainer | Navigate existing code and isolate a defect | Locate the relevant definition, reproduce the diagnostic and verify the fix |
| Engineer working offline | Write code for a known target version | Use local help and checks with no account or network dependency |
| Reviewer or team lead | Assess suggested code and its assumptions | Distinguish what was checked from what still needs review |

## Core workflows

1. **Write locally.** Open a file, confirm the language and target version, choose a suggested construct and fill in the operands. The assistant shows errors at the relevant source ranges. Changing the target refreshes suggestions and checks without editing the document.
2. **Understand a selection.** Select unfamiliar code, enter a question and review the destination and context. Send only the question or explicitly include the selection. Read the answer beside the original. A cancelled request leaves the source untouched.
3. **Draft a solution.** Describe the behavior, constraints and target. Review the final candidate in a separate editor. Check diagnostics and assumptions, then deliberately copy or save the candidate. A failed check, a truncated stream or a response for another target cannot produce a successful draft.
4. **Revise existing code in a later release.** Request a change to a selected block. Inspect a diff, accept or reject each change and undo it in one operation. If the original has changed, require a fresh comparison.

## Requirements and release boundaries

P0 is the first usable release for one language. P1 extends the same workflows to reviewed edits and multiple languages. A release must satisfy every acceptance criterion in its scope.

| ID | Priority | Requirement | Acceptance criterion |
| --- | --- | --- | --- |
| G1 | P0 | Identify language and target | Show the target in the editor. Allow an override when two versions share a file type. Changing it leaves the file byte-for-byte unchanged. |
| G2 | P0 | Assist offline | Highlight source, complete common constructs with editable fields, and show concise explanations. All shipped examples parse under their declared target in the test suite. |
| G3 | P0 | Give actionable feedback | Refresh ranged diagnostics after edits, clear obsolete results, and identify skipped checks. A navigation action reaches the matching local definition. |
| G4 | P0 | Ask about code | Show a review step before transmission. With a selected block, verify that the prompt-only request contains none of the selection. Open answers separately as inert text. |
| G5 | P0 | Generate a reviewable draft | Show only the latest complete candidate after a successful check for its target. Replacements invalidate earlier checks. A draft never overwrites the active file. |
| G6 | P0 | Recover from failures | Handle cancellation, timeouts, rejected credentials, unavailable services and malformed responses. Keep local editing available and preserve all unsaved work. |
| G7 | P0 | Distribute independently | Build a versioned installation package from the lockfile. Install it in a fresh profile and complete the offline workflow without the source repository. |
| G8 | P1 | Offer reviewed edits | Show a diff tied to the original document version. Reject stale changes, support partial acceptance and provide undo. |
| G9 | P1 | Add a second language | Reuse consent, progress, settings and review controls. Supply a separate language profile with its own fixtures, symbol rules, validator and example catalog. |
| G10 | P1 | Explain evidence and limits | Link supporting references where available. Show check names, skipped checks and advisories next to a draft, separating model explanations from tool results. |

### Pilot mapping

The SPF pilot uses `.spf` for both RC4 and RC5, with RC5 as the configurable default. Its local grammar, instruction catalog and label resolution implement G1–G3. For example, an RC4 counter uses `ADD I1 1` and an RC5 counter uses `I[1] = I[1] + 1`. The [RC4](../examples/counter-rc4.spf) and [RC5](../examples/counter-rc5.spf) fixtures exercise the same behavior without physical motion.

For G4–G6 the optional provider uses llm-backend for one-shot questions and a new generic coding session for each draft. The client waits for a final validation result and stream completion before opening code. The user can inspect backend warnings and review, copy or save the draft. The pilot has no automatic apply operation, shared chat history or workspace indexing. A second language, changed-file diffs and a detailed evidence view remain future work.

## Trust and safety requirements

- **Default to local operation.** Opening files, typing, hovering and checking must cause zero assistant network requests. Restricted workspaces retain local features and cannot invoke online commands.
- **Minimize disclosure.** Show the backend destination, target, prompt and optional selection size before sending. Never attach unrelated buffers, repository files, terminal history or environment variables. Disclose server retention and possible external model processing. Store credentials per endpoint using the editor's secret store.
- **Handle generated content as data.** A backend response cannot execute a command, change settings, launch a tool or write a file. Refuse redirects and prevent credentials from crossing endpoints. Keep source and secrets out of client logs and usage metrics.
- **Report limits honestly.** Syntax and static checks cover specific language rules. They cannot establish functional correctness or physical safety. For SPF, qualified engineers must check controller options, point data, frames, I/O, interlocks and the workcell before use.
- **Exclude autonomous operation.** Controller connectivity, deployment, machine execution, unattended repository edits and training on user source are outside product scope.

## Evaluation and rollout

| Measure | Proposed release target | How to verify |
| --- | --- | --- |
| Local interaction | Warm completion p95 under 100 ms and refreshed diagnostics p95 under 500 ms after the last edit on a 1,000-line file | Record at least 100 edits per language profile on a documented reference machine. Include debounce time. |
| Correctness | All catalog defaults and positive fixtures parse, and every seeded error produces the expected location | Run fixture tests for both target versions, including multilingual comments, different line endings and exported job headers. |
| Data control | Zero unapproved network requests, unintended file writes or accepted partial drafts | Exercise offline, declined, cancelled, untrusted, malformed and failed-validation paths with a recording test provider. |
| Usability | At least 8 of 10 pilot users complete the starter, navigation and repair tasks unaided | Observe a consented trial using synthetic programs. Record task completion and elapsed time without collecting source. |
| Draft usefulness | At least 16 of 20 held-out requests satisfy a reviewer-defined behavior checklist after at most one revision | Pair automated checks with independent review. Count failures, timeouts and incorrect assumptions as unsuccessful. |

First gate the VSIX on local tests and an isolated installation. Then run a team pilot against an approved backend with synthetic inputs. Review task failures, privacy findings and language coverage before public distribution. A source disclosure or unintended edit blocks release. Users can disable the provider immediately by clearing its URL and continue editing locally.

Before P1, select the second language using observed demand, available validation tools and example quality. Decide which checks can run locally and what evidence the deployment is permitted to retain.
