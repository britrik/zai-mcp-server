#!/usr/bin/env bash
# Reject archive and container paths that Gitleaks cannot inspect.
#
# Checks both the current tree (including untracked, non-ignored files) and
# every regular-file blob present in commits in the supplied base..head range,
# so archive content that is added, modified, or deleted within the range is
# still rejected.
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

for tool in git grep mktemp tr wc rm; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "check-archives: required tool not found: $tool" >&2
    exit 2
  fi
done

# Filename checks are backed by full-content checks so renamed, prefixed, and
# self-extracting containers cannot bypass the guard. Signatures are matched at
# any offset. NUL bytes anywhere mark binary content that Gitleaks cannot
# inspect as text, including tar and ISO9660 images.
container_patterns=(
  $'\x1f\x8b'                            # gzip
  $'\x50\x4b\x03\x04'                    # ZIP local file header
  $'\x50\x4b\x05\x06'                    # ZIP end of central directory
  $'\x50\x4b\x07\x08'                    # ZIP spanning marker
  $'\x50\x4b\x01\x02'                    # ZIP central directory
  $'\x25\x50\x44\x46\x2d'                # PDF
  $'\x42\x5a\x68'                        # bzip2
  $'\xfd\x37\x7a\x58\x5a'                # xz
  $'\x37\x7a\xbc\xaf\x27\x1c'          # 7-Zip
  $'\x52\x61\x72\x21\x1a\x07'            # RAR
  $'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'  # OLE/Office
  $'\x89\x50\x4e\x47'                    # PNG
  $'\xff\xd8\xff'                        # JPEG
  $'\x47\x49\x46\x38\x37\x61'            # GIF 87a
  $'\x47\x49\x46\x38\x39\x61'            # GIF 89a
  $'\x77\x4f\x46\x46'                    # WOFF
  $'\x77\x4f\x46\x32'                    # WOFF2
  $'\x4f\x54\x54\x4f'                    # OpenType
  $'\xed\xab\xee\xdb'                    # RPM
  $'\x21\x3c\x61\x72\x63\x68\x3e'      # ar archive
  $'\x28\xb5\x2f\xfd'                    # zstd
  $'\x04\x22\x4d\x18'                    # lz4
  $'\x4d\x53\x43\x46'                    # Microsoft cabinet
  $'\x7f\x45\x4c\x46'                    # ELF
)
container_grep_args=()
for pattern in "${container_patterns[@]}"; do
  container_grep_args+=(-e "$pattern")
done

has_container_signature() {
  LC_ALL=C grep -aF "${container_grep_args[@]}" -- "$1" >/dev/null 2>&1
}

has_nul_content() {
  local file="$1"
  local total stripped
  total="$(wc -c < "$file" | tr -d '[:space:]')"
  stripped="$(LC_ALL=C tr -d '\000' < "$file" | wc -c | tr -d '[:space:]')"
  [ "$total" -ne "$stripped" ]
}

has_file_container_content() {
  has_container_signature "$1" || has_nul_content "$1"
}

has_blob_container_content() {
  git cat-file -e "$1" 2>/dev/null || return 1
  local blob_file
  blob_file="$(mktemp)" || return 1
  if ! git cat-file blob "$1" > "$blob_file" 2>/dev/null; then
    rm -f "$blob_file"
    return 1
  fi
  if has_container_signature "$blob_file" || has_nul_content "$blob_file"; then
    rm -f "$blob_file"
    return 0
  fi
  rm -f "$blob_file"
  return 1
}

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

content_current="$(
  while IFS= read -r -d '' file; do
    if [ -f "$file" ] && [ ! -L "$file" ]; then
      if has_file_container_content "$file"; then
        printf '%s\n' "$file"
      fi
    fi
  done < <(git ls-files -co --exclude-standard -z)
)"

scan_history_blob_content() {
  local commits
  if [ "$#" -gt 0 ]; then
    commits="$(git rev-list "$@")" || return 1
  else
    commits="$(git rev-list --all)" || return 1
  fi

  local commit
  {
    for commit in $commits; do
      git ls-tree -r --full-tree "$commit"
    done
  } | while read -r mode type object file; do
      case "$mode" in
        100644|100755) ;;
        *) continue ;;
      esac
      [ "$type" = "blob" ] || continue
      printf '%s\t%s\n' "$object" "$file"
    done | sort -u -t "$(printf '\t')" -k1,1 | while IFS="$(printf '\t')" read -r object file; do
      if has_blob_container_content "$object"; then
        printf '%s\n' "$file"
      fi
    done
}

if [ -n "$range" ]; then
  content_added="$(scan_history_blob_content "$range")"
else
  content_added="$(scan_history_blob_content)"
fi

content_violations="$(printf '%s\n%s\n' "$content_current" "$content_added" | sed '/^$/d' | sort -u)"
if [ -n "$content_violations" ]; then
  printf 'Archive/container content is not allowed, regardless of filename. Extract approved text content instead.\n%s\n' "$content_violations" >&2
  exit 1
fi

echo "No archive/container paths found."
