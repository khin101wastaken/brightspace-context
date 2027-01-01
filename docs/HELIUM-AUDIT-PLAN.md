# Helium implementation plan from the January 1, 2027 audit

**Start with H01, H06 and H07.** These can proceed independently in isolated copies. If only one owner is available, address H06 first, then H07 and H01. Hold unattended execution until H01–H05 pass review. Hold the complete desktop patch set until H08 and H09 pass.

Helium supervises and implements. Use one owner for each mission's source and tests. Codex performs the cold final review. This document is a proposed backlog. It does not authorize paid runs, applying patches, committing, publishing or changing a live installation.

## Starting evidence

The audit covered the working tree on `codex/tauri-desktop` at `0222994`, including untracked files. The broader review sampled high-change areas from December 18 onward. Astra 6.3 Medium reviewed the desktop and orchestration changes. The broader findings came from local source review and synthetic probes.

- Node 24.18.1 passed 104 desktop, 121 orchestration and 74 additional product tests, 299 distinct tests in total. This was a targeted run. The five desktop regression files produced nine failures against the original implementation across all five areas.
- Preserve the fixes in `packaging/desktop/retrieval-reader.mjs`, `lifecycle.mjs` and `discovery-policy.mjs`. No further production change was identified there.
- The audit reproduced the issues in H06–H11 with synthetic inputs. H12 and H13 require targeted cancellation and timing probes. H14–H20 are maintenance proposals. No installed upgrade, production traffic or macOS acceptance was exercised.
- Read [AGENTS.md](../AGENTS.md), [the handoff](HANDOFF.md) and the applicable [runner](../orchestration/README.md) or [queue](../orchestration/AUTONOMOUS.md) guide. Recheck HEAD, branch, status and current tests. Preserve existing edits. A clean copy of the original commit alone **omits the new orchestration modules and tests**.

## Parallel execution

Each row is a safe scheduling group given the scopes below. A later row can start as soon as its own prerequisites are met and an owner is available. A dependency means the earlier work has been integrated and the next mission has a fresh baseline. Never put dependent tasks in one autonomous queue. Queue ordering does not transfer candidate files.

| Group | May run in parallel | Conditions |
|---|---|---|
| A | H01, H06, H07 | Independent starting work. Give privacy and release defects priority. |
| B | H02, H08, H09 | H02 follows H01. H08 and H09 can also start in A. Keep desktop test changes in their assigned files. |
| C | H03, H10, H11, H12 | H03 follows H02. Product tasks can start earlier. H12 owns MCP files only. |
| D | H04, H13, H14 | H04 follows H03. H13 follows H10. H14 follows H07. |
| E | H05, H17, H18 | H05 follows H04. H17 follows H13. H18 follows H08 and H09. Run CI integration against stable runner inputs. |
| F | H15, H20 | H15 follows H01–H05. H20 follows H07 and H14. |
| G | H16, H19 | H16 follows H15. H19 follows H17 and H20. Keep H19 in its own document until the final reconciliation. |

**Serialization rules**

- Runner work shares `autonomous.mjs`, workflow code and tests. Use **H01 → H02 → H03 → H04 → H05 → H15 → H16**. Use interactive Helium for changes to the runner itself. Do not have the runner modify itself mid-run.
- Chrome work shares settings and worker code. Use **H10 → H13 → H17**. Release work shares the updater contract. Use **H07 → H14 → H20**.
- Parallel means disjoint, isolated work based on the same approved snapshot, including required untracked source. Never copy private state or caches. The checkout writer lock still applies. Do not run simultaneous paid writer commands in one checkout. If isolation is unavailable, serialize.
- The file lists below use repository-relative paths. **Scope** identifies intended edit candidates. **Inspect** indicates read-only context. New files are labeled. Add explicit imports and fixtures during preflight. If a mission needs another owner's file, stop and reconcile ownership before editing.
- The supervisor owns shared docs and final integration. Do not have multiple workers edit `AGENTS.md`, `docs/HANDOFF.md`, shared guides, generated files or package manifests concurrently. H18's workflow files and H19's new doc are exceptions within their own scopes.

## Common definition of done

1. Record the starting revision, input fingerprints and proposed write list. Use Node 24 and synthetic fixtures. Keep real browser sessions, credentials, vaults, consent and analytics endpoints untouched.
2. For each bugfix demonstrate the intended behavioral failure against HEAD. If the affected implementation is still uncommitted, also run against the exact pre-mission snapshot. A missing module on HEAD is **not** proof. Record the limitation and keep that gate outstanding until a suitable baseline exists.
3. Preserve failing assertions. Allow at most one targeted correction across verification and review combined. Explicitly set `repairBudget: 1` or zero. Never automatically rewrite failed assertions. A deliberate policy change may replace obsolete expectations only with documented, stronger coverage of the new rule.
4. Run the listed tests and independent acceptance and rejection probes. For Chrome changes run `npm run package:extension` and verify matching disposable browser and companion versions. For MCP use a fresh process. For rendering inspect actual image content and dimensions. Never deploy during tests.
5. Run `npm run check`, `npm run quality`, `npm test` and `git diff --check` on the integrated result before release readiness. Inspect new files separately. Run `npm --prefix packaging/desktop test` for desktop work. The root glob excludes desktop MJS tests.
6. Obtain one cold read-only Codex review of each final non-trivial or high-risk diff, or one combined review for an independent batch. Include new files, full tests, results and a specific risk question. Use `reviewBudget: 0` for autonomous tasks. Hold high-risk work if review is incomplete, unavailable or below the required reserve. Never use Codex for routine supervision.
7. Report candidate status separately from approval, application and release. Keep desktop patches separate from orchestration changes. Recheck inputs before applying approved work. Consolidate shared documentation once at milestone close.

## H01–H05 · Make supervision reliable

### H01 · Enforce one repair and freeze failing tests — P1

**Scope** — `orchestration/policy.mjs`, `orchestration/supervisor.mjs`, `orchestration/autonomous.mjs`, `orchestration/autonomous-example.json`, `tests/supervisor.test.mjs`, `tests/helium-autonomous.test.js`, `tests/helium-repair.test.js`.

**Change** — Use the policy module's effective repair allowance everywhere. Remove both independent two-repair defaults. Count test failures and reviewer revisions together. Persist a typed held state instead of inspecting exception text. Stop test-only missions when a proposed correction would rewrite a failing test.

**Acceptance**

- [ ] Omitted allowance permits one repair, zero permits none and two is rejected offline. A test repair followed by a review revision cannot trigger a second repair.
- [ ] A failure after the allowance is consumed stays held across restart, even if the verifier later returns green. No new paid call occurs.
- [ ] Mixed missions preserve test bytes. A failing test-only candidate remains available for diagnosis with no writable repair dispatch. Update example expectations accordingly.

### H02 · Validate recovery and completed artifacts — P1

**Scope** — `orchestration/autonomous.mjs`, `orchestration/journal.mjs`, `orchestration/bootstrap-5.mjs`, `tests/helium-autonomous.test.js`, `tests/bootstrap-5.test.mjs`. **Inspect** — `orchestration/mission.mjs`, `orchestration/bootstrap-4.mjs`.

**Change** — Share read-only validation between preview and resume. Verify completed tasks before the completed-run early return and before advancing to later tasks. Bind verdict evidence to the candidate and journal. Set the update timestamp before writing state and derived summaries.

**Acceptance**

- [ ] Complete A, pause before B, then independently remove or alter A's patch, edits, verdict and verification evidence. Every case blocks before new spending. Repeat with a fully completed run.
- [ ] Preview and resume agree on changed source bytes at unchanged HEAD, fixtures, runtime, deployment identity, task mapping and reservation ledger.
- [ ] An intact run resumes without replaying A or losing reservations. Summary and journal agree. Incomplete historical evidence yields a clear hold with no invented approval.

### H03 · Require meaningful baseline regression evidence — P1

**Scope** — `orchestration/mission.mjs`, `orchestration/verify.mjs`, `orchestration/workflow.mjs`, `orchestration/autonomous.mjs`, `tests/helium-supervision.test.js`, `tests/helium-autonomous.test.js`, `tests/helium-workflow.test.js`. **Inspect** — `orchestration/lead.mjs`, `orchestration/lifecycle.mjs`.

**Change** — Identify bugfix missions and their regression cases explicitly. Run the candidate tests over pinned baseline source, then identical tests over candidate source. Record the expected failure, test identities and source fingerprints. Keep non-bugfix work distinct.

**Acceptance**

- [ ] A real red-to-green regression passes. An already-green test, unrelated failure, missing dependency, syntax error, timeout, skipped case or empty regression file fails the evidence gate.
- [ ] One passing file cannot mask an empty declared regression. Changed test bytes invalidate prior evidence.
- [ ] Both solo and autonomous outcomes disclose missing evidence. Neither presents a bugfix as verified without it. Legitimate feature and documentation tasks still work.

### H04 · Require complete review and safe diagnostics — P1

**Scope** — `orchestration/agents.mjs`, `orchestration/policy.mjs`, `orchestration/autonomous.mjs`, `orchestration/workflow.mjs`, `orchestration/lifecycle.mjs`, `tests/helium-repair.test.js`, `tests/helium-autonomous.test.js`, `tests/helium-supervision.test.js`. **Inspect** — `tests/fixtures/helium-provider.mjs`.

**Change** — Block mandatory review before dispatch when the complete diff exceeds its input limit. Remove test-title substitution from the mandatory path. Generate repair prompts from trusted categories and identifiers. Keep untrusted diagnostic text local.

**Acceptance**

- [ ] At the byte limit the reviewer receives the complete patch. One byte above it produces a clear scope-reduction message and zero specialist calls. Include parameterized tests and multibyte text.
- [ ] Partial or stale review evidence cannot satisfy required approval. Unavailable quota still blocks high-risk changes.
- [ ] Synthetic private markers in test titles, syntax errors, assertion values, fixture output and stack traces never reach either repair prompt. Verify using fake providers only.

### H05 · Reject impossible budgets offline — P2

**Scope** — `orchestration/autonomous.mjs`, `orchestration/mission.mjs`, `orchestration/bootstrap-4.mjs`, `tests/helium-autonomous.test.js`, `tests/bootstrap-4.test.mjs`. **Inspect** — `orchestration/policy.mjs`.

**Change** — Compute minimum clean-run calls and usable time slices from the same policy used at dispatch. Preserve mandatory review capacity. Keep reservations for interrupted or uncertain calls.

**Acceptance**

- [ ] Two fresh tasks with three total calls fail offline. Four calls and sufficient time permit two builds and two reviews.
- [ ] Reject any unusable per-task slice before metering. Test exactly one second and just below it.
- [ ] A repair cannot silently consume the last required review call. Resume counts completed work and existing claims exactly once. The example queue still previews offline.

## H06–H09 · Privacy, releases and desktop hardening

### H06 · Make analytics revocation durable — P1

**Scope** — `companion/analytics.js`, `tests/companion-analytics.test.js`, `tests/analytics-offline.test.js`, `tests/analytics-integration.test.js`. **Inspect** — `companion/vault.js`, `companion/manage-assets/manage.js`, `companion/server.js`.

**Change** — Persist revocation independently of aggregate cleanup. Invalidate sending immediately, then remove pending counts and the installation identifier. Handle unreadable or unwritable storage explicitly. Never claim durable success if no persistence operation succeeded.

**Acceptance**

- [ ] In a fake vault enable reporting, record data, fail deletion after successful revocation, close and reopen. Reporting stays off and startup sends nothing.
- [ ] Test an interrupted shutdown, in-flight upload, failed revocation write, cleanup retry and endpoint change. Distinguish total storage failure from successful revocation with pending cleanup.
- [ ] Re-enabling requires explicit consent and a fresh identifier. Old counts never resume. Preserve encrypted storage and the existing report schema.

### H07 · Recognize split installer links — P1

**Scope** — `companion/update-check.js`, `tests/update-check.test.js`, `tests/public-download.test.js`. **Inspect** — `scripts/prepare-public-download.js`, `store/setup-guide.html`, `store/installer-download.html`.

**Change** — Recognize the publisher's exact direct and split installer links for Windows x64 and Mac arm64. Keep the current setup-page destination and bounded checks. Avoid generalizing the accepted URL grammar beyond the publisher's output.

**Acceptance**

- [ ] Pass generated setup HTML into the checker using synthetic installers at 25 MiB and one byte above. Verify both platforms and all four endings, including `.exe.html` and `.dmg.html`.
- [ ] A newer release reports available, equal reports current and older reports ahead. Reject other origins, wrong platforms, extra suffixes, partial chunks and checksum files.
- [ ] Existing redirect, timeout and size-limit tests remain green. No live downloads or publishing.

### H08 · Serialize Windows preference aliases — P1

**Scope** — `packaging/desktop/background.mjs`, `tests/desktop-preference-order.test.mjs`, `tests/desktop-background.test.mjs`. **Inspect** — `packaging/desktop/isolated.mjs`, `packaging/desktop/owner.mjs`.

**Change** — Use a consistent queue identity for supported aliases on ordinary case-insensitive Windows volumes. Preserve independent paths and case-sensitive platforms. Document the single-process boundary and the production owner's responsibility.

**Acceptance**

- [ ] Pause v0 migration of true through `Vault`, issue a save of false through `vault`, then release migration. A case-insensitive fixture retains false.
- [ ] Relative and resolved aliases serialize. Independent directories still proceed. A rejected operation preserves its error and releases the queue.
- [ ] Existing atomic-write, malformed-file, symlink and future-version rejection behavior remains intact. Use disposable paths for Windows checks.

### H09 · Separate executable and directory validation — P2

**Scope** — `packaging/desktop/registration.mjs`, `tests/desktop-registration.test.mjs`, `tests/desktop-registration-portal.test.mjs`. **Inspect** — `packaging/desktop/test-codex.mjs`, `companion/codex-setup.js`.

**Change** — Share segment validation while enforcing field-specific rules. Keep the classifier pure. Document the supported UNC hostname policy and preserve current restrictions unless separately approved.

**Acceptance**

- [ ] With matching expected and actual configuration, drive roots, bare UNC shares and trailing separators return conflict for command and script.
- [ ] Supported directories still admit roots and trailing separators. Ordinary file paths with spaces work.
- [ ] Preserve rejection of traversal, reserved names, unsupported aliases, mixed separators and unsafe object shapes. No live registration changes.

## H10–H13 · Runtime reliability

### H10 · Prevent stale automatic semester sync — P2

**Scope** — `extension/auto-sync.js`, `extension/background.js`, `tests/auto-sync.test.js`. **Inspect** — `extension/resources.js`, `extension/semester-picker.js`, `extension/sources.js`.

**Change** — Bind attempts to the semester and configuration generation. Recheck selection, pairing, active provider and busy state at dispatch. Preserve six-hour backoff for the unchanged selection.

**Acceptance**

- [ ] Switch from semester 1 to 2 while persisting the attempt. No sync for 1 occurs and the obsolete attempt does not suppress the valid schedule for 2.
- [ ] Disabling sync, disconnecting, changing pairings, switching to demo or starting a manual sync during an await prevents stale dispatch.
- [ ] Unchanged settings sync once. Failure backoff survives restart and overlapping ticks cannot duplicate work.

### H11 · Hold worker capacity through termination — P2

**Scope** — `companion/document-worker.js`, `tests/document-image.test.js`, `tests/document-text.test.js`. **Inspect** — `companion/document-image-worker.js`, `companion/document-image.js`.

**Change** — Separate caller settlement from reclamation. Release each slot exactly once after confirmed worker exit or successful termination. Handle termination rejection explicitly without silently declaring a live worker gone.

**Acceptance**

- [ ] Two mock workers with delayed termination block a third start even after both callers cancel. Confirmed exits restore capacity exactly once.
- [ ] Exercise cancellation, timeout, error, normal message, exit races and rejected termination. No unhandled rejection or late result reaches a settled caller.
- [ ] Text and image work still share the limit. Check ordinary PDF and dense slide outputs for dimensions, visual content and size limits.

### H12 · Propagate MCP cancellation and bound polling — P2

**Scope** — `mcp/server.js`, `mcp/library.js`, `tests/mcp.test.js`, `tests/mcp-diagnostics.test.js`. **Inspect** — `companion/requests.js`, `tests/catalog-sync.test.js`, `docs/MCP-CATALOG-SYNC.md`.

**Change** — Carry the caller's abort signal through document and catalog submissions, delays, polls, discovery and final metadata fetches. Share deadline handling while keeping operation-specific results.

**Acceptance**

- [ ] Cancel before submission, during delay, during a fetch and during final enrichment. No further requests are issued after cancellation.
- [ ] Zero wait returns promptly. A slow poll respects remaining wait time and returns a useful pending result when appropriate.
- [ ] Cancelling the caller's wait leaves existing durable jobs available. A fresh MCP process can retrieve their final status. Preserve provider isolation and existing activity cancellation.

### H13 · Confirm stored retrieval settings independently of connectivity — P2

**Scope** — `extension/background.js`, `extension/companion-client.js`, `tests/retrieval-control.test.js`, `tests/retrieval-reporter.test.js`, `tests/retrieval-lifecycle.test.js`. **Inspect** — `extension/retrieval-worker.js`, `companion/retrieval-control.js`, `companion/worker-channel.js`, `packaging/desktop/retrieval-reader.mjs`.

**Change** — Reproduce the 3.5-second confirmation versus five-second connection timing first. Confirm verified Chrome storage without waiting on slow reconnects. Preserve immediate pause and ensure older reconnects cannot override later choices.

**Acceptance**

- [ ] A controlled five-second connection delay still permits timely confirmation of a verified resume. Connectivity is reported separately and truthfully.
- [ ] Failed persistence, a replaced pairing or socket, mismatched replies and timeouts never produce false confirmation. No automatic preference retry.
- [ ] Rapid pause, resume and pause ends paused, with no stale active worker. Verify with matching disposable Chrome and companion versions.

## H14–H20 · Simplification and expansion

### H14 · Share the desktop release contract — P2

**Scope** — `companion/update-check.js`, `companion/background-updates.js`, proposed `companion/release-contract.js`, `tests/update-check.test.js`, `tests/background-updates.test.js`. **Inspect** — `scripts/prepare-public-download.js`, `tests/packaging.test.js`.

**Change** — Centralize platform IDs, version validation and ordering, and accepted artifact names. Keep scheduling, persistence, fetching and UI messaging outside the pure contract.

**Acceptance**

- [ ] Manual and background checks agree on three- and four-component versions, invalid input, unsupported targets and both supported platforms.
- [ ] H07 fixtures stay green. Cache invalidation, cadence, offline handling and cancellation remain unchanged.
- [ ] Packaged consumers resolve the shared module. No version bump or public URL change.

### H15 · Retire unverified execution — P2

**Scope** — `orchestration/run.mjs`, `orchestration/workflow.mjs`, `orchestration/lifecycle.mjs`, `orchestration/smoke.json`, `orchestration/solo-smoke.json`, `tests/helium-orchestration.test.js`, `tests/helium-workflow.test.js`. **Inspect** — `orchestration/README.md`, `orchestration/journal.mjs`.

**Change** — Inventory consumers and outstanding legacy batches. Migrate examples to verified missions. Retire new paid `run PLAN` executions. Preserve read-only historical inspection. Resolve pending approvals explicitly before retiring unjournaled application.

**Acceptance**

- [ ] Legacy execution gives actionable migration guidance without calling a provider. No route silently converts an unverified batch into a verified mission.
- [ ] Historical work remains inspectable. Pin checks, digest approval, rejection and crash recovery still work for verified missions.
- [ ] Supervisor reconciles CLI help, examples and docs in the same milestone. No cache deletion or automatic application.

### H16 · Separate orchestration responsibilities — P3

**Scope** — `orchestration/autonomous.mjs`, `orchestration/bootstrap-1.mjs` through `bootstrap-6.mjs`, their matching `tests/bootstrap-*.test.mjs` files, `tests/helium-foundations.test.js`, `tests/helium-autonomous.test.js`. **Inspect** — `orchestration/journal.mjs`, `orchestration/supervisor.mjs`, `orchestration/mission.mjs`, `orchestration/policy.mjs`.

**Change** — Use small sequential changes. First give the numbered modules descriptive names in order, such as queue, checkpoints, advisory decisions, budget ledger, recovery and deployment policy. Then extract duplicated responsibilities from the autonomous entry point into their established owners. Keep dormant remote features isolated.

**Acceptance**

- [ ] Inventory imports and update them atomically per rename. Keep the root test wrapper working. Avoid permanent aliases for internal names.
- [ ] Before and after each extraction, identical fake-provider scenarios produce equivalent ordering, costs, failure states, approvals and recovery outcomes.
- [ ] Preserve persisted formats, CLI behavior and H01–H05 invariants. No live relay integration, broad formatting rewrite or provider spending during tests.

### H17 · Centralize retrieval capability negotiation — P2

**Scope** — `extension/retrieval-protocol.js`, `extension/companion-client.js`, `extension/retrieval-worker.js`, `companion/worker-channel.js`, `tests/retrieval.test.js`, `tests/retrieval-connection.test.js`, `tests/document-formats.test.js`. **Inspect** — `companion/requests.js`, `extension/document-formats.js`, `tests/course-activity.test.js`.

**Change** — Make the existing protocol module responsible for negotiated support. Distinguish file transport, built-in reading, assignment attachments and lease heartbeats. Document the minimum peer versions before retiring any compatibility branch.

**Acceptance**

- [ ] A table-driven matrix covers current peers, supported older Chrome, older companion, absent capabilities and unknown flags across NYU and demo.
- [ ] Generic file support alone does not silently grant unrelated functionality. Supported older peers retain existing behavior through explicit rules.
- [ ] Unsupported actions return the correct update guidance. Preserve cancellation, lease renewal, pairing and provider boundaries. Verify matched and mixed disposable versions.

### H18 · Add desktop coverage to CI — P2

**Scope** — `.github/workflows/checks.yml`, `docs/WINDOWS-CI.md`. **Inspect** — `package.json`, `packaging/desktop/package.json`, `packaging/desktop/test-profile.mjs`, `tests/helium-foundations.test.js`, `.github/workflows/windows-installer.yml`.

**Change** — Add explicit desktop tests to Windows checks with Node 24 and required locked dependencies. Keep the existing Node 22 compatibility checks unless support changes separately. Verify orchestration under Node 24. Use interactive Helium because the headless source allowlist excludes workflow YAML.

**Acceptance**

- [ ] CI discovers desktop MJS tests and disposable profile tests. A synthetic failure in a disposable copy fails the job. Do not commit a failing test.
- [ ] Avoid duplicate bootstrap and supervisor execution via the existing JS wrapper. Distinguish desktop unit and profile checks from native installer, tray and live Chrome acceptance.
- [ ] Validate locally and record hosted CI separately when an authorized push exists. No release, deployment or installed profile changes.

### H19 · Record compatibility ownership and removal criteria — P3

**Scope** — proposed `docs/COMPATIBILITY.md`. **Inspect** — `docs/DECISIONS.md`, `docs/TAURI-DESKTOP.md`, `docs/ENCRYPTED-STORAGE.md`, `docs/EXTENSION-DISTRIBUTION.md`, `extension/private-storage.js`, `companion/vault.js`, `extension/retrieval-protocol.js`, `packaging/desktop/background.mjs`.

**Change** — Document each retained compatibility path with supported condition, purpose, owning module, regression coverage and measurable removal condition. Separate shipped versions from source and preview builds.

**Acceptance**

- [ ] Cover older Chrome and companion peers, credential and vault migration, preference migration, tray rollback, historical runner records and the H20 release transition.
- [ ] Mark unknown version floors as unresolved. Require evidence before removal. Identify protections that remain permanent, including plaintext export consent and provider isolation.
- [ ] Verify every implementation and test link. Supervisor adds cross-links during reconciliation. No behavior changes.

### H20 · Move release discovery to structured metadata — P3

**Scope** — `scripts/prepare-public-download.js`, `companion/update-check.js`, H14's release contract, `tests/public-download.test.js`, `tests/update-check.test.js`, `tests/background-updates.test.js`. **Inspect** — `store/setup-guide.html`, `scripts/build-common.js`, `docs/RELEASE-CHECKLIST.md`.

**Change** — Generate a small versioned release manifest from verified build metadata. Define platform, version, artifact type and canonical location. Stage publisher support before switching consumers. Keep installation user-initiated through the existing setup destination.

**Acceptance**

- [ ] Synthetic publisher output round-trips through the checker for both platforms, direct and split downloads. Reject missing, oversized, redirected, malformed, foreign-origin or unsupported-schema responses.
- [ ] A corrupt response cannot produce a false update or silently trigger a permissive fallback. Keep older clients working through the existing setup page during the documented transition.
- [ ] Document verification of the hosted manifest as a separate release prerequisite. Retire the HTML parser only after availability and rollback criteria are met. No publication as part of this mission.

## Supervisor closeout

Reconcile [AGENTS.md](../AGENTS.md), [HANDOFF.md](HANDOFF.md), [TAURI-DESKTOP.md](TAURI-DESKTOP.md), [the runner guide](../orchestration/README.md) and [the autonomous guide](../orchestration/AUTONOMOUS.md) after the relevant behavior lands. Replace the pending audit instruction with actual outcomes. Distinguish cached candidates awaiting review from already-applied working-tree changes. Keep one repair rule and one final-review policy across all guides.

Two optional test-only improvements can follow H08 and H09. Replace fixed microtask draining in `tests/desktop-owner-cleanup.test.mjs` with an explicit stop signal. Replace global timer interception and real-time waits in `tests/desktop-retrieval-reader-portal.test.mjs` with controlled timers. Keep all existing failure assertions and rerun the desktop suite.

**Return this evidence for each mission**

| Field | Required information |
|---|---|
| Identity | Mission ID, owner, baseline revision, uncommitted input pins and actual files changed |
| Reproduction | Expected failure, observed baseline outcome and any missing proof |
| Verification | Commands, pass and fail counts, independent probes and skipped platforms |
| Review | Full candidate digest, specific risk question, cold review disposition and unresolved issues |
| Integration | Candidate, approved, applied, integrated, committed and published states reported separately |
| Follow-up | Remaining blockers, compatibility decisions, required restarts and missions now unblocked |
