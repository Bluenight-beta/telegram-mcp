#!/bin/sh
# Intended for use as a local MCP stdio command; stdout belongs to MCP.
set -eu
cd "$(dirname "$0")"
exec node server.js
