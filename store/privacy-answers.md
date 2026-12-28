# Privacy practices for the next beta

Copy the single purpose and permission explanations from [SUBMISSION.md](SUBMISSION.md). Privacy policy: https://brightspace-context.khin101.chatgpt.site/ .

## Remote code

Select **No, I am not using remote code**. All executable extension JavaScript is packaged in the ZIP. Brightspace and the local companion supply metadata, notifications and requested document bytes, not executable extension code. Locally bundling a parser or validator is not remote code.

## Data usage

Disclose **Website content**: course/semester metadata, module structure and notes, resource titles/URLs and selected file contents. Disclose **Authentication information**: the extension stores and uses a local companion pairing token. It uses the browser's existing NYU session without exporting school passwords or cookie values.

This mapping reflects the implemented data flow; compare the dashboard's current category definitions before certifying. Do not choose “no user data”: local processing and storage count. The extension does not collect general browsing history, unrelated browsing activity, health or financial records, location, personal communications, or personal profiles as separate features. Course files are user-selected website content and may themselves contain personal information; do not claim that all course content is anonymous.

Catalog metadata, visible announcements and assignments, and requested course files or instructor attachments can move from the extension to the paired loopback companion and then the user's chosen MCP/AI client. The client can receive original bytes, extracted text, or rendered PDF pages and PowerPoint slides. AI-provider processing is controlled by that client and its settings. The publisher receives no course data through an application backend. Support correspondence sent voluntarily to the published email address and ordinary static-host request handling are explained in the public policy.

## Certifications

Review and certify the dashboard statements truthfully: user data is not sold; transfers are limited to providing the stated functionality; data is not used for creditworthiness or lending decisions. Do not interpret “no sale” as “no transfer”: requested context can go to the user's selected AI client/provider. The extension includes no advertising or analytics sender. A separately installed companion can send opt-in daily counts with a pseudonymous installation identifier, platform and version. Review the current user activity and identifier categories against the distributed build before submission. Keep the publisher policy and opt-in notice aligned.

If a dashboard field does not match this description, resolve it before clicking Submit for Review rather than selecting an inaccurate checkbox.

The companion encrypts stored data using a key protected by Windows or macOS Keychain. Chrome retains encrypted catalogs with session-only working keys and credentials. Legacy data migrates when the updated companion starts/unlocks; failed/offline migration retains originals and reports a pending state. Normal MCP reads return resource bytes without creating a plaintext path. Optional temporary compatibility exports are separately enabled, explicitly requested and unencrypted until cleanup. Ordinary user downloads are separate readable files. Keep these distinctions in the policy; do not claim every exported or host-managed copy is encrypted. Automated protection tests and live acceptance do not guarantee store approval. See `docs/ENCRYPTED-STORAGE.md`.

## Official references

- https://developer.chrome.com/docs/webstore/cws-dashboard-privacy
- https://developer.chrome.com/docs/webstore/program-policies/user-data-faq

The local demo uses only packaged fictional courses and original sample files. It has separate encrypted catalog/cache/request storage and does not change the real NYU data flow or add permissions. Demo-page scripts execute in that separate local website, not as remote extension code.

Hosted demo reads public fictional outlines and sample files from the setup site. The extension sends no school credentials, real course data, or pairing credentials to those sample endpoints. Its catalog is separate from the NYU and Local demo catalogs.
