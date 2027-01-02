; Prevent direct electron-builder NSIS builds (legacy framework drives unsafe uninstall).
; Use scripts/safe-pack.mjs against the generated win-unpacked directory instead.
!error "Unsafe legacy installer target is disabled. Use scripts/safe-pack.mjs."
