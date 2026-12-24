# Public AI service integration for SPF Assistant

## Objective

Reuse the FastAPI service, models, retrieval indexes and validation tools that
serve the SIASUN mini-program. Ship an optional AI assistant for desktop VS Code
with independently authorized accounts. Keep offline editing and the standalone
language server usable without an account or network.

## Contract and rollout

The existing mini-program keeps its routes and WeChat identity. A dedicated
`/vscode/v1` API on the same HTTPS origin uses personal bearer tokens. Its
storage is separate from mini-program sessions. The approved production
hostname still needs confirmation. Keep the extension URL empty by default.

| Workflow | API under `/vscode/v1` | Acceptance |
| --- | --- | --- |
| Account | `GET /me` | Display identity, expiration, available features and limits. |
| Ask About SPF | `POST /iqav1` | Show a complete one-shot answer beside the source. |
| Knowledge base | `/knowledge_base` | Continue a saved conversation and review references. |
| Generic coding | `/coding` and `/coding_generic` | Accept only final, validated RC4 or RC5 source. |
| Template programming | `/program_rag` and `/coding_template` | Select a category and review expanded code separately from its template. |
| Source analysis | `/coding_analysis` | Review an analysis that matches the submitted source. |

Enforce session ownership before every operation. Store only digests of issued
tokens. Default tokens to 30 days and allow administrators to rotate or revoke
them. Start with 10 generations per minute, 100 per day and two concurrent per
account. Report limits with HTTP 429 and a retry interval. Keep cancellation
available. Exclude credentials, prompts and source from operational logs.

## Changesets

Each step includes focused tests. Backend and client work can proceed in
parallel against the agreed API. Commit each coherent change in its owning
repository and pin the finished extension in the parent.

1. Export this plan and record release criteria.
2. Establish the existing HTTP and streaming contracts and an opt-in smoke test.
3. Implement personal token issuance, listing, rotation, revocation and expiry.
4. Mount an opt-in FastAPI application with restricted routes and isolated records.
5. Enforce atomic per-account quotas and streaming concurrency.
6. Configure HTTPS, streaming, access restrictions and rollback.
7. Add personal account checks and endpoint-scoped credentials to VS Code.
8. Share incremental UTF-8 and server-sent event handling across AI commands.
9. Add the assistant sidebar with persistent conversations, history and cancellation.
10. Add generic coding and template programming with reviewable drafts.
11. Add source analysis with an explicit source selection and read-only review.
12. Verify account isolation, cancellation, quota handling and client compatibility.
13. Package and test the 0.3.0 VSIX and document the public and legacy setups.
14. Update the parent documentation and extension revision.

## Verification and release boundaries

- Exercise two identities and revoked, rotated and expired credentials. Check
  all history and session operations, including cancellation and deletion.
- Replay fragmented streams, corrections, invalid final reports, disconnects,
  partial history and rejected selections. Never overwrite an active document.
- Exercise the main backend and mini-program suites. Verify both dialects in
  the source and freshly installed VSIX. Inspect package contents and verify
  offline operation, restricted workspaces and standalone server compatibility.
- Before deployment, run the authenticated smoke test using only synthetic
  data on an approved HTTPS staging service. Verify request limits, model
  capacity, data retention, account separation and rollback with the operator.
- Keep deployment, remote pushes and Marketplace publication separate from the
  local implementation. An operator can disable the public API independently
  and users can clear the backend URL to continue working offline.

## Progress

- Exported the plan against the 0.2.0 baseline. Implementation and release
  checks are tracked in the following changesets.
