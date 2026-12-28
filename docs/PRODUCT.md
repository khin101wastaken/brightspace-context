# Brightspace Context · Product direction

## The problem worth solving

A student remembers a diagram from lecture but cannot remember which week, module or slide contained it. Another knows a homework deadline is coming up but needs the instructions and starter notebook together. Finding and uploading the material can take longer than asking the question.

**The goal is to make authorized course material easy to find, inspect and cite from the tools students already use.** A student should be able to check the original, understand what was retrieved and recover when access fails.

The first audience is NYU students using Chrome and a compatible desktop MCP client, initially Codex. The project is free, open source and independent of NYU and D2L. The small Windows pilot provides evidence of repeat use. It does not establish campus-wide reliability, demand or market share.

## Experiences to protect

| Student asks | A good result | Failure to avoid |
|---|---|---|
| “Where were those networking slides?” | Search across the selected catalog, identify the course and module, and link to the source. | Implying that title search scanned every slide. |
| “Explain the diagram on slide 5.” | Read relevant text and the actual image, cite slide 5 and flag unreadable elements. | Confidently reconstructing a missing visual from nearby text. |
| “What’s due this week?” | Check live assignments, state the date range and time zone, report coverage and link instructions. | Calling an inaccessible course empty or treating stale results as current. |
| “Can you inspect the starter notebook?” | Fetch the selected attachment and inspect it as data with a compatible reader. | Executing code, bulk-downloading unrelated files or promising universal parsing. |
| “Why did retrieval stop?” | Give one accurate next action, retain useful saved results and let the student retry. | Burning tool calls while sign-in or pairing is required. |

## Where the controls belong

**Chrome** owns the signed-in session, browsing, search, semester selection and source downloads. Keep the popup quick to scan. Advanced demo and testing options belong out of the primary path. The browser must explain any action only it can perform, such as signing back in.

**Desktop** is the preferred home for durable settings, guided setup, client registration, startup, connection health, privacy, cache and queue controls, and updates. Some controls still live in Chrome. Move them only after there is a single source of truth, a migration path and a clear disconnected state. Keep browser-specific execution in Chrome even if desktop initiates it.

**Tray or menu bar** offers quick access without a terminal. Provide the dashboard, pairing on demand, setup guide, version and quiet update status. Respect existing pairings. A transient offline browser should not force a new pairing. Reserve disruptive alerts for actions the user genuinely needs to take.

**MCP client** handles natural-language requests, selects relevant tools and explains the result. Make errors actionable by machines and people. The user should not have to know transport details, internal identifiers or cache paths.

## Design principles for the next UI pass

Use the existing extension as the visual reference. Favor readable hierarchy, restrained purple accents, consistent spacing, familiar native controls, light and dark themes, and a clear primary action. Avoid oversized decorative panels, redundant status cards and technical language in the main path. Test keyboard access, focus, contrast, scaling and reduced motion.

- First run should make install → pair → sync one semester → connect Codex → restart Codex → retrieve a real document easy to follow. Keep the hosted setup guide reachable later.
- Routine success should be quiet. Let a download confirmation disappear without clearing a later error. Keep recovery instructions visible until the state changes.
- Keep the pairing popup crisp at scaled DPI, anchored to the taskbar and dismissible. Preserve the brief initial hold, gradual fade and hover reset. Make the code available again from the tray.
- Default analytics to off. Offer a clear, easy-to-decline choice with an explanation and a reversible setting. Avoid repeated prompts and incentives tied to consent.
- The [approved B2 desktop design](TAURI-DESKTOP.md) sets the direction for Tauri 2. Use the existing core. Validate setup and recovery before replacing the current shell.

## How we should position it

Lead with a real student question and show the original material behind the answer. The strongest demonstration is a course search followed by a specific slide or assignment attachment, then a link back to Brightspace. Explain local caching, optional reporting and what the chosen client receives. Avoid claims of being the only solution, official university support, zero network usage or compatibility with every AI chat.

A local companion trades some setup friction for reuse of the browser session and avoids operating a hosted course-data relay. For students who value zero setup or phone-only access, that tradeoff may be less appealing. Make prerequisites visible before download. Keep the fictional hosted demo separate from claims about the real paired workflow.

## Beta priorities and evidence

1. **Package what works.** Test the actual installer and unpacked extension together. Compare with the published extension and document feature differences. Verify an upgrade preserves pairing and cached data.
2. **Validate Apple silicon after the redesign.** Use an interactive Mac with a real authorized session. Exercise install, pairing, menu controls, startup, Keychain, MCP setup, retrieval, session expiry and relaunch. Record hardware, OS, build and unresolved prompts.
3. **Second pilot paused.** When resumed, watch a new student install without coaching. Note the first confusing step, time to first useful answer, failures after a browser restart and whether they return voluntarily. Ask what they tried to retrieve but could not.
4. **Align public surfaces.** Match installers, store listing, setup guide, privacy policy and support instructions to the versions actually available. Prepare a short demo with fictional or explicitly authorized content before wider outreach.

Measure active opted-in installations separately from store installs, downloads and self-reported pilot users. Label time windows and denominators. A student using multiple machines can appear more than once. Gather qualitative feedback before interpreting small samples. These are evaluation goals, not a request to add tracking.

## Later, if evidence warrants it

- Additional desktop clients need transport, tool discovery, images, resource handling and recovery tests before one-click setup can be advertised.
- Other D2L schools need a willing tester, institution-specific access and permissions review, provider isolation and a real end-to-end trial. Avoid blanket host access.
- Linux, calendar integrations, remote hosting, automatic installation and account switching remain separate decisions. Keep the single-account limitation visible. Grades are outside current scope.

Use [engineering decisions](DECISIONS.md) for technical constraints, [handoff](HANDOFF.md) for the last verified state and [roadmap source](roadmap.json) for chart updates. When priorities conflict, favor a reliable first retrieval and honest recovery over another feature.
