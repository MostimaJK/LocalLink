# LocalLink 1.2.4 Windows Tauri preview

This preview uses Vue 3, TypeScript and Tauri 2. The local preview covers device discovery, file and folder sends, LocalLink text messages, device trust, incoming confirmation, transfer history, scoped Everything search and browser sharing. It embeds the 1.2.3 LocalSend implementation and runs it in an isolated Node worker through stdin/stdout. Rust scans explicitly selected folders, passes relative file names to the existing protocol, and handles scoped file search when Everything is disabled. The Windows Tauri profile is separate from Electron. Import Electron profile from the main window to copy the 1.2.3 database and profile assets. Close Electron before importing. Restart Tauri to activate the imported identity, history and receive folder. Keep only one client running when both have the same identity. The preview currently sends to HTTPS peers and uses a reduced transfer workspace.

## Build and test on Windows x64

Use Node.js 24.19.0, Rust 1.99.1 with the MSVC target, Visual Studio C++ Build Tools and the WebView2 Evergreen Runtime.

Run from this directory in PowerShell.

```powershell
npm ci
npm --prefix sidecar ci --omit=dev
npm test
$env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS = '-C target-feature=+crt-static'
npm run tauri -- build --target x86_64-pc-windows-msvc --no-bundle -- --locked
./scripts/package-portable.ps1 -DiagnosticPreview -RequireSizeTarget
node scripts/smoke.mjs .build/LocalLink-1.2.4-Tauri-Preview-Portable.exe
```

Open the resulting EXE directly. The smoke script starts the packaged WebView and waits for the transfer service to become available. The worker test checks byte-for-byte sends to and from a second 1.2.3 LocalSend instance over loopback and verifies that an incoming transfer can be declined and that a failed send can be retried. For LAN validation, use independent profiles on two devices.

The package script writes the EXE size, SHA-256 and estimated unpacked runtime size. Staged source files and dependency sizes are recorded in `.build/components.json`. Install WebView2 separately on Windows systems that do not already have the runtime.

## Shared renderer in Electron

Install the existing desktop Electron dependencies and the preview dependencies, then build the Vue renderer with npm. Run `node tauri-preview/scripts/smoke-electron.cjs` from the repository root to verify the renderer and worker on the current platform. An isolated Electron preview profile is used. The normal desktop entry point and release configuration stay separate.

## UI parity gate

The existing Vue screen is a diagnostic workspace. Use the 1.2.3 Electron app as the UI baseline, including its navigation rail, device sidebar, conversation and composer, transfer center and settings. Start the migration from the original desktop markup, styles, assets and language strings, and adapt its desktop calls in place before migrating individual views to Vue. Compare rendered Windows light and dark states with the existing conversation and home screenshots and exercise the corresponding desktop scenarios. Passing the size gate alone does not qualify a build.

## Release gates

Build and test this migration locally until the full feature, data and compatibility gates pass. Before offering it in Releases, complete the original interface migration, the remaining platform integration and coverage of all imported data, migrate the remaining Node worker responsibilities into Rust, and verify the Tauri-to-Tauri updater end to end with release candidates. The preview uses its own tag and checksum manifest. Windows swaps and rollback reuse the existing portable helper. Test real Windows ↔ macOS Electron and Windows ↔ LocalSend peers, with an existing 1.2.3 Windows binary included in updater selection checks. Only publish after the final EXE meets the 82,049,836-byte limit and passes those checks.
