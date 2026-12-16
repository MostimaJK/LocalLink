# LocalLink

**English** · [繁體中文](README.zh-TW.md)

Share files, folders and text between Windows and Mac computers on the same local network. Each device has its own conversation and transfer history.

[Mobile preview](mobile/locallink/README.md) · Scan the desktop QR code to pair a mobile browser without installing an app.

Latest published build · **[LocalLink 1.4.0](https://github.com/MostimaJK/LocalLink/releases/tag/v1.4.0)** · [Download](#download) · [Technical notes](docs/RELEASE-NOTES-1.4.0.md)

![Sent and received files in LocalLink 1.2.5](docs/screenshots/desktop-125-en.png)

## Download

| Platform | Download | Size |
| --- | --- | ---: |
| Windows x64 | [Installer](https://github.com/MostimaJK/LocalLink/releases/download/v1.4.0/LocalLink-Setup-1.4.0.exe) | 109.5 MiB |
| Windows x64 | [Portable](https://github.com/MostimaJK/LocalLink/releases/download/v1.4.0/LocalLink-1.4.0-Portable.exe) | 109.3 MiB |
| macOS · Apple silicon | [ARM64](https://github.com/MostimaJK/LocalLink/releases/download/v1.4.0/LocalLink-1.4.0-arm64.dmg) | 125.4 MiB |
| macOS · Intel | [x64](https://github.com/MostimaJK/LocalLink/releases/download/v1.4.0/LocalLink-1.4.0-x64.dmg) | 131.9 MiB |

[SHA-256](https://github.com/MostimaJK/LocalLink/releases/download/v1.4.0/SHA256SUMS.txt) · Windows builds are unsigned. Both Mac builds are ad-hoc signed and have not been notarized by Apple. To install on Mac, open the DMG and drag LocalLink to Applications.

## 1.5.0 development build (unreleased)

- **Read-only sharing.** Right-click a paired device and choose **Set up shared folders** to grant or revoke access. The peer can search and download eligible files. CLI and MCP share access permissions.
- **Transfers → Shared folders** lists paired computers. Choose local folders and edit their share names before granting read-only access. Changes are not synchronized automatically. Use [CLI or MCP](docs/preview-1.4.0.md#跨设备取文件) to search and request files.
- **Two-way sync.** Run the development build and approve access on both computers. Review the first transfer. Conflicts and deletions are skipped. Scheduled checks compare files only. Start with a test folder.

## What's new in 1.4.0

- **Windows integration.** Send files from Explorer, start in the background at sign-in and record left or right Ctrl for clipboard history. Choose Setup for regular use or run Portable directly.
- **Read-only sharing.** Right-click a paired device and choose **Manage read-only sharing** to grant or revoke access. The peer can search and download eligible files. CLI and MCP share access permissions.
- **Transfers → Read-only sharing** lists paired computers. Each can access one authorized folder. Changes are not synchronized automatically. Use [CLI or MCP](docs/preview-1.4.0.md#跨设备取文件) to search and request files.
- **Updates.** Daily checks are enabled by default. The title bar shows Update only when a newer release is available. Manage checks in Settings → About.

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
