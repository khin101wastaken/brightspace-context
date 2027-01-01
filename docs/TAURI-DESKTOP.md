# Tauri 2 desktop · B2 design baseline

Approved December 28, 2026. The five images below are the visual reference for the first implementation. They use fictional data. Layout, hierarchy and interaction direction are settled. Sample values, icons, copy, timings and proposed capabilities still need validation against the actual services.

## Screen references

| Screen | What belongs here |
|---|---|
| [01 Home](design/b2/01-Home.png) | Semester, course count, last sync, Sync now and recent activity. Selecting a file opens Details and a compact action bar. |
| [02 Library](design/b2/02-Library.png) | Search cached files, filter, expand course folders and inspect a file. Preview supported pages and slides on demand. Show metadata when a preview is unavailable. |
| [03 Activity](design/b2/03-Activity.png) | Group requests by day, filter by state, pause retrieval and inspect progress or failures. Show in Library selects the corresponding cached file. |
| [04 Integrations](design/b2/04-Integrations.png) | Browser pairing and session recovery, Codex registration, manual MCP setup and connection checks. Expand rows inline. |
| [05 Settings](design/b2/05-Settings.png) | General covers startup, appearance and updates. Sync & retrieval, Privacy and Advanced are additional tabs. Only General is mocked. |

## Visual and interaction rules

- Match Home first. Keep the slim native title bar, labeled sidebar, command search, persistent Chrome and Codex status, Settings and Help in place across screens. Use a roughly 20% sidebar and 28% inspector at the reference width. Integrations and Settings use the full remaining pane.
- Use matte graphite, clear type, subtle separators and restrained violet selections. Keep the colored file outlines for PDFs, notebooks, slides, documents and spreadsheets. Avoid oversized status banners, decorative gradients, glows and grids of cards.
- Reserve smoked glass for contextual controls. Show the floating action bar only with a relevant selection. Use short, responsive transitions for selection, inspector and toolbar changes. Respect reduced motion, reduced transparency, keyboard focus and contrast. Dark is the reference. Light and system themes need visual checks.
- Support Ctrl/Cmd+K, arrow navigation and Escape to dismiss and return focus. Make actions available by pointer and keyboard. At narrow widths, let the inspector overlay the list and collapse navigation before clipping content. Keep the selected item visible above the toolbar.
- Model offline, unpaired, paused, sign-in required, empty, loading and failed states separately. Preserve useful cached content. A configured client may still need a restart. A connected browser can have an expired session. Show only verified progress, delivery and identity information. Never infer that Codex read a file from a cache hit.

## Ownership and migration

| Owner | Responsibility |
|---|---|
| Chrome | NYU authentication, course browsing and search, browsing semester, manual sync, direct downloads, pairing and execution of browser-only requests. Keep a shortcut to desktop settings. |
| Tauri 2 and Rust | Window, tray or menu bar, single instance, startup, notifications, background service lifecycle and a narrow management interface. Keep credentials outside frontend state. |
| Desktop UI | Setup, durable preferences, auto-sync scheduling controls, retrieval, cache and queue management, export consent, analytics, updates, integrations and diagnostics. |
| Existing Node.js companion | Authoritative shared configuration, scheduling, catalog, encrypted vault, jobs and document workers. Retain the paired loopback protocol and existing limits. |
| MCP | Preserve the existing stdio entry point, client registrations, read limits and recovery diagnostics. |

Keep the browsing semester independent of the automatic sync target. Import existing preferences once with explicit versioning. Hand scheduling over only when both components support it, so two schedulers never run for one profile. Queue eligible work while Chrome is unavailable. Preserve consent, pairing, encryption keys, cached files, pending jobs and custom MCP entries. Keep analytics and plaintext exports off by default. Never migrate by resetting a vault.

## Implementation order

1. **Build the Home prototype.** Start from the local branch containing this document. Check the Windows toolchain and existing build boundaries. Proposed frontend defaults are React, TypeScript and Vite in an isolated desktop project. Keep tooling separate from the Node production payload. Use synthetic fixtures, shared visual tokens and reusable shell, rows, inspector and toolbar components. Demonstrate selection, keyboard dismissal, narrow windows and disconnected recovery without accessing live data.
2. **Complete the five-screen prototype.** Wire navigation and shared state. Follow one file from Activity to Library to its source. Compare screenshots with B2 at normal and scaled DPI. Review keyboard operation, empty and failure states, and the unmocked settings tabs.
3. **Connect one Windows workflow.** Manage the existing Node process, detect an already running companion and avoid duplicate port or vault ownership. Start with read-only status. Then exercise pairing, semester sync, Codex setup, restart and one document retrieval in an isolated profile. Closing the window should honor the background preference. Quit should stop only owned processes.
4. **Migrate controls incrementally.** Add authenticated management operations, native startup, tray controls and configuration migration. Keep existing Chrome controls usable with older companions until handover is verified. Confirm opt-out, export expiry and recovery during outages.
5. **Validate upgrades and rollback.** Test clean install, upgrade from 0.10.1.8 with active tray and MCP, restart after reboot, preserved data and rollback. Run the [release checklist](RELEASE-CHECKLIST.md) and project checks. Follow with signed-in Apple silicon acceptance after the redesign. Leave releases, demos and pilot recruitment for separate authorization.

Use the [development and orchestration workflow](../AGENTS.md#development-and-orchestration-workflow) for substantial implementation and independent synthetic testing. Keep coupled code and tests with one owner, review candidate diffs (with one cold Codex pass on high-risk changes), and keep course data, session logs and credentials local. Open only the screen references needed for the task.
