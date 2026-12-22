#!/usr/bin/env bash
# Compatibility wrapper for the centralized scanner's public mode.
set -euo pipefail

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$script_dir/gitleaks-scan.sh" public "$@"
