# LocalLink 1.2.4 Windows Tauri preview

This preview uses Vue 3, TypeScript and Tauri 2. Its first working surface covers device discovery, file and folder sends, incoming confirmation, transfer progress and recent transfer history. It embeds the 1.2.3 LocalSend implementation and runs it in an isolated Node worker through stdin/stdout. Rust scans explicitly selected folders and passes relative file names to the existing protocol. The Windows Tauri profile, certificate and receive directory are separate from Electron. The preview currently sends to HTTPS peers and uses a reduced transfer workspace.

## Build and test on Windows x64

Use Node.js 24.19.0, Rust 1.99.1 with the MSVC target, Visual Studio C++ Build Tools and the WebView2 Evergreen Runtime.

Run from this directory in PowerShell.

```powershell
npm ci
npm --prefix sidecar ci --omit=dev
npm test
$env:CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS = '-C target-feature=+crt-static'
npm run tauri -- build --target x86_64-pc-windows-msvc --no-bundle -- --locked
./scripts/package-portable.ps1 -RequireSizeTarget
node scripts/smoke.mjs .build/LocalLink-1.2.4-Tauri-Preview-Portable.exe
```

Open the resulting EXE directly. The smoke script starts the packaged WebView and waits for the transfer service to become available. The worker test checks byte-for-byte sends to and from a second 1.2.3 LocalSend instance over loopback and verifies that an incoming transfer can be declined and that a failed send can be retried. For LAN validation, use independent profiles on two devices.

The package script writes the EXE size, SHA-256 and estimated unpacked runtime size. Staged source files and dependency sizes are recorded in `.build/components.json`. Install WebView2 separately on Windows systems that do not already have the runtime.

## Release gates

The preview remains an Actions artifact. Before offering it in Releases, complete the original interface migration, platform integration and legacy profile import, migrate the remaining Node worker responsibilities into Rust, and validate portable update recovery. Test real Windows ↔ macOS Electron and Windows ↔ LocalSend peers, with an existing 1.2.3 Windows binary included in updater selection checks. Only publish after the final EXE meets the 82,049,836-byte limit and passes those checks.
