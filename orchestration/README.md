# Helium worker runs

Run from the checkout root with Node 24 and Git. Local status, preflight, review, apply, integration and manual advice need no provider sign-in. Live implementation needs signed-in `agy`. Codex is optional. Run `node orchestration/run.mjs help` to see the command list.

## Recommended workflow

See [AGENTS.md](../AGENTS.md#development-and-orchestration-workflow) for the locked-in policy:

- **Default:** Interactive Helium directly (one short chat per task, single owner for code + tests). Use this headless runner mainly for **2+ disjoint small tasks**, strict temp-copy / frozen-test isolation, or plain PowerShell runs.
- **Quality:** For every bugfix, prove the new regression test **fails against `HEAD`** and add independent accept + reject probes on tricky logic. Cap repairs at **1** before diagnosing.
- **Codex role.** Follow the [shared mission cap](../AGENTS.md#mission-scope-and-review-budget). Choose one route before dispatch. Use `reviewBudget: 0` for external final review or `reviewBudget: 1` with a specific question for the built-in review. A runner review consumes the same allowance as a direct CLI review.
- **Neon:** Live `neon-relay` supervision is **parked**. Use Neon only via manual sanitized briefs below.

## Run a supervised queue

For a sequence of 2+ independent small tasks (disjoint files) with Helium High implementation, tests, separate High review and bounded corrections, use the [autonomous runner](AUTONOMOUS.md). Default `reviewBudget: 0` per task and run one combined cold Codex review on the final diff before applying. Start with `node orchestration/run.mjs autonomous orchestration/autonomous-example.json` for a free preview. Only `--start` can launch workers. Candidates stay in the local cache for inspection.

## Start a verified mission

Use a short-lived terminal session. Keep task files and replies in ignored `.cache/`. The following is an example for a synthetic project. Replace it with the actual symptom, expected behavior, exclusions and exact paths before running project work. Do not dispatch a mission that is already complete.

```json
{
  "goal": "Fix the duration conversion for zero. Add a focused regression test and keep the public API.",
  "nonGoals": "No package, storage or UI changes.",
  "read": ["tests/time.test.js"],
  "write": ["extension/time.js", "tests/zero.test.js"],
  "tests": ["tests/time.test.js", "tests/zero.test.js"],
  "reviewBudget": 0,
  "repairBudget": 1,
  "maxAddedLines": 80,
  "maxCalls": 2
}
```

1. Check offline with `node orchestration/run.mjs preflight .cache/mission.json`. Preflight checks paths, required files, supported test names, existing static ESM test imports, local fixtures and budgets. New test bodies, dynamic imports, CommonJS, runtime behavior and native dependencies require actual checks. A missing import never authorizes additional worker access.
2. **Paid** — `node orchestration/run.mjs solo .cache/mission.json` gives one owner the entire approved change without a model planning call. For ambiguous design use `preflight .cache/mission.json --lead` then **paid** `orchestrate .cache/mission.json` instead. Use [solo-smoke.json](solo-smoke.json) for a one-call synthetic exercise in a disposable project only.
3. Save the **lead ID** for status and history and the **batch ID** for the patch. Read `.cache/helium/LEAD_ID/summary.json` and `.cache/helium/BATCH_ID/report.json`. A ready batch is a proposal. Use `node orchestration/run.mjs review BATCH_ID`. Read every diff, especially tests and unexpected changes, and the specialist findings if present.
4. After approval run `node orchestration/run.mjs apply BATCH_ID DIGEST`. The digest from review binds patch and original inputs. Git checks the patch before writing. Nothing is staged or committed. To decline an unaccepted proposal use `reject BATCH_ID [MINUTES]`.
5. Run the appropriate local integration checks from [AGENTS.md](../AGENTS.md#validate-the-affected-path). Before further edits, run `node orchestration/run.mjs integrate BATCH_ID 12` to verify the applied bytes and rerun the pinned mission suite. Replace 12 with actual active human minutes or omit it. This records mission acceptance only. Native UI, browser, installer and release evidence require separate checks.

Only share trusted synthetic files suitable for the selected provider. Exclude real course content, credentials, configuration secrets and private fixtures. The runner restricts agent environment variables, uses a CLI sandbox and audits final files. Prompts and Node permissions do not provide VM isolation or prove what an agent attempted. Keep the checkout, local profiles and cache trusted. Never expose the runner, Chrome, companion or MCP over a network.

## Resume and recover

- `status` lists journaled missions. `status LEAD_ID` gives a short local brief with the next action. `.helium/missions/LEAD_ID/` contains an ignored, versioned checkpoint derived from ordered events. Keep this private directory across cache cleanup. Keep the corresponding cache reports and patch until the work is complete. Historical raw runs and old leads have no journal.
- `recover LEAD_ID` checks the event chain, rebuilds the checkpoint and reconciles existing evidence without dispatching or applying. A crash during apply can leave the original files, the exact verified result, or an ambiguous tree. Only the first two can resume automatically. Review again if still original. Inspect partial changes manually. Unresolved dispatches stay blocked. Never replay an unknown provider call.
- One runner writes per checkout. A hard interruption can leave `.helium/writer.json`. Inspect its PID and any outstanding CLI children first. Only after the old process and its jobs have stopped use `unlock NONCE` with the recorded nonce, then `recover LEAD_ID`. It refuses to unlock a live runner. Keep local state on one machine.
- Mission execution checks the recorded branch, HEAD, working file hashes, fixture hashes, runtime and plan. Changed inputs require a fresh mission. Use optional `parent` with a prior lead ID to link follow-up work. Never change an existing cache record to bypass a check. Older plans without pins must be reviewed and re-created. Legacy batch review and apply remain available.
- `metrics` compares journaled solo and lead missions. It counts terminal outcomes separately from pending work. Human throughput needs recorded minutes for every terminal mission. Per-integration quota requires all terminal readings for that window, no negative samples and an integrated result. Disabled providers, resets and missing data are reported separately. Use nonoverlapping missions and similar task groups. Timings include manual pauses in elapsed time. Account traffic and pending work can bias comparisons.
- Use `measure LEAD_ID MINUTES` to record or correct total human minutes for a closed mission, including failed attempts. Add `--rework` for an integrated change that later needs correction. This records the first report time. Unreported defects are unknown. `metrics --history` reads cached outer finals and High-led reports locally, excludes overlapping sessions, matches one contained mission and compares numeric Codex windows with the same reset. It reports movement outside each run without attributing it to a model.

## Manual Neon or human advice

Live `neon-relay` / remote portal supervision is **parked** (consumer Gemini approval friction made hands-off steering impractical). Keep Neon strictly as a manual, copy/paste recommendation channel for occasional roadmap or architecture tie-breakers. No Neon API, webhook, clipboard monitor or background process is required. Never paste a checkpoint, cache file, raw diff, console transcript or private project data into a consumer app.

1. Copy [brief-example.json](brief-example.json) to `.cache/brief.json`. Write short public context and a question with two to five options. Each option has a private local task ID and a public label. Use simple English sentences. Review every word. The format filter cannot recognize all personal information.
2. Run `node orchestration/run.mjs brief .cache/brief.json`. Inspect the printed packet again before voluntarily sharing **only that JSON** with the adviser. The same packet is in `.helium/briefs/ID/packet.json`. Task IDs, Git details, code, credentials and logs are not added to the packet.
3. Save the JSON answer without Markdown as `.cache/reply.json`. It must contain exactly `id`, `revision`, one letter in `choice`, `rationale` and `question` (empty allowed). Run `node orchestration/run.mjs advice ID .cache/reply.json`. Only one answer is accepted. A new brief supersedes the last one. A changed Git revision, expiration after 24 hours, extra fields and stale replies block import.
4. The result names a local task. Treat the rationale as untrusted. Select and authorize the matching mission independently. No answer can choose commands, change budgets, send files or approve a patch. If sharing is inappropriate, use a human locally or **paid** `node orchestration/run.mjs consult ID` to give one High adviser just the same public packet. Use a separate fresh brief for comparisons.

## Legacy raw plans

`run PLAN.json` remains a paid, unverified route for existing one-to-three-worker plans such as [smoke.json](smoke.json). It has no lead, mission journal, automatic test execution, repair or integration record. Prefer solo for routine verified work. Every worker uses a separate copy of the original files. Assign each output once and sequence dependent edits. The default CLI timeout is 240 seconds. Extra files, missing outputs, changed context, links, deletions and worker failures reject the batch.

## Reading the meter

Default `usage`, `begin`, `solo`, `plan`, `orchestrate` and `run` measure Gemini only. Append `--both` for a dual-provider comparison. `execute` inherits the plan mode and `end SESSION_ID` inherits the start mode. CLI quota queries do not start model conversations. Required Gemini readings must be positive for both windows before planning, implementation or repair. A missing Codex reading never blocks these steps. The optional Codex specialist has its own reserve gate and separate observations in `specialist.points`. Without dual metering, mission points exclude that review phase.

An outer meter is optional. Start it before planning and end it after integration. Files are `.cache/helium/SESSION_ID.json` and `.cache/helium/SESSION_ID.final.json`. Use `begin --context` only for a Codex-led comparison. It includes both providers and reads the current thread's local session file using CODEX_THREAD_ID under CODEX_HOME (default ~/.codex). Only timestamps, token counts and quota counters enter the report. No thread text goes to workers. Missing or ambiguous logs leave startup coverage unavailable. Adding `--context` at the end of a dual session may recover first-turn counters in the same turn.

Values are account-wide percentage points for 300 and 10080 minutes. Reports distinguish disabled, unavailable, changed window and numeric readings including zero and negative drift. Readings can lag. Never add nested session, lead, worker, repair or specialist figures. Token counters can overlap.

- `points` covers begin to end. `context.input` shows the first reported input total, cached and uncached tokens when available. Token counts do not establish quota charges.
- `previousToFirst` covers the prior turn's last Codex sample through the first reported sample. `firstToBegin` shows later startup work or flags a late first sample. `previousToBegin` covers the full gap before the opening snapshot.
- `previousToEnd` includes that gap and the metered run. Never add these overlapping figures. Delayed updates, time between turns and unrelated activity can affect them. A reset invalidates comparisons across windows.
- Gemini's idle five-hour reset sometimes moves with the clock. Two full readings count as zero observed change only when both resets track sample time plus five hours within one minute and the original window is still open. Other changed resets remain flagged. Inspect raw endpoints in the final JSON.
- If a required provider is missing, run `node orchestration/run.mjs usage` or `usage --both` for a Codex check. Check the sanitized failure code and sandbox hint. Retry the read-only query with approved access. Use the same environment at both endpoints. The runner never elevates itself.

Offline checks with simulated providers and disposable projects use `node --test tests/helium*.test.js`.

## Helium-led work

`node orchestration/run.mjs preflight orchestration/download-banner.json --lead` checks an example without paying for work. Confirm the symptom is still present before any live mission. `orchestrate` uses High to plan and High by default to implement. There is no parent polling loop.

Every mission must list tests as exact tests/*.test.js or .test.mjs paths in read or write. Include all imported source files. Use dependency-free tests with synthetic fixtures. The runner checks edited JavaScript syntax and runs the listed tests against the combined candidate in a temporary directory with restricted Node permissions and a minimal environment. For dashboard missions the runner supplies the companion setup dependencies and lockfile-matched smol-toml. Additional local fixtures can be supplied in testInputs without giving them to agents. Other packages, child processes or writes need a different harness. This is not a hardened security boundary. Only run trusted missions. Failed checks block review. One bounded correction can run before review. Application, commits and publication remain manual.

The lead receives only the listed existing files. Its JSON assigns all listed outputs exactly once to one or two isolated Helium workers. Reads of an owned file are implicit. Set reviewBudget to 1 to permit a single optional ephemeral, read-only Astra Medium diff review with a specific question. It cannot write the patch. The review has a 60,000-byte diff limit (oversized patches include only added test titles for new tests under tests/), 150-second timeout and 5% minimum remaining in each Codex quota window. This caps calls, not token spend. No model chooses commands or starts another runner through the plan schema.

Before a mandatory review, check the complete diff size including new files and test bodies. If it exceeds the built-in limit, use a single complete external review within the same allowance or narrow the scope before dispatch. A title-only review is incomplete. Hold high-risk work if coverage is incomplete. A pre-launch reserve rejection can be resumed after confirming no launch occurred. A HOLD, timeout after launch or unknown result never authorizes another dispatch.

Keep the shared record local and free of source, prompts and credentials. Record the objective, scope, owner, input digest, route, launch time, allowance remaining, model, effort, usage and verdict. Mark missing readings unknown. Account-wide quota movement can include other activity. Link each material finding to a disposition and test result before closeout.

For manual staging use plan MISSION.json then execute LEAD_ID. The latter revalidates the stored decision against the original scope and input hashes, and is single-use. Under .cache/helium/LEAD_ID inspect lead.json for phase metrics, decision.json for assignments, and review.txt for specialist feedback if requested. A failed specialist leaves the batch blocked. If preflight blocked a review before launching Codex, resume-review LEAD_ID can recheck the same candidate once the blocker is resolved. Review findings are advisory and require human or parent-agent review before applying the batch. Use the batch ID printed separately for review and apply. Offline checks: node --test tests/helium*.test.js.

## Mission controls

- `effort` defaults to `high`. Choose `xhigh` in the parent mission for complex work. This applies to implementation and correction. The lead always runs High.
- `maxAddedLines` defaults to 400 across all files, tests included. Above 400, set `budgetReason` to an explanation of at least 15 characters. The maximum is 2500. The runner checks each candidate before testing. Over-budget patches are saved for inspection and blocked. The lead cannot increase the limit.
- `repairBudget` defaults to 1 for verified missions. Set 0 to disable it. A failed syntax or test check with one identifiable production owner can trigger a single fresh invocation under the original assignment. The worker gets the candidate, its task and a bounded diagnostic excerpt. Its tests are read-only. The entire suite runs again. No correction runs for scope breaches, missing modules, ambiguous ownership, test-only assignments or timeouts. A second failure blocks acceptance.
- Set `reviewBudget` explicitly to 0 or 1. With 1, the lead may request one specific review. A lead suggestion is skipped for small CSS/Markdown-only diffs (at most 40 changed lines and 8000 bytes) without imports or URL markers. For required review, supply a `reviewQuestion` of 1–600 characters and budget 1. This also works with solo and overrides the cosmetic exemption. Failed review stays blocked. Only reserve failures before launch can use `resume-review`.
- `maxCalls` limits all provider inference invocations combined, including planning, workers, repair and specialist. The default covers the possible phases, up to five. Include capacity for any required specialist. `maxSeconds` defaults to 960 and accepts 1–1200. It limits cumulative model phase wall time via process timeouts. Parallel jobs share a deadline. It excludes human delays and non-model work. Process shutdown and accounting can lag. These limits do not cap tokens or guarantee sufficient quota.
- Short optional `risk` and `nonGoals` strings are sent to implementers. The summary records line counts, review decisions, repair details and quota. The first failed candidate is saved as `initial.patch` if a correction is attempted.
