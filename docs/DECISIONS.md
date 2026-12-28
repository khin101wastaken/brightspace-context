# Engineering decisions

This record explains the current design and the conditions that would justify changing it. Details describe the development branch. Check [release state](HANDOFF.md) before promising a capability to users.

## 1. Let Chrome own Brightspace access

The extension uses the student's existing signed-in session. The companion and MCP client do not need NYU passwords or a second sign-in system. The paired extension exchanges catalog data and retrieval jobs with a local HTTP service on 127.0.0.1 port 47653. The MCP client launches the server over stdio. Keep pairing-token checks and origin validation even on loopback.

**Tradeoff.** Live work depends on Chrome, a compatible extension and a valid session. A remote MCP endpoint would introduce authentication, hosting costs, data handling and availability obligations. Revisit only with a concrete use case that warrants those costs. A common MCP protocol also does not guarantee every chat surface loads local servers or supports binary resources.

**Test boundary.** Distinguish unpaired, disconnected, paused, expired sign-in, restricted access and missing capabilities. Honor diagnostic.stopPolling and surface the requested recovery. An access denial alone cannot establish that a session expired. Avoid repeated tool calls while the user must act.

See [MCP server](../mcp/server.js), [library](../mcp/library.js) and [browser client](../extension/companion-client.js).

## 2. Index metadata first and retrieve content on demand

Recursive scanning makes course structure, titles and module notes searchable without downloading entire semesters. Search results identify likely sources. A match does not imply the document body has been indexed. Automatic catalog sync targets the selected NYU semester. The six-hour interval is an eligibility threshold subject to pairing, browser scheduling, previous attempts and busy state. Avoid background scans of every semester.

Announcements and assignment details are live queries. Instructor attachments enter the same saved retrieval queue as course resources. Keeping live metadata separate from file transfer allows other activity lookups during downloads. A pending job is not an empty result. Preserve pause, resume, cancellation and access rechecks.

**Tradeoff.** Saved outlines can outlive sign-in. Show the last known state without representing it as fresh. A checksum establishes byte identity across reads, not whether the instructor has uploaded a newer version. Verify source-specific freshness behavior before claiming automatic refresh. Reconsider bulk indexing only with measured demand and a resource budget.

See [sync contract](MCP-CATALOG-SYNC.md), [scheduler](../extension/auto-sync.js) and [queue](../companion/requests.js).

## 3. Separate file acceptance from interpretation

An assignment can ship as a notebook, archive or source file. Restricting downloads to formats with native parsers hid legitimate coursework. Development builds accept accessible Brightspace-hosted files within the 50 MiB limit. Format-specific support governs what the client can read directly.

| User need | Preferred path | Important limit |
|---|---|---|
| Find an explanation or quote | read_document_text with pagination and a consistent SHA-256 | PDF text layers can omit scans. Plain UTF-8 reading has its own size cap. |
| Understand a diagram | read_document_image for the relevant PDF page or PPTX slide | Rendering is approximate. Inspect the PNG and disclose missing material. |
| Inspect another format | Original MCP resource and a capable client-side reader | Verify decoded length and hash. Avoid printing base64 or executing attachments. |
| Open the source | Brightspace link or a supported short-lived download link | An internal resource URI is not a clickable browser URL. |
| Use a tool requiring a path | Explicitly authorized temporary export | Plaintext exists on disk. Cleanup cannot revoke copies made elsewhere. |

A past DOCX incident showed that an intact cache can still produce an unusable client response. First compare the original length and hash, then isolate transfer, parsing and presentation. Add a dedicated parser when recurring use justifies predictable, bounded output. See [document handoff](DOCUMENT-HANDOFF.md).

## 4. Keep expensive rendering bounded

Document workers isolate CPU-heavy parsing from MCP's event loop. The shared concurrency cap is two. PPTX image workers use a 384 MiB old-generation heap limit. Other readers retain 192 MiB. These are JavaScript heap limits, not total process memory caps. Keep deadlines, cancellation, input limits and cleanup tests.

A networking slide exposed two independent faults. The worker exhausted its heap. After that was fixed, nested SVG group scaling turned ordinary strokes into large black bands. [Stroke normalization](../companion/slide-strokes.js) is a targeted heuristic. Validate nested transforms, unscaled siblings and intentional heavy lines. A successful conversion with incomplete=false still needs visual inspection. Do not increase all reader limits to work around one pathological file.

## 5. Protect persistent data and preserve user control

Persistent companion data uses authenticated AES-256-GCM encryption with a random key protected by Windows DPAPI CurrentUser or macOS login Keychain. Browser credentials and saved catalogs use separate origin-bound protection. Keep unsupported platforms and key failures fail-closed. Never silently reset a damaged vault or replace a missing key.

Caching and exporting serve different purposes. The encrypted original can remain cached after a temporary plaintext export expires. Users can inspect and remove cached documents and cancel queued requests. Disconnecting Chrome does not erase existing data. Demo and NYU state remain separate. The beta assumes one NYU account. Provider separation does not solve switching between real accounts.

**Boundary.** Local storage protection does not prevent a user-selected AI client from processing the content it receives. Avoid absolute claims about data never leaving the computer. See [storage and migration](ENCRYPTED-STORAGE.md).

## 6. Share the core and isolate OS integration

Windows and Apple silicon use the same Node.js retrieval, cache, MCP and dashboard code. Native wrappers handle tray or menu bar behavior, startup, key access and packaging. Build both targets from an identified source revision. A Windows success covers shared behavior only to the extent tested. A macOS CI build cannot prove a real login, Keychain prompt or menu interaction works.

The [B2 design and Tauri 2 plan](TAURI-DESKTOP.md) were approved for desktop exploration on December 28. Keep the Node.js core and retrieval protocol. Tauri will own native lifecycle and desktop presentation. Prove pairing, startup, MCP registration, accessibility and upgrade continuity before retiring either existing wrapper. See [Windows](WINDOWS-INSTALLER.md) and [macOS](MACOS-INSTALLER.md).

## 7. Keep optional network features distinct

Usage reporting defaults off. A consenting installation sends limited daily counts. Deployment instructions and the exact data contract belong in [analytics](../analytics/README.md). Keep course contents, names, filenames and credentials out of reports. Check the privacy disclosure whenever the payload, identifier, retention or endpoint changes.

Update checks have a separate purpose. The development background checker uses a daily interval. Keep notices quiet and user-initiated downloads understandable. Do not treat a version comparison or a local checksum as publisher authentication. Evaluate signing, verification, rollback and explicit consent before introducing automatic installation.

## Revisiting a decision

Record the user problem, alternatives, evidence, compatibility impact and a rollback path. Update the relevant contract and regression test alongside the change. Keep tentative priorities in [product direction](PRODUCT.md) and current build results in the handoff.
