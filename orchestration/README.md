# Helium worker runs

From the project root, use Node 22+, Git, signed-in Codex and agy CLIs.
Run `node orchestration/run.mjs begin --context` before planning to include local Codex startup measurements. Save the session ID.
Use `node orchestration/run.mjs usage` for a spot check.

Write a local plan under .cache/ (see smoke.json for a paid synthetic example).

```json
{"agents":[{"name":"tests","task":"Add a regression test for the specified behavior. Leave implementation fixes to the owner.","read":["companion/example.js"],"write":["tests/example.test.js"]}]}
```

Replace the example paths and specify success criteria. Keep tasks small. Include only trusted, non-sensitive source files suitable for sending to Gemini. No user data, configs with secrets, or private fixtures. Up to three workers run concurrently with separate copies of the current working files. Shared inputs see the original version. Use sequential runs for dependencies.

1. Run `node orchestration/run.mjs run .cache/plan.json`. Both providers must have readable, positive quotas. Each worker gets a fresh temporary directory and a 240s CLI timeout. Even a tiny live test can cost a percentage point. No automatic retries.
2. Inspect .cache/helium/RUN_ID/report.json and run `node orchestration/run.mjs review RUN_ID`. Check the complete diff against the task. Reject unrelated changes even inside owned files.
3. Only after approval run `node orchestration/run.mjs apply RUN_ID DIGEST` with the printed digest. This checks original inputs and applies to the working tree without staging. Run relevant tests and inspect git diff and untracked files before committing.
4. Run `node orchestration/run.mjs end SESSION_ID` after review and testing. See .cache/helium/SESSION_ID.final.json for full session costs. The session includes any overlapping activity, including worker costs. Do not add the two totals.

Reports show account-wide percentage points consumed for 300 and 10080 minutes. Readings can lag or round to zero. Window changes and missing readings are marked. Worker token counters are agy-reported and may overlap. Codex quota is not a per-task token counter. Interrupted runs may lack final readings. Local ignored reports and patches persist until removed.

The integration gate checks final files, not every attempted operation. Extra files, changed context, missing outputs, deletions, links, and failures reject the batch. The CLI sandbox and prompt are not a hardened VM. Use a trusted checkout and local cache. No automatic test execution of worker code.

## Reading the meter

Plain `begin` measures CLI snapshots only. With `begin --context`, the meter also reads the current Codex thread's local session file using CODEX_THREAD_ID under CODEX_HOME (default ~/.codex). Only timestamps, token counts and account quota counters enter the ignored session report. The meter sends no session content to workers. Missing or ambiguous logs leave startup coverage unavailable. Use plain `begin` when local session access is inappropriate.

Run `node orchestration/run.mjs end SESSION_ID` in the same turn. It checks again for delayed events. Adding `--context` after the ID can recover counters for a plain start in the same turn. A different turn cannot supply the original first sample.

- `points` covers begin to end. `context.input` shows the first reported input total, cached and uncached tokens when available. Token counts do not establish quota charges.
- `previousToFirst` covers the prior turn's last Codex sample through the first reported sample. `firstToBegin` shows later startup work or flags a late first sample. `previousToBegin` covers the full gap before the opening snapshot.
- `previousToEnd` includes that gap and the metered run. Never add these overlapping figures. Delayed updates, time between turns and unrelated activity can affect them. A reset invalidates comparisons across windows.
- Gemini's idle five-hour reset sometimes moves with the clock. Two full readings count as zero observed change only when both resets track sample time plus five hours within one minute and the original window is still open. Other changed resets remain flagged. Inspect raw endpoints in the final JSON.
- If a provider is missing, run `node orchestration/run.mjs usage`. Look for sanitized failure codes and a sandbox hint. Check CLI installation, account access or approved network permissions as indicated. Retry the read-only query in an approved environment before starting a new meter. The runner never elevates itself. Missing quota still blocks worker dispatch.

Offline checks: `node --test tests/helium*.test.js`.

## Helium-led work

Run the prepared download banner mission from the project root with Node 24.

```
node orchestration/run.mjs orchestrate orchestration/download-banner.json
```

This is a live, quota-consuming command. Helium High handles planning and implementation by default. No parent polling or manual handoff is needed. Read .cache/helium/LEAD_ID/summary.json for the outcome, worker tokens, verification log, optional specialist findings and combined account quota changes. Separate begin/end readings are only needed to measure additional work around the command.

Every mission must list tests as exact tests/*.test.js or .test.mjs paths in read or write. Include all imported source files. Use dependency-free tests with synthetic fixtures. The runner checks edited JavaScript syntax and runs the listed tests against the combined candidate in a temporary directory with restricted Node permissions and a minimal environment. For dashboard missions the runner supplies the companion setup dependencies and lockfile-matched smol-toml. Additional local fixtures can be supplied in testInputs without giving them to agents. Other packages, child processes or writes need a different harness. This is not a hardened security boundary. Only run trusted missions. Failed checks block review. One bounded correction can run before review. Application, commits and publication remain manual.

The lead receives only the listed existing files. Its JSON assigns all listed outputs exactly once to one or two isolated Helium workers. Reads of an owned file are implicit. Set reviewBudget to 1 to permit a single optional ephemeral, read-only Astra Medium diff review with a specific question. It cannot write the patch. The review has a 60,000-byte diff limit (oversized patches include only added test titles for new tests under tests/), 150-second timeout and 5% minimum remaining in each Codex quota window. This caps calls, not token spend. No model chooses commands or starts another runner through the plan schema.

For manual staging use plan MISSION.json then execute LEAD_ID. The latter revalidates the stored decision against the original scope and input hashes, and is single-use. Under .cache/helium/LEAD_ID inspect lead.json for phase metrics, decision.json for assignments, and review.txt for specialist feedback if requested. A failed specialist leaves the batch blocked. If preflight blocked a review before launching Codex, resume-review LEAD_ID can recheck the same candidate once the blocker is resolved. Review findings are advisory and require human or parent-agent review before applying the batch. Use the batch ID printed separately for review and apply. Offline checks: node --test tests/helium*.test.js.

## Mission controls

- `effort` defaults to `high`. Choose `xhigh` in the parent mission for complex work. This applies to implementation and correction. The lead always runs High.
- `maxAddedLines` defaults to 400 across all files, tests included. Above 400, set `budgetReason` to an explanation of at least 15 characters. The maximum is 2500. The runner checks each candidate before testing. Over-budget patches are saved for inspection and blocked. The lead cannot increase the limit.
- `repairBudget` defaults to 1 in lead-driven missions. Set 0 to disable it. A failed syntax or test check with one identifiable production owner can trigger a single fresh invocation under the original assignment. It gets the candidate snapshot, its original task and a bounded diagnostic excerpt. Its tests are read-only. The entire suite runs again. No repair runs on scope breaches, missing modules, ambiguous ownership, test-only assignments or timeouts. A second failure requires manual review. Direct `run` plans have no verification or repair phase.
- `reviewBudget` remains 0 or 1. A specialist request is skipped for small CSS/Markdown-only diffs (at most 40 changed lines and 8000 bytes) without imports or URL markers. Other changes remain eligible when the lead requests review. All changes still require final approval.
- The summary records line counts, the review decision and the repair worker's first check, model, tokens, elapsed time and account quota deltas. The repair readings overlap the overall totals. Do not add them together. The first failed candidate is saved in the batch directory as initial.patch.
