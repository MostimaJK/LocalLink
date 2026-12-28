# LocalLink

[1.7.0 desktop release candidate](docs/RELEASE-NOTES-1.7.0.md) adds selective folder sync. The download links below refer to the published version.

**English** · [繁體中文](README.zh-TW.md)

Share files, folders and text between Windows and Mac computers on the same local network. Each device has its own conversation and transfer history.

[Mobile preview](mobile/locallink/README.md) · Scan the desktop QR code to pair a mobile browser without installing an app.

Latest published build · **[LocalLink 1.6.1](https://github.com/MostimaJK/LocalLink/releases/tag/v1.6.1)** · [Download](#download) · [Technical notes](docs/RELEASE-NOTES-1.6.1.md)

![My Favorites with the content overview open](docs/screenshots/favorites-160-en.png)

## Download

| Platform | Download | Size |
| --- | --- | ---: |
| Windows x64 | [Installer](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/LocalLink-Setup-1.6.1.exe) | 110.2 MiB |
| Windows x64 | [Portable](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/LocalLink-1.6.1-Portable.exe) | 109.9 MiB |
| macOS · Apple silicon | [ARM64](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/LocalLink-1.6.1-arm64.dmg) | 126.2 MiB |
| macOS · Intel | [x64](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/LocalLink-1.6.1-x64.dmg) | 132.7 MiB |

[SHA-256](https://github.com/MostimaJK/LocalLink/releases/download/v1.6.1/SHA256SUMS.txt) · Windows builds are unsigned. Both Mac builds are ad-hoc signed and have not been notarized by Apple. To install on Mac, open the DMG and drag LocalLink to Applications.

## What's new in 1.6.1

- Click empty space in a conversation or My Favorites to type or paste. Pasting a screenshot in Favorites now keeps it there, even after switching devices.
- Newly saved favorites scroll into view. Copy text or images from the list, expand notes inline and open longer entries in a separate reader.
- In image previews, scroll over a detail to zoom, drag to pan and double-click to reset. Switching conversations also reduces thumbnail flicker.

### My Favorites

- **My Favorites.** Right-click a message to save a local copy, or paste notes, screenshots and files into the composer. Forward selected items to other devices in one batch.
- **Search and insights.** Press Ctrl+F to search favorites, jump to a date or filter by type and tag. Explore storage use and activity in the overview. Windows users can enable local OCR for images.
- **Backup and migration.** Choose a library location and an optional backup schedule. The BAT preview uses a separate profile. Create a full backup there and use merge import in the release build.
- **Agent permissions.** New installations enable MCP and let connected agents search favorites, read text, add notes and suggest tags by default. Review Favorites preferences before connecting a client that may send data to an external service.

### Shared folders and notifications

- **Shared folders.** Install the latest version on both computers. Right-click a paired device, choose **Set up shared folders**, then type or select a local path. The other computer chooses its folder when accepting.
- **Two-way sync.** Compare sizes, modification times and directions in list or tree view before your first sync. Run manual sync in the background across one or more projects.
- **Sync trust.** Approve folders individually or use the shield on each computer to authorize existing and future linked folders. Only enable this for trusted peers. Independent read-only shares are available through [CLI or MCP](docs/preview-1.4.0.md#跨设备取文件).
- **Notifications.** Review unread events, invitations, conflicts and transfer results. Improved English, Traditional Chinese and Simplified Chinese interfaces.

Scheduled checks compare files only. Sync skips conflicts and deletions. Backups made before replacements are not automatically pruned. Keep separate backups of important files.

### Transfer features

- **Transfers.** Pause and resume compatible batches. Windows x64 peers with the new Rust module use BLAKE3. Other desktop transfers retain SHA-256.
- **Offline queue.** Drag favorites to reorder them. Select files for an offline device and manage the queue in the transfer center. Delivery starts when the device returns.
- **Sharing.** Right-click a file to forward it, copy its path or create a LAN link with an expiry time and a download limit.

In the Windows Setup edition, open **Settings → About → Check for updates** and choose **Download, install and restart**. Finish active transfers first. If installation is interrupted, return to About to review the result and retry the verified package.

## Quick start

1. Connect both computers to the same local network and open LocalLink on each.
2. Select a nearby device, drop a file into its conversation and confirm the transfer. Sending a folder preserves its directory structure.
3. To share clipboard contents, pair the computers and select each other in **Device details**. Each computer shares with one trusted device at a time.

## Everyday workflows

- **Find a file and send it.** Use the magnifying glass in a conversation to search local files and folders. Windows x64 can reuse an existing Everything index or use the bundled engine.
- **Recall something you copied.** Enable local history in **Settings → Clipboard**. A customizable global shortcut opens a searchable list of text and image previews. Clipboard sharing works independently.
- **Work with an AI agent.** Copy the configuration from **Settings → AI access** into a local stdio client to read authorized items or request a file transfer.
- **Connect phones and manage transfers.** Invite phones by QR code, select a network route per computer, test its bandwidth and manage received files with multi-selection.

![Clipboard settings with shortcut, detection interval and appearance controls](docs/screenshots/clipboard-settings-en.png)

## Run from source

```powershell
git clone https://github.com/MostimaJK/LocalLink.git
cd LocalLink
npm --prefix desktop ci
npm start
```

Windows users can also run `Start-LocalLink.bat`.

Choose **Share with phone**, scan the QR and enter the six digits shown on the computer. By default up to eight browsers can scan the same QR within 15 minutes. Turn off **Allow multiple phones** before starting for a private session. Members share a temporary group chat. Each recipient chooses whether to accept a file; the computer relays group uploads. All paired phones can download the files you select. Upload approvals are separate for each browser. Dismiss the QR panel to continue using the desktop app. Use the sharing indicator in the title bar to reopen the panel, or choose files there directly. An unused pairing code expires after 15 minutes. After pairing, sharing continues until you select End sharing or quit LocalLink. Minimizing the app or hiding it in the tray keeps sharing active. Each session accepts up to 100 uploads totaling about 1.07 GB.

HTTPS deployments set `LOCALLINK_SHARE_HOST` to a hostname that resolves on the phone to the selected LAN address, `LOCALLINK_SHARE_CERT` to its PEM certificate chain and `LOCALLINK_SHARE_KEY` to its PEM private key before launching LocalLink. The phone must trust the certificate issuer. An invalid configuration stops sharing. Without TLS configuration, starting unencrypted HTTP requires explicit confirmation each session. Use HTTP only on a trusted private network for non-sensitive files.

Windows x64 packaging requires Node.js 22 or later, stable Rust (MSVC), the Visual Studio C++ build tools and a Windows SDK. Run `npm --prefix desktop run build:native` followed by `npm --prefix desktop run test:native` with Cargo on PATH. Source previews can use the Node fallback without Rust.

For Windows development, use `npm start` to try changes directly. Run `npm --prefix desktop run test:windows:preflight` for file handling, discovery recovery and updater checks. When both Windows packages are needed, `npm --prefix desktop run build:win:both` packages the app once and writes Setup and Portable to `desktop/dist/windows/`.

## macOS development preview

On a Mac, use the source commands above. To build a disk image for the current CPU, run
`npm run desktop:build:mac -- --arm64` on Apple Silicon or `npm run desktop:build:mac -- --x64` on Intel.

The manual **Build and test macOS candidates** workflow builds on both architectures, mounts each DMG and exercises file transfers from the packaged app. Its artifacts are development candidates. Physical LAN discovery and Mac–Windows interoperability still need a two-device test.

## Limitations

Desktop folder transfers and file batches have no fixed entry count. Incoming batches above 10 GB require confirmation by default, including trusted devices. The threshold is configurable. Desktop builds send folder contents directly with relative paths and skip empty folders. Update both LocalLink peers for directory support. Compatible HTTPS peers can resume interrupted files of at least 1 MiB. A completed file can be acknowledged on retry. Version 1.4.0 removes the legacy calling transport. Local HTTPS tests between 1.2.3 and 1.2.5 verified transfers over 10 GiB in both directions. Real-world speeds depend on the network and devices. No mobile binaries.

## Licensing

Based on Orbit, inspired by LocalSend; no official affiliation. Retained [MIT license](LICENSE), [dependency notices](desktop/THIRD-PARTY-NOTICES.txt) and [security policy](SECURITY.md). See also [Rust notices](desktop/RUST-NOTICES.txt) and the [Google Sans license](desktop/src/fonts/google-sans/OFL.txt).
