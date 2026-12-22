#!/bin/bash
# Runtime Lab launcher for macOS (double-click in Finder). Needs Node.js 18+ from https://nodejs.org
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then echo "Node.js nahi mila. Install: https://nodejs.org"; read -r; exit 1; fi
node server.js
