# Brightspace Context desktop preview

This Tauri 2 project follows the [B2 plan](../../docs/TAURI-DESKTOP.md). It has its own app identifier and dependency locks. The default preview uses synthetic data. Settings, sync, recovery and connection changes reset on reload.

## Isolated Windows status

Install dependencies with `npm ci` in both the checkout root and this directory. Use Node 24.18.1, Rust, Windows C++ build tools and WebView2. From this directory run `npm run preview:isolated`. It builds a debug executable without an installer and opens Integrations. Running the executable directly opens the fixture preview.

To check ownership, run `npm run build:isolated` once, then run `node --no-use-env-proxy preview.mjs` in two terminals from this directory. The first window shows **Started by this preview**. The second shows **Using existing companion**. Close the second and refresh the first. A fresh profile should still show **Running** and **Unpaired**.

The Windows named pipe is scoped to the checkout and preview group. One process claims it before creating a vault. Other launches verify a signed status reply and keep the same public key for subsequent reads. Unknown listeners block startup. An existing window cannot stop the service through the discovery pipe. When the owning launcher exits, its companion exits. The other window reports unavailable on refresh until reopened. It never automatically takes over a replacement.

Run `npm run test:discovery` on Windows with PowerShell 7 to exercise the legacy tray collision guard. The fixture uses a unique local mutex and an independent companion with a disposable vault and OS-assigned port. The guard checks for a mutex or listener before and after signed discovery. A collision blocks launch without sending credentials or activating the tray. The test verifies the independent service still accepts its own credential, then releases both resources and checks signed ownership and borrower shutdown. Normal preview launches use only the signed pipe. Installed discovery still needs a trusted handoff from the tray.

In **Settings → General**, **Keep running when the window closes** defaults to off for a new preview group. With it off, Close exits the preview. With it on, Close hides the window and keeps the launcher and companion running. Use the isolated tray menu to open the preview again or quit. **Quit preview** in Settings exits with either preference. Only the owning launcher stops the companion.

The isolated launchers remember this switch under `.cache/desktop-preferences` in the checkout. Each group has a separate hashed directory. The Chrome demo uses its own group. Open windows keep their own setting and the last successful change applies at the next launch. Pass `--temporary` after the group name to `preview.mjs` for a disposable setting.

The only durable file is `background.json`. Version 1 stores `{"version":1,"background":true}` or the equivalent with false. The isolated importer converts a version 0 record with a boolean `keepRunning` once. Phase 3 had no saved switch. A damaged or unsupported record disables the switch and leaves the original bytes intact. The import covers this preview setting alone. Production startup, consent, encryption, registration and vault migration remain separate.

Each window has its own temporary WebView2 directory. The companion child owns one temporary vault and one OS-assigned loopback listener with analytics disabled. On normal shutdown these temporary files and the public key are removed from `.cache/desktop-status`. Discovery only covers this isolated launcher. The installed tray, port 47653 and existing Chrome profile are outside this workflow.

The child reads `/manage/api/status?library=nyu` using its own in-memory credential. The request timeout is 2.5 seconds and the body limit is 256 KiB. The WebView receives version, browser connection state, ownership and a session label, or a fixed error category. A browser connection alone cannot verify Brightspace sign-in or Codex registration.

Settings → Sync & retrieval and Activity let the owner pause or resume with paired Chrome. The launcher uses private child IPC. Chrome verifies the saved choice and stops or reconnects its workers before confirming. The control socket stays available during pause. The owner reads the preference on focus and every two seconds while visible. A missing or expired report shows **Retrieval unknown**. The standard isolated profile starts unpaired. Borrowers show unknown because signed discovery carries only health. The Chrome demo uses its own two-way controls. The remaining activity rows and sync settings use samples.

Run `./test-status.ps1` in PowerShell after the isolated build for the two-window smoke test. It uses a unique group and closes both test windows. Run `npm test` for ownership, race, identity and cleanup tests and `cargo test` in `src-tauri` for the Rust parser.

Run `npm run test:lifecycle` after `npm run build:isolated` on Windows. The lifecycle and tray tests use built-in Windows PowerShell when available, with PowerShell 7 as a fallback. The eight cases combine native Close and Settings Quit with both background settings and both ownership states. Each uses a fresh group. The test checks the original window handle, signed service identity, independent owner survival and cleanup. For hidden-window cleanup it restores the verified test window via Win32 and invokes Settings Quit.

Run `npm run test:tray:manual` in Command Prompt or an interactive PowerShell terminal after the isolated build. The test starts an independent owner, enables background mode for a disposable borrower and closes its window. When prompted, right-click **Brightspace Context · Isolated preview** in the notification area or hidden icons and select **Open preview**. Press Enter in the terminal. Repeat with **Quit preview** and press Enter again. The harness checks the original window handle and signed owner, then cleans up. Type `q` at either prompt to cancel and clean up.

The automated `npm run test:tray` sends a right-click notification to the preview's tray callback, checks the native menu labels and clicks the two items. It briefly moves the pointer and restores its position. Both tests report the Windows shell icon bounds lookup separately. An unavailable result leaves icon placement unverified. The automated test stops if the popup is obscured.

Run `npm run test:preferences` to exercise migration and restart with fresh disposable services and WebViews. The test shares just one temporary preference directory across launches, verifies both settings, checks hidden Close, then verifies future-version protection and cleanup.

## Isolated Chrome pairing and recovery

From this directory run `npm run preview:chrome` with Chrome installed. The command builds the preview, starts a separate demo companion, and launches a temporary Chrome profile with an unpacked demo extension. Use this profile only for the fictional LMS. Close the desktop preview to end the run and remove the disposable profiles.

1. In Chrome choose **Pair this profile**. The temporary code is prefilled. Keep the pairing tab open for the demo worker.
2. In desktop Integrations choose **Check connections**. Expect **Connected** and **Local demo · Signed in**.
3. In Chrome choose **Open demo LMS**, then **Simulate expired session**. Refresh Integrations. Chrome stays connected while the session shows **Sign-in required**.
4. Choose **Restore demo access** in the LMS. Return to the pairing tab and choose **Retry requests**. Refresh Integrations to confirm access. Reopen the pairing tab through the demo extension action if needed.

The launcher loads staged copies of the checkout’s client, protected storage, semester scanner and retrieval modules through a private Chrome debugging pipe. Only the temporary copies use the ephemeral loopback port. The demo manifest grants no NYU access. The companion reads `library=demo`. Chrome probes the demo semester list for fresh session evidence.

After pairing and checking connections, open **Home** and choose **Sync now**. The disposable companion queues fictional semester 990001. Chrome reads the semester, courses and nested outlines and returns the snapshot through the authenticated retrieval worker. The companion verifies and encrypts the catalog. Home shows the saved time, two courses and nine items. Open **Library** to browse the outlines or use Ctrl+K to find a title. The scan downloads no files. The demo LMS can add a reading for a subsequent refresh. The queue deduplicates successful requests for 30 seconds.

Use **Pause retrieval** in Settings → Sync & retrieval, Activity or the Chrome pairing tab. Chrome saves the choice in the temporary profile and stops the worker. The catalog stays visible and Sync now is disabled. Resume from either app to reconnect. The desktop reads the Chrome setting on focus and every two seconds while visible. Keep the pairing tab open. A closed tab or unavailable pairing disables the control. The setting survives a Chrome restart within the same disposable profile.

The owning launcher uses private child IPC for the fixed demo sync, catalog reads and demo registration. Tauri receives the registration state, job state and a bounded projection of the saved semester. It includes all course headers and up to 100 outline entries. Pairing credentials, cookies, descriptions, URLs and raw errors stay outside the WebView. The existing discovery pipe still carries health only. Saved outlines remain visible during session expiry. After restoring access, check connections before syncing again.

## Isolated Codex registration and retrieval

In **Integrations**, choose **Register demo**. This uses the authenticated companion management endpoint with a temporary Codex home inside the preview profile. **Check connections** verifies the command, script, vault directory and port. A conflicting registration stays intact. **Registered** means the configuration matches. A fresh client must load it to use the server.

Run `npm run test:codex` on Windows with Chrome and the Codex CLI available. The test registers twice, shuts down the owned Node child and starts a fresh process with the same temporary vault and port. Chrome reconnects using the existing pairing. The CLI lists the isolated registration, then an MCP SDK client launches its exact stdio command. It requests the Urban garden field guide, verifies the PDF against the fixture, reads page text and checks a repeat cache hit. The test checks demo and NYU counts separately, confirms there was one file download and checks that no plaintext export was created.

The companion and MCP use temporary copies of the checkout modules alongside the staged Chrome extension. The browser and both Node processes validate the same ephemeral origin. A restart preserves this runtime and vault until the preview closes. The native `npm run test:session` workflow exercises registration, restart and recovery through the preview. The browser and desktop tests use fresh disposable profiles for each run.

Run `npm run test:chrome` to check incorrect codes, pairing, encrypted demo outlines, expiry, explicit retry and pause across a full Chrome restart with the same temporary profile. After `npm run build:isolated`, run `npm run test:session` on Windows with PowerShell 7 to exercise Sync now, Home, Library, pause and resume in both directions and session recovery through UI Automation. These tests do not exercise live NYU authentication.

## Fixture preview

In Activity select a completed file and choose **Show in Library**. Select a PDF or slide preview to turn the page. **Open in Brightspace** shows the sample course and module. In-progress and failed requests have no cached target. Settings opens in Dark mode. Light and System follow the selected preference within the preview only.

From this directory with Node 24, Rust, the Windows C++ build tools and WebView2 available, run

```sh
npm ci
npm test
npm run tauri dev
```

Use `npm run tauri build -- --debug --no-bundle` to embed the built frontend in a standalone debug executable. No installer is needed. The repository's root test command runs separately.

With Google Chrome installed, run `npm run test:ui` to build the frontend and exercise the screens in temporary headless profiles. The test uses local port 4195 and covers four window sizes, including 125% device scaling.

For browser checks run `npm run dev` and open the local URL with `?mode=offline`. Select a cached file and simulate recovery. Details should stay on that file. Other modes are `ready`, `unpaired`, `signin`, `paused`, `failed`, `empty` and `loading`. Reload to reset.

Use Ctrl/Cmd+K to search by file or course, Enter to select and Escape to dismiss. Arrow keys move between files. At narrow widths the navigation collapses and Details moves below the list.
