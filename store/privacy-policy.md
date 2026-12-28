# Brightspace Context privacy policy

Publisher: Khin Aung
Contact: khinaungwrk@gmail.com
Last updated: December 26, 2026

## Purpose and data handled

Brightspace Context helps users organize NYU Brightspace course resources, download selected files and optionally retrieve individual course files and instructor attachments through a paired local companion and desktop MCP client.

The extension handles semester and course names/IDs, module hierarchy, resource titles and descriptions, links and dates, browser preferences, download progress and errors, and a token for its local companion connection. A connected MCP client can request visible course announcements, assignment instructions, due and availability dates, and instructor-provided attachment names and links. The product does not request gradebook data, student submissions, or individual feedback.

The optional companion stores synced catalog metadata, pairing configuration, document-request state and selected original files, including documents, archives, source code and notebooks, in a bounded local cache. Its diagnostic events include local startup paths, identifiers, counts and result/error codes, while excluding document contents and authentication credentials from event fields. Persistent data is encrypted with AES-256-GCM. The encryption key is protected by the current Windows account or the user's macOS Keychain.

## Where data goes

The extension requests course metadata/files directly from NYU Brightspace using the browser's existing session. Passwords and cookie values are not read or sent to the companion. Login remains between the browser and NYU.

The browser transfers catalog metadata, requested course activity and individual files to the paired companion on `127.0.0.1`. Real NYU catalogs and files are handled directly between the browser, NYU Brightspace, the paired companion and any AI/MCP client you choose to connect.

When you select Hosted demo, the extension requests public fictional course outlines, module notes and sample files from `brightspace-context.khin101.chatgpt.site`. Requests for these sample materials do not include your NYU credentials, real course data or companion pairing token. The hosted sample catalog is stored separately from the NYU and Local demo catalogs.

When you connect and use an AI/MCP client, that client can receive catalog metadata, requested announcements and assignment details, original files, extracted text and rendered images of individual PDF pages or PowerPoint slides. Its own processing and retention practices, including any transmission to its AI provider, are governed by the provider and your settings. The extension's local storage architecture does not control the AI client's practices.

While the browser is paired and automatic retrieval is enabled, your connected MCP client can also request semester discovery and catalog refreshes through the extension. These refreshes use the existing browser session, update local course/module metadata and notes, and do not download every course file. You can pause automatic retrieval or disconnect the browser in the extension.

Live announcement and assignment details travel through the paired companion to your connected MCP client and are not written to the extension or companion's persistent catalog. For an individually requested instructor attachment, the companion saves retrieval metadata such as file and assignment titles and identifiers in its encrypted queue. Downloaded originals and their metadata are stored in the encrypted cache.

Course data and connection information are used to provide these user-facing features. They are not sold, used for advertising, or used to determine creditworthiness or lending eligibility. Data use and transfer comply with the Chrome Web Store User Data Policy, including its Limited Use requirements.

External resource links open their own websites when you choose to visit them. Those websites have their own privacy practices.

## Optional companion analytics

Usage reporting is off by default. In a configured build, you can enable it in the companion dashboard to help measure repeat use and reliability. Course access, pairing and retrieval work with reporting off. The Chrome extension does not connect to the analytics service.

If enabled, the companion groups activity by UTC day. Reports include a random installation identifier, day, platform, companion version, report format version and counts of successful file retrievals, retrieval failures, cache hits, semester syncs and PDF or slide image reads. Demo activity is excluded. Reports omit names, course identifiers, filenames, links, document contents, prompts, credentials and error messages.

The companion sends completed daily totals over HTTPS to a separate Cloudflare Worker. Cloudflare processes the network request, including the source IP address. The Worker replaces the installation identifier with a keyed pseudonym before storing reports in Cloudflare D1. This lets the publisher measure repeat use across days. These reports are pseudonymous. To limit abuse, the service also keeps short-lived request counts keyed by a hash of the IP address or installation pseudonym. The daily cleanup also removes rate-limit records older than 48 hours. It does not store raw IP addresses in the reporting database. Daily cleanup removes reports outside a 90-day window.

Turning reporting off stops future reporting and clears the local analytics identifier and pending counts. Reports already received remain subject to the retention period. Turning it on again creates a new identifier.

## Storage and removal

Extension preferences and encrypted saved catalogs are stored in the Chrome profile. Decrypted course data, live pairing credentials and the browser encryption key use browser session memory. Without pairing, newly synced catalogs last only for that browser session. After a browser restart, the paired companion must be running to unlock saved catalogs; normal unlocking does not require another pairing code. The persisted pairing credential is encrypted and bound to the paired extension identity.

The default cache location is `%USERPROFILE%\BrightspaceContext\cache` on Windows and `~/Library/Application Support/Brightspace Context/cache` on macOS. Users can explicitly configure another local directory. The companion stores the Windows-wrapped key or macOS Keychain item reference alongside the encrypted cache. Software running as the same signed-in user may be able to access an unlocked application. The chosen AI client controls its own copies.

Earlier versions stored ordinary unencrypted local files. On the first updated companion start, recognized legacy files are encrypted and verified before their plaintext originals are retired. Legacy browser data is encrypted when the updated companion can unlock storage; if it is unavailable or migration fails, originals are retained and a migration-pending message is shown. Migration does not promise forensic erasure of deleted blocks, backups or sync history. Preserve the original cache/key files and Windows profile if unlocking fails; moving encrypted data to another computer/account does not by itself make it readable.

Normal MCP retrieval decrypts requested bytes in memory and creates no plaintext filesystem path. The local reader extracts text from PDF, DOCX, PPTX and supported text files. For pagination, the MCP process can hold the parsed text of one document per library in memory for up to 60 seconds. It checks access on each request. Requested page and slide images are rendered in memory. An explicitly requested download link permits access to one cached file from the same computer for up to five minutes. Opening it saves an ordinary browser download. A separately enabled temporary-export feature supports clients that require readable local files. It is disabled by default and requires an explicit export request. These compatibility copies are unencrypted, expire after 15 minutes, and are removed when exports are disabled or the companion shuts down normally. A crash can leave them until the companion starts again. Ordinary browser downloads remain unencrypted files where you choose to save them, and are not automatically removed by this feature. The AI client may retain its own copies under its own policies.

Document cache entries can be replaced or evicted to enforce freshness and storage limits. Saved catalog and request metadata can remain until replaced or removed. Ordinary downloads remain wherever you saved them.

Disconnecting the browser stops its retrieval connection and forgets its extension-side pairing token; it does not erase course metadata, existing downloads, companion data or separate desktop MCP access. Companion uninstall preserves its data directory. To erase companion data, stop the companion and explicitly remove that directory. Remove the extension or clear its extension storage to remove browser-side saved data, and remove the MCP registration separately as needed.

## Support email and this policy website

If you contact khinaungwrk@gmail.com, your email address, message and any information you choose to include are processed to respond to your request. This correspondence is handled through the email provider and may be retained for support follow-up. You can email the same address to request deletion of support correspondence, subject to applicable retention obligations.

This website serves privacy and setup information, companion installer downloads and public Hosted demo materials. It has no course-data upload, account-registration form, advertising or application analytics code. The hosting provider may process ordinary web-request information, such as IP address and browser information, to deliver and protect the site and its demo endpoints. Your real Brightspace catalog and requested files are not sent to this website.

## Contact and changes

For questions or data-handling concerns, contact khinaungwrk@gmail.com. This policy will be updated if storage, transmission or distribution behavior changes. This product is independent of NYU and D2L.


The optional local demo serves only packaged fictional courses and original sample files on your computer. Demo catalogs and cache data are separate from the real NYU library and use the same encrypted storage treatment. The public review guide does not host your local demo server or real course data.
