# BenchRelay Link — Windows desktop candidate

This directory contains the standalone serial-collaboration application, separate from the main BenchRelay project. It matches the source of the Windows desktop candidate distributed as BenchRelay-Link-App-Final-Setup.exe (SHA-256 2ef05f2f7c93a025862d810ab2d47feab6a9360caeb806660152b4fe019f2fb0), with the build workflow below replacing its original machine-local dependency path. Rebuilding is not guaranteed to yield identical bytes across machines.

## Build

Install Go 1.25.6 and Node.js 20 or newer, then run:

    node build.mjs

The script downloads the pinned github.com/jchv/go-webview2 module through Go's module infrastructure and verifies its module checksum and webview.go hash. It copies the module to a temporary build directory and applies the one-line change that leaves clipboard permission under WebView2's default policy; the upstream code otherwise remains unchanged. It builds the app and then the x64 Windows installer at dist/BenchRelay-Link-Setup.exe. Set BENCHRELAY_GO to an absolute Go executable path when Go is not on PATH.

The WebView2 SDK loader is acquired through the pinned Go module at build time, not stored in this source directory. The app includes the loader; its license and the other third-party notices are included in third-party-licenses.txt and installed alongside the application.

## Installation and runtime

Windows x64 needs the Microsoft Edge WebView2 Runtime, Node.js 20+, MobaXterm and hub4com. The installer checks for WebView2; the other tools are external prerequisites. hub4com is neither included nor downloaded. Obtain dependencies from their respective official sources. The app attempts to discover known installations and provides path settings when needed. Existing installations of this candidate may be upgraded by the installer.

The app embeds WebView2 in its own Windows window. It uses a local HTTP service and a separate per-COM serial bridge. Shared access starts read-only; the UI preference is not a grant, and read-write requires confirmation for each new connection. A permission switch does not itself authorize any individual device operation. Disconnects reset the grant. The application does not save serial logs; terminal software may have independent logging settings.

Saved Moba sessions must be first-level Custom shell script sessions configured using the command displayed in the application, not native Serial sessions. Same-COM handover applies to sessions controlled by this candidate; unknown or older processes are not blindly terminated.

## Verification

Run the simulated tests on a Unix-like host with Node.js:

    node coordinator-test.mjs
    node session-test.mjs
    node app-test.mjs
    node history-ui-test.mjs
    node permission-ui-test.mjs

These use mock serial bridges and simulated UI interactions; they do not replace Windows, MobaXterm, physical serial-device and unplug/reconnect acceptance tests. The previously distributed candidate was installed and its standalone window observed on Windows, with installation and uninstallation checked in isolated locations; physical serial interaction was not verified for that build.
