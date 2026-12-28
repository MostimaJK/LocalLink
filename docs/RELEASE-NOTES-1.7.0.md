# LocalLink 1.7.0 · Selective folder sync

Windows x64 installer and portable builds are unsigned. macOS builds for Apple silicon and Intel are ad-hoc signed and not notarized. Back up important folders and install 1.7.0 on both devices before enabling automatic sync.

## Folder sync

- **01–02** Browse local and peer folders before comparing files. Use the folder or tree view to select a branch for one batch. Ignore a folder from its context menu to skip it across batches. A grey row marks an ignored folder. Each device can reverse its own rules. Ignoring never removes existing files.
- **03–05** Recheck permissions, link revisions and file identity during transfer. Auto-sync requires both devices to opt in. The sender and receiver each show a task. Review changed conflicts, pause or revoke access, then compare again. Deletions do not propagate. Use matching versions for the new protocol.
- **06–07** Hash caching still checks file metadata. Comparisons page large manifests, support cancellation and reject incomplete results. Limit of 100,000 scanned entries. Rechecking a cached folder still takes time.
- **08–10** Restore pre-overwrite versions as copies. Review and confirm selected backups before cleanup. Recent sync batches survive restart. A disconnected batch may remain unconfirmed until reviewed. The space estimate lists locally ignored copies only when the peer permits verification and the contents match. It never removes local files.
- **11–13** Compare small UTF-8 Markdown, TXT and JSON files side by side by line number (up to 128 KiB), save a peer copy or resolve manually. No automatic merge. Included folders intersect across devices, either side can exclude descendants. Selected-folders-only omits files at the root. Choose two-way, send-only or receive-only. Review destination edits as conflicts.
- **14** Unique content matches suggest possible renames. No automatic moves or deletion of old paths. Interrupted reads of files at least 1 MiB can reuse a verified prefix on retry. Final content is checked. Forced termination may require restarting a file. Abandoned checkpoints may occupy disk space.

## Upgrade and acceptance

1. Back up both folders and app profiles. Disable automatic sync, quit both tray apps and run the same build on both Windows PCs. Test with disposable folders first. Check the scope before the first transfer.
2. Follow the [Chinese guide](folder-sync-preview.md) and [two-device checklist](folder-sync-roadmap.md). Confirm ignored folders stay local even after restart. Check both directions, offline edits, conflicts, recovery, network changes, low disk space and revocation mid-transfer. Disable sync if you see unexpected transfers or file changes.
3. To roll back, disable auto-sync on both ends, quit both apps and restore the previous app and matching profile backups. Review current files separately before enabling any sync. Do not run two versions against the same profile.

## Developer verification

From desktop run npm run test:folders, npm run test:native and npm run test:release. For the packaged-only resource test set LOCALLINK_TEST_EXECUTABLE to the unpacked executable. Local HTTPS tests use temporary roots on one Windows host. Physical two-device testing remains outstanding.

Single Windows sample from node tests/folder-benchmark.cjs, small files plus one 128 MiB binary. Times in ms. Bytes count file contents read for hashing, excluding metadata and network traffic. RSS is process memory at the end of each pass.

| Small files | Cold / repeat / one edit | Content bytes in the same order | RSS MiB |
|---:|---|---|---|
| 100 | 301 / 32 / 27 | 134218428 / 0 / 11 | 65 / 63 / 63 |
| 1,000 | 1119 / 313 / 343 | 134224732 / 0 / 12 | 79 / 66 / 66 |
| 10,000 | 5866 / 2273 / 2363 | 134287733 / 0 / 13 | 84 / 96 / 98 |
