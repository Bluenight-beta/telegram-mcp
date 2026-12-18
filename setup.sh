#!/bin/sh
set -eu
cd "$(dirname "$0")"
node -e 'if(Number(process.versions.node.split(".")[0])<24){console.error("Node 24.0.0 or newer required");process.exit(1)}'
npm ci --ignore-scripts --no-audit --no-fund
printf '%s\n' "Installed. Supply the token and numeric owner ID privately via the local MCP launcher; see README.md."
