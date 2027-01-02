# Safe Windows installer transition

**This is a candidate, not a published release.** The previous public installer must never be run as a migration step: its uninstall path can recursively remove the installation directory. The new setup is built from the actual Windows package and does not call electron-builder's legacy installer/uninstaller.

## Installed ownership

Setup includes a release-generated `.agentchat-owned.json` (format 1) with each shipped relative path and SHA-256, including the standalone uninstall executable. The marker is never included in its own manifest. Setup only overwrites a destination file if that path was listed by the prior marker and its current hash matches. Any missing/changed owned file or incoming unowned collision stops the preflight. An unknown nonempty directory is refused. Extra files and retired paths are not deleted. Root, traversal, case-insensitive duplicate, reparse-point and file/directory collisions are rejected. No installer code invokes an existing uninstaller or makes recursive removal calls.

The uninstaller uses its embedded release manifest, cross-checks the installed marker, checks each currently existing file hash and removes only the matching files. Changed and unrelated files remain. The marker and running uninstall executable are intentionally retained pending a fully verified cleanup/reinstallation design; The new dedicated registration is removed only if its exact install path/uninstall command match; changed or unrelated values are retained. AppData, external settings and user project files are never removed by this executable.

## First transition from existing legacy release

Automatic in-place update from an install with no marker is refused. The user can install to a new empty directory instead. The old executable, locally modified files and the old registration remain unchanged. Any reuse or migration of application data/configuration requires independent verification that the new instance refers to the right data and the application-layer backup/recovery workflow; this packaging candidate does not move or rewrite that data.

## Build and validation

`npm run dist` now packages portable and zip via electron-builder and generates setup via `scripts/safe-pack.mjs`, which invokes NSIS on a private staged copy of `win-unpacked`. Direct electron-builder NSIS builds fail closed via the included script. The packager requires an existing makensis in electron-builder's cache or `AGENT_CHAT_MAKENSIS`. It retains uniquely named build staging for review. No new network fetch is needed if prerequisites already exist.

Run the native ownership tests with:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File test/safe-files.test.ps1
```

Packaging and synthetic file behavior are verified independently. The setup executable has not been run against any real installation and no registry keys were written during this validation. Before release, perform a clean isolated Windows install/uninstall runtime acceptance exercise. The ownership marker is metadata, not a cryptographic signature against a hostile local writer. Setup keeps verified old files in unique rollback backups until all new hashes and the marker are committed. On a caught replacement failure it rolls back in reverse order only when both the just-written destination and preserved old backup still match their known hashes; changed destinations and originals are left untouched for recovery. Hard termination, power loss and adversarial filesystem races are not fully atomic; retained .acold-* files may require manual recovery.


