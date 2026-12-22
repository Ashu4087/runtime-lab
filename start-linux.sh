#!/usr/bin/env bash
# Runtime Lab launcher for Linux. Needs Node.js 18+ from https://nodejs.org
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then echo "Node.js nahi mila. Install: https://nodejs.org"; exit 1; fi
exec node server.js "$@"
