#!/usr/bin/env bash
# Reject archive and container paths that Gitleaks cannot inspect.
#
# Checks both the current tree (including untracked, non-ignored files) and
# every path added by commits in the supplied base..head range, so an archive
# added and deleted in the same range is still rejected.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  scripts/check-archives.sh --all
  scripts/check-archives.sh <base> <head>
  scripts/check-archives.sh <base>..<head>

Checks the current tree and paths added in the supplied range. --all scans
all reachable history; use it for new branches with no previous tip.
EOF
}

pathspecs=(
  ':(icase)*.pdf'
  ':(icase)*.zip'
  ':(icase)*.docx'
  ':(icase)*.doc'
  ':(icase)*.xlsx'
  ':(icase)*.xls'
  ':(icase)*.bin'
  ':(icase)*.exe'
  ':(icase)*.dll'
  ':(icase)*.pdb'
  ':(icase)*.socket'
  ':(icase)*.vsidx'
  ':(icase)*.v2'
  ':(icase)*.suo'
  ':(icase)*.wsuo'
  ':(icase)*.gltf'
  ':(icase)*.gz'
  ':(icase)*.tgz'
  ':(icase)*.tar.gz'
  ':(icase)*.tar'
  ':(icase)*.bz2'
  ':(icase)*.xz'
  ':(icase)*.7z'
  ':(icase)*.rar'
  ':(icase)*.ppt'
  ':(icase)*.pptx'
  ':(icase)*.odt'
  ':(icase)*.ods'
  ':(icase)*.odp'
  ':(icase)*.epub'
  ':(icase)*.jar'
  ':(icase)*.war'
  ':(icase)*.ear'
  ':(icase)*.apk'
  ':(icase)*.aab'
  ':(icase)*.whl'
  ':(icase)*.egg'
  ':(icase)*.gem'
  ':(icase)*.deb'
  ':(icase)*.rpm'
  ':(icase)*.iso'
  ':(icase)*.dmg'
  ':(icase)*.bmp'
  ':(icase)*.gif'
  ':(icase)*.jpg'
  ':(icase)*.jpeg'
  ':(icase)*.png'
  ':(icase)*.svg'
  ':(icase)*.tif'
  ':(icase)*.tiff'
  ':(icase)*.eot'
  ':(icase)*.otf'
  ':(icase)*.ttf'
  ':(icase)*.woff'
  ':(icase)*.woff2'
  ':(icase)npm-shrinkwrap.json'
  ':(icase)yarn.lock'
  ':(icase)pnpm-lock.yaml'
  ':(icase)deno.lock'
  ':(icase)bun.lock'
  ':(icase)bun.lockb'
  ':(icase)Pipfile.lock'
  ':(icase)poetry.lock'
  ':(icase)Cargo.lock'
  ':(icase)Gemfile.lock'
  ':(icase)composer.lock'
)

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "check-archives: must run inside a git work tree" >&2
  exit 2
fi

range=""
case "${1:-}" in
  --all)
    if [ "$#" -ne 1 ]; then
      usage >&2
      exit 2
    fi
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  '')
    usage >&2
    exit 2
    ;;
  -*)
    echo "check-archives: unknown option: $1" >&2
    usage >&2
    exit 2
    ;;
  *)
    if [ "$#" -eq 1 ]; then
      case "$1" in
        *...*)
          echo "check-archives: use a two-dot base..head range" >&2
          exit 2
          ;;
        *..*)
          base="${1%%..*}"
          head="${1##*..}"
          if [ -z "$base" ] || [ -z "$head" ]; then
            echo "check-archives: base and head must both be non-empty" >&2
            exit 2
          fi
          ;;
        *)
          echo "check-archives: a single revision must be written as base..head" >&2
          usage >&2
          exit 2
          ;;
      esac
    elif [ "$#" -eq 2 ]; then
      base="$1"
      head="$2"
    else
      usage >&2
      exit 2
    fi

    if ! git rev-parse --verify --quiet --end-of-options "${base}^{commit}" >/dev/null; then
      echo "check-archives: invalid base revision: $base" >&2
      exit 2
    fi
    if ! git rev-parse --verify --quiet --end-of-options "${head}^{commit}" >/dev/null; then
      echo "check-archives: invalid head revision: $head" >&2
      exit 2
    fi
    range="${base}..${head}"
    ;;
esac

current="$(
  while IFS= read -r -d '' file; do
    if [ -e "$file" ] || [ -L "$file" ]; then
      printf '%s\n' "$file"
    fi
  done < <(git ls-files -co --exclude-standard -z -- "${pathspecs[@]}")
)"
if [ -n "$range" ]; then
  added="$(git log --no-renames --diff-merges=remerge --diff-filter=A --format= --name-only "$range" -- "${pathspecs[@]}")"
else
  added="$(git log --all --full-history --no-renames --diff-merges=remerge --diff-filter=A --format= --name-only -- "${pathspecs[@]}")"
fi

violations="$(printf '%s\n%s\n' "$current" "$added" | sed '/^$/d' | sort -u)"
if [ -n "$violations" ]; then
  printf 'Archive/container paths are not allowed. Extract approved text content instead.\n%s\n' "$violations" >&2
  exit 1
fi

echo "No archive/container paths found."
