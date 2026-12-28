# Chrome Web Store submission draft

The store currently offers 0.10.0 beta. This draft covers the next public beta. Keep the four-part local revision for testing and select the public version before submission. Check the published setup and privacy pages against the release package.

Publisher name: **Khin Aung**. Public support contact: **khinaungwrk@gmail.com**. The publisher confirmed developer registration on November 5; verify contact email and two-step verification in the dashboard before submission.

Public privacy-policy URL: **https://brightspace-context.khin101.chatgpt.site**. The static page is published with public access and hosts setup, privacy, installer downloads and a fictional demo. It receives no real course data from this integration.

## Build the upload

```text
npm ci
npm run package:extension
```

Upload the ZIP matching the public manifest version in `dist/`. Check the adjacent SHA-256 and inventory locally. The manifest is at the ZIP root. The package excludes the companion, Node, MCP server, dependencies, course files, tokens, profiles, tests and developer-only inspection/expansion scripts. All executable JavaScript is bundled locally. The checked-in HTML parser bundle is generated from `assets/rich-text.js` with `npm run build:rich-text`; `npm run build:rich-text -- --check` verifies it. The parser, entity decoder and document validator ship as local browser assets with their licenses; bundling tools remain development dependencies.

Update the extension and companion together for live course activity and general file retrieval. Restart Codex after updating the companion.

Build both installers from the same clean commit and run `node scripts/prepare-public-download.js` or use the paired desktop workflow. Preserve the generated site's `.gitattributes` in the hosting checkout so Windows keeps the sample PDF and split downloads byte-for-byte intact. Verify the live setup, policy, reviewer guide, sample files and both installer checksums before announcing the update.

The initial document-stack icon has an editable [SVG source](../assets/extension-icon.svg). Checked-in PNGs are 16, 32, 48 and 128 pixels. The store's 128px version centers a 96px mark with 16px transparent margins. Maintainers can regenerate them with `python scripts/generate-extension-icons.py` (Pillow is a development tool only).

Source repository: https://github.com/khin101wastaken/brightspace-context . The public source is licensed under MIT; course materials retain their owners' rights. Use [reviewer instructions](reviewer-instructions.md) for the two demo modes. The hosted demo can be tested without an NYU account or the companion.

## Draft listing text

Name from manifest: **Brightspace Catalog (NYU Prototype)**.

Short description from manifest:

> Catalog NYU Brightspace course outlines locally and request individual document downloads.

Single purpose:

> Organize NYU Brightspace course resources, announcements and assignments and retrieve selected files locally for downloading or use with a connected desktop AI client.

Description draft:

Browse your NYU Brightspace resources by semester, course and module. Search filenames and module notes, view matching text, and download individual accessible Brightspace-hosted files with their module folders.

Pair the optional desktop companion to refresh catalogs and retrieve course materials through a connected MCP client. Ask about announcements, due dates and assignment instructions or request an instructor attachment. Keep Chrome signed in and the companion running. Only requested files are cached. Persistent companion storage uses a key protected by your Windows account or macOS Keychain.

Read text from PDFs, Word files, PowerPoint decks, source code and notebooks. Image-capable clients can inspect a PDF page or PowerPoint slide. Other formats, including ZIP archives, may require a compatible client tool. Original document bytes are available through MCP resources. For clients requiring a file path, a separately enabled temporary-export feature creates explicitly requested unencrypted copies with a 15-minute expiration. A crash can leave these copies until the companion next starts. Ordinary downloads remain where you save them.

Hosted demo lets you sync, search, and download fictional course materials in the extension without a school account or companion. Local demo uses the companion to demonstrate pairing, caching, and desktop MCP retrieval with the same sample materials. Real course features remain limited to NYU.

The browser uses your existing NYU Brightspace session. Course catalogs are saved in Chrome and the paired companion. The publisher runs no course-content server. The optional desktop companion can send daily usage counts if you enable reporting. Your chosen AI client may send requested context to its provider under its own settings and policies.

Browsing/downloading requires access to your own NYU Brightspace courses. Desktop AI retrieval additionally requires the companion and a configured local MCP client. The companion supports Windows 10/11 x64, with an Apple silicon preview for macOS 13 or later. This is an independent prototype, not an official NYU or D2L product.

## Permission explanations

| Permission | Purpose |
| --- | --- |
| `storage` | Save encrypted course/resource metadata and an encrypted companion credential, ordinary interface preferences, and session-memory working data/download status. Raw browser keys and live bearer credentials are not persisted. |
| `downloads` | Start user-requested course-file downloads and track those downloads' completion/errors. |
| `alarms` | Recover the local retrieval connection after extension-worker suspension or companion restart. The alarm does not bulk-download course files. |
| `scripting` | Activate the user-requested native download-button fallback inside permitted NYU pages. Semester and advanced per-course scans use fixed web endpoints. |
| `https://brightspace.nyu.edu/*` | Request course outlines, announcements, assignment instructions, dates, and selected hosted files including instructor attachments using the browser's existing signed-in session. |
| `http://127.0.0.1/*` | Communicate with the user-paired local companion. The application connects to port 47653 using origin/token checks. No publisher-hosted relay is used. |
| `https://brightspace-context.khin101.chatgpt.site/*` | Read public fictional course outlines, module notes, and sample files when the user selects Hosted demo. These requests omit credentials and carry no NYU course data. |

The redundant `activeTab` permission was removed: the NYU host permission already covers permitted tabs and script execution. No `tabs`, `cookies`, `webRequest`, broad web access, or remote executable code permission is requested.

## Finish before submitting

- Confirm the extension display name; the publisher/contact details above are supplied.
- Use the published privacy-policy URL above. Store disclosures must match the [policy](privacy-policy.md) and actual handling of course content/pairing data even though storage is local.
- Public setup URL: https://brightspace-context.khin101.chatgpt.site/setup/ . The guide links the matching installer and checksum; verify these published artifacts before submission.
- Upload the four 1280×800 RGB JPEG screenshots in `store/assets/screenshots/`. The first three show actual extension UI with clearly labelled synthetic course data, not a student's private catalog. The fourth includes the publisher-supplied actual Chrome popup capture. The data fixture is not an extension feature.
- Provide the mandatory store icon and screenshot assets in the dashboard; the extension PNG icons are already included in the ZIP.
- Paste [reviewer-instructions-500.txt](reviewer-instructions-500.txt) into Additional instructions. No institutional test account has been arranged; do not assume reviewers have NYU access. The walkthrough supplements the access disclosure and does not guarantee approval. If review requests access, arrange an authorized institutional solution or address it through the review process.
- Load the ZIP's extracted contents in a fresh Chrome profile and check pairing, catalog sync, nested modules, downloads, one uncached PDF, cache repeat and restart.
- Select **Unlisted** for the pilot and complete store review. Unlisted items are accessible to anyone with the link and are reviewed too.

Privacy/data-use answers are not automatically filled by this package. In particular, do not claim the product handles no user data just because course retrieval is local: it handles website/course content locally and can provide metadata/files to the user's chosen AI client.

## First upload and future updates

Upload the ZIP in the developer dashboard, complete Listing/Privacy/Distribution/Test instructions, then submit for review when those fields and assets are complete. Uploading does not itself mean approval or publication. Subsequent packages need a higher manifest version.

After the first upload assigns the store item ID, record its real install URL for companion onboarding. A store-installed extension may have a different ID/storage from the current unpacked copy, so pair that copy explicitly. Future store updates to the same listing keep the store ID. Keep private signing keys and account credentials outside the ZIP and repository.

Official references:

- [Prepare the extension ZIP and manifest](https://developer.chrome.com/docs/webstore/prepare)
- [Publish and complete dashboard fields](https://developer.chrome.com/docs/webstore/publish)
- [Image requirements](https://developer.chrome.com/docs/webstore/images)
- [User-data policy FAQ](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)
- [Visibility and review](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution)
