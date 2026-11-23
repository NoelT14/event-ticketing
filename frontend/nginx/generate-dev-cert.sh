#!/usr/bin/env bash
# Self-signed certificate for https://localhost in development. The output is gitignored.
set -euo pipefail
# Git Bash would rewrite "/CN=localhost" into a Windows path.
export MSYS_NO_PATHCONV=1
cd "$(dirname "$0")"
mkdir -p certs
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 \
  -keyout certs/dev.key -out certs/dev.crt -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1"
