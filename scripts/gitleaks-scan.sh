#!/usr/bin/env bash
# Central secret-scanning entry point for CI and local pre-publication checks.
#
# Gitleaks is pinned here and nowhere else. History scans run against a bare
# clone so a working-tree .gitleaksignore cannot suppress findings, and all
# output is redacted. Public mode also checks archives, candidate files,
# package-lock history under a non-allowlisted name, and the packed npm artifact.
set -euo pipefail

gitleaks_version="8.30.1"
gitleaks_sha256="551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb"
gitleaks_archive="gitleaks_${gitleaks_version}_linux_x64.tar.gz"
gitleaks_url="https://github.com/gitleaks/gitleaks/releases/download/v${gitleaks_version}/${gitleaks_archive}"

usage() {
  cat <<'EOF'
Usage:
  scripts/gitleaks-scan.sh history [--all | --base <commit> --head <commit>]
  scripts/gitleaks-scan.sh public [--all | --base <commit> --head <commit>]
  scripts/gitleaks-scan.sh full
  scripts/gitleaks-scan.sh install

Modes:
  history  Scan the selected Git range and package-lock.json patch history.
  public   Also check archives, candidate files, the renamed current lockfile,
           and the extracted npm tarball. With no explicit range, scans the
           unpushed range from the upstream, origin/main, or all history.
  full     Public mode over --full-history --all.
  install  Install the checksum-verified Gitleaks archive, then exit.

Environment:
  BASE_SHA / HEAD_SHA       Pull-request range (when both are supplied).
  BEFORE_SHA / AFTER_SHA    Push range (when BASE_SHA/HEAD_SHA are absent).
  GITLEAKS_CONFIG_PATH      Trusted Gitleaks configuration.
  GITLEAKS_IGNORE_PATH      Trusted .gitleaksignore (missing means empty).
  GITLEAKS_CACHE_DIR        Cache for the checksum-verified Gitleaks archive.
EOF
}

fail() {
  printf 'gitleaks-scan: %s\n' "$*" >&2
  exit 1
}

require_tools() {
  local tool
  for tool in "$@"; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      fail "required tool not found: $tool"
    fi
  done
}

mode="${1:-}"
case "$mode" in
  history|public|full|install)
    shift
    ;;
  -h|--help)
    usage
    exit 0
    ;;
  '')
    usage >&2
    exit 2
    ;;
  *)
    printf 'gitleaks-scan: unknown mode: %s\n' "$mode" >&2
    usage >&2
    exit 2
    ;;
esac

scan_all=false
cli_base=""
cli_head=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --all)
      scan_all=true
      shift
      ;;
    --base)
      [ "$#" -ge 2 ] || fail "--base requires a commit"
      cli_base="$2"
      shift 2
      ;;
    --head)
      [ "$#" -ge 2 ] || fail "--head requires a commit"
      cli_head="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'gitleaks-scan: unknown argument: %s\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [ "$mode" = "full" ]; then
  scan_all=true
  mode="public"
fi
if [ "$scan_all" = true ] && { [ -n "$cli_base" ] || [ -n "$cli_head" ]; }; then
  fail "--all cannot be combined with --base/--head"
fi
if { [ -n "$cli_base" ] && [ -z "$cli_head" ]; } || { [ -z "$cli_base" ] && [ -n "$cli_head" ]; }; then
  fail "--base and --head must be supplied together"
fi

require_tools git curl sha256sum tar mktemp find sort sed cat chmod mkdir rm mv cp realpath dirname cmp
if [ "$mode" = "public" ]; then
  require_tools npm
fi

case "$(uname -s)/$(uname -m)" in
  Linux/x86_64)
    ;;
  *)
    fail "the pinned Gitleaks scanner supports Linux x86_64 only; use CI or a Linux x86_64 container"
    ;;
esac

repo_root="$(git rev-parse --show-toplevel 2>/dev/null)" || fail "must run inside a Git work tree"
cd "$repo_root"
script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

cache_dir="${GITLEAKS_CACHE_DIR:-$repo_root/.cache/gitleaks}"
case "$cache_dir" in
  /*) ;;
  *) cache_dir="$repo_root/$cache_dir" ;;
esac
mkdir -p "$cache_dir" || fail "cannot create Gitleaks cache: $cache_dir"
archive_path="$cache_dir/$gitleaks_archive"

tmp_dir="$(mktemp -d "${TMPDIR:-/tmp}/gitleaks-scan.XXXXXX")" || fail "cannot create temporary directory"
trap 'rm -rf "$tmp_dir"' EXIT

verify_archive() {
  printf '%s  %s\n' "$gitleaks_sha256" "$1" | sha256sum -c - >/dev/null 2>&1
}

install_gitleaks() {
  local downloaded="$tmp_dir/$gitleaks_archive"
  if [ ! -f "$archive_path" ] || ! verify_archive "$archive_path"; then
    if ! curl -fsSL -o "$downloaded" "$gitleaks_url"; then
      fail "failed to download Gitleaks $gitleaks_version"
    fi
    if ! verify_archive "$downloaded"; then
      fail "Gitleaks archive checksum verification failed"
    fi
    if ! cp "$downloaded" "$archive_path"; then
      fail "failed to cache the verified Gitleaks archive"
    fi
  fi
  if ! verify_archive "$archive_path"; then
    fail "cached Gitleaks archive failed checksum verification"
  fi

  mkdir -p "$tmp_dir/gitleaks-bin"
  if ! tar -xzf "$archive_path" -C "$tmp_dir/gitleaks-bin" gitleaks; then
    fail "failed to extract Gitleaks"
  fi
  chmod +x "$tmp_dir/gitleaks-bin/gitleaks"
  gitleaks_bin="$tmp_dir/gitleaks-bin/gitleaks"
  [ -x "$gitleaks_bin" ] || fail "Gitleaks binary is missing after extraction"
  local installed_version
  installed_version="$("$gitleaks_bin" version 2>/dev/null)" || fail "Gitleaks binary cannot run"
  [ "$installed_version" = "$gitleaks_version" ] || fail "unexpected Gitleaks version: $installed_version"
}

install_gitleaks

if [ "$mode" = "install" ]; then
  printf 'gitleaks-scan: Gitleaks %s is installed and checksum-verified\n' "$gitleaks_version"
  exit 0
fi

# Always pass an explicit config and ignore file. Directory scans run inside
# fixed staging roots, and history scans use a bare clone, so the PR's own
# .gitleaks.toml and .gitleaksignore cannot change the rules or suppressions.
if [ "${GITLEAKS_CONFIG_PATH+x}" = x ]; then
  [ -n "$GITLEAKS_CONFIG_PATH" ] || fail "GITLEAKS_CONFIG_PATH is empty"
  [ -f "$GITLEAKS_CONFIG_PATH" ] || fail "trusted Gitleaks config not found: $GITLEAKS_CONFIG_PATH"
  config_path="$(realpath "$GITLEAKS_CONFIG_PATH")"
elif [ -f "$repo_root/.gitleaks.toml" ]; then
  config_path="$repo_root/.gitleaks.toml"
else
  config_path="$tmp_dir/default-gitleaks.toml"
  cat > "$config_path" <<'EOF'
[extend]
useDefault = true
EOF
fi

: > "$tmp_dir/empty-gitleaksignore"
ignore_path="$tmp_dir/empty-gitleaksignore"
if [ "${GITLEAKS_IGNORE_PATH+x}" = x ]; then
  if [ -n "$GITLEAKS_IGNORE_PATH" ] && [ -f "$GITLEAKS_IGNORE_PATH" ]; then
    ignore_path="$(realpath "$GITLEAKS_IGNORE_PATH")"
  elif [ -n "$GITLEAKS_IGNORE_PATH" ]; then
    printf 'gitleaks-scan: trusted ignore file not found; using an empty ignore file: %s\n' "$GITLEAKS_IGNORE_PATH" >&2
  fi
elif [ -f "$repo_root/.gitleaksignore" ]; then
  ignore_path="$repo_root/.gitleaksignore"
fi

# Gitleaks resolves [extend] paths from the scan working directory, so stage
# the policy and its pinned base config together in every scan root.
config_source_dir="$(dirname "$config_path")"
cp "$config_path" "$tmp_dir/.gitleaks.toml"
config_path="$tmp_dir/.gitleaks.toml"
if [ -f "$config_source_dir/.gitleaks-base.toml" ]; then
  cp "$config_source_dir/.gitleaks-base.toml" "$tmp_dir/.gitleaks-base.toml"
fi

scan_args=(
  --no-banner
  --no-color
  --redact
  --config "$config_path"
  --gitleaks-ignore-path "$ignore_path"
  --ignore-gitleaks-allow
)

range_all=false
range_base=""
range_head=""
range_spec=""
range_count=0

use_full_history() {
  range_all=true
  range_base=""
  range_head=""
  range_spec="--full-history --all --diff-merges=remerge"
}

resolve_commit() {
  git rev-parse --verify --quiet --end-of-options "$1^{commit}" 2>/dev/null
}

is_zero_sha() {
  [ "$1" = "0000000000000000000000000000000000000000" ]
}

set_range() {
  local base="$1"
  local head="$2"
  local head_commit base_commit

  if [ -z "$head" ] || is_zero_sha "$head"; then
    use_full_history
    return
  fi
  head_commit="$(resolve_commit "$head")" || fail "invalid head revision: $head"

  if [ -z "$base" ] || is_zero_sha "$base"; then
    use_full_history
    return
  fi
  if ! base_commit="$(resolve_commit "$base")"; then
    printf 'gitleaks-scan: base revision %s is unavailable; falling back to full history\n' "$base" >&2
    use_full_history
    return
  fi

  range_all=false
  range_base="$base_commit"
  range_head="$head_commit"
  range_spec="--diff-merges=remerge ${range_base}..${range_head}"
}

resolve_range() {
  if [ "$scan_all" = true ]; then
    use_full_history
    return
  fi

  if [ -n "$cli_base" ] || [ -n "$cli_head" ]; then
    set_range "$cli_base" "$cli_head"
    return
  fi

  if [ -n "${BASE_SHA:-}${HEAD_SHA:-}" ]; then
    set_range "${BASE_SHA:-}" "${HEAD_SHA:-}"
    return
  fi

  if [ -n "${BEFORE_SHA:-}${AFTER_SHA:-}" ]; then
    set_range "${BEFORE_SHA:-}" "${AFTER_SHA:-}"
    return
  fi

  if [ "$mode" = "public" ]; then
    local upstream base head_commit
    if upstream="$(resolve_commit '@{upstream}')"; then
      head_commit="$(resolve_commit HEAD)" || fail "cannot resolve HEAD"
      set_range "$upstream" "$head_commit"
      return
    fi
    if base="$(resolve_commit 'origin/main')"; then
      head_commit="$(resolve_commit HEAD)" || fail "cannot resolve HEAD"
      set_range "$base" "$head_commit"
      return
    fi
    printf 'gitleaks-scan: no upstream or origin/main; scanning all history\n' >&2
    use_full_history
    return
  fi

  use_full_history
}

resolve_range
if [ "$range_all" = true ]; then
  range_count="$(git rev-list --count --all 2>/dev/null)" || fail "cannot count full-history commits"
  [ "$range_count" -gt 0 ] 2>/dev/null || fail "full-history range contains no commits"
  printf 'gitleaks-scan: full history selected\n'
else
  range_count="$(git rev-list --count "${range_base}..${range_head}" 2>/dev/null)" || fail "cannot count range commits"
  if [ "$range_count" -eq 0 ]; then
    if ! git merge-base --is-ancestor "$range_head" "$range_base" 2>/dev/null; then
      fail "range ${range_base}..${range_head} resolved to no commits"
    fi
    printf 'gitleaks-scan: range %s..%s contains no new commits\n' "$range_base" "$range_head"
  else
    printf 'gitleaks-scan: range %s..%s, %s commit(s)\n' "$range_base" "$range_head" "$range_count"
  fi
fi

check_pinned_policy_history() {
  local trusted_policy="$tmp_dir/.gitleaks-base.toml"
  if [ ! -f "$trusted_policy" ]; then
    return 0
  fi

  # A pull-request range must not rewrite the pinned policy. Other ranges use
  # the candidate working-tree comparison in scan_public_tree, so legitimate
  # policy updates are not compared against newer trusted history.
  if [ "$range_all" = true ]; then
    return 0
  fi
  if [ -z "$cli_base$cli_head" ] && { [ -z "${BASE_SHA:-}" ] || [ -z "${HEAD_SHA:-}" ]; }; then
    return 0
  fi

  local commits commit
  commits="$(git rev-list "${range_base}..${range_head}" 2>/dev/null)" \
    || fail "cannot enumerate pinned-policy history"

  local base_has_policy=false
  if git cat-file -e "${range_base}:.gitleaks-base.toml" 2>/dev/null; then
    base_has_policy=true
  fi

  for commit in $commits; do
    if git cat-file -e "${commit}:.gitleaks-base.toml" 2>/dev/null; then
      if ! git cat-file blob "${commit}:.gitleaks-base.toml" 2>/dev/null \
        | cmp -s - "$trusted_policy"; then
        fail "commit ${commit} contains a .gitleaks-base.toml that differs from the trusted pinned ruleset"
      fi
    elif [ "$base_has_policy" = true ]; then
      fail "commit ${commit} removes or renames .gitleaks-base.toml from the trusted pinned ruleset"
    fi
  done
}

scan_git_history() {
  local scan_repo="$tmp_dir/scan.git"
  git clone -q --mirror "$repo_root" "$scan_repo" || fail "cannot create mirrored scan repository"

  # Expose the source object database read-only so a supplied commit that is
  # no longer reachable from a ref can still be range-checked and scanned.
  local common_dir source_objects
  common_dir="$(git rev-parse --git-common-dir)" || fail "cannot locate Git object database"
  source_objects="$(realpath "$common_dir/objects")"
  mkdir -p "$scan_repo/objects/info"
  printf '%s\n' "$source_objects" > "$scan_repo/objects/info/alternates"

  local scan_count
  if [ "$range_all" = true ]; then
    scan_count="$(git --git-dir="$scan_repo" rev-list --count --all 2>/dev/null)" || fail "cannot count mirrored commits"
  else
    scan_count="$(git --git-dir="$scan_repo" rev-list --count "${range_base}..${range_head}" 2>/dev/null)" || fail "cannot count mirrored range commits"
  fi
  printf 'gitleaks-scan: scanning %s commit(s) from the mirrored repository\n' "$scan_count"

  (
    cd "$tmp_dir"
    "$gitleaks_bin" git "$scan_repo" "${scan_args[@]}" --log-opts="$range_spec"
  ) || fail "Gitleaks history scan failed"
}

scan_lockfile_history() {
  local patch_file="$tmp_dir/package-lock.patch"
  if [ "$range_all" = true ]; then
    git log --all --full-history --no-renames --diff-merges=remerge --text --no-textconv --format= --patch -- package-lock.json > "$patch_file" \
      || fail "cannot read package-lock.json history"
  else
    git log --no-renames --diff-merges=remerge --text --no-textconv --format= --patch "${range_base}..${range_head}" -- package-lock.json > "$patch_file" \
      || fail "cannot read package-lock.json history"
  fi

  if [ -s "$patch_file" ]; then
    (
      cd "$tmp_dir"
      "$gitleaks_bin" stdin "${scan_args[@]}" < "$patch_file"
    ) || fail "Gitleaks package-lock.json history scan failed"
  else
    printf 'gitleaks-scan: no package-lock.json changes in range\n'
  fi
}

scan_archive_paths() {
  if [ "$range_all" = true ]; then
    bash "$script_dir/check-archives.sh" --all
  else
    bash "$script_dir/check-archives.sh" "$range_base" "$range_head"
  fi
}

scan_public_tree() {
  local stage_dir="$tmp_dir/staging"
  local package_dir="$tmp_dir/package"
  mkdir -p "$stage_dir" "$package_dir"

  # The trusted pull_request_target scanner must not accept a candidate policy
  # that differs from the pinned copy. Compare before staging overwrites it.
  if [ -f "$tmp_dir/.gitleaks-base.toml" ]; then
    if [ ! -f .gitleaks-base.toml ]; then
      fail "candidate .gitleaks-base.toml is missing; the pinned policy is required"
    fi
    if ! cmp -s .gitleaks-base.toml "$tmp_dir/.gitleaks-base.toml"; then
      fail "candidate .gitleaks-base.toml differs from the trusted pinned ruleset"
    fi
  fi

  local candidate_list="$tmp_dir/candidates.z"
  local existing_list="$tmp_dir/existing-candidates.z"
  local file
  {
    git ls-files -co --exclude-standard -z
    if [ -f .env.example ]; then
      printf '.env.example\0'
    fi
  } | sort -zu > "$candidate_list" || fail "cannot enumerate candidate files"

  while IFS= read -r -d '' file; do
    if [ "$file" = ".gitleaksignore" ]; then
      continue
    fi
    if [ -e "$file" ] || [ -L "$file" ]; then
      printf '%s\0' "$file"
    fi
  done < "$candidate_list" > "$existing_list"

  if [ -s "$existing_list" ]; then
    if ! tar --null --files-from="$existing_list" -cf - | tar -xf - -C "$stage_dir"; then
      fail "cannot stage candidate files"
    fi
  fi
  find "$stage_dir" -name .gitleaksignore -exec rm -rf -- {} +

  if [ -f package-lock.json ]; then
    cp package-lock.json "$stage_dir/package-lock.scan.json"
  fi
  cp "$tmp_dir/.gitleaks.toml" "$stage_dir/.gitleaks.toml"
  if [ -f "$tmp_dir/.gitleaks-base.toml" ]; then
    cp "$tmp_dir/.gitleaks-base.toml" "$stage_dir/.gitleaks-base.toml"
  fi

  (
    cd "$stage_dir"
    "$gitleaks_bin" dir "${scan_args[@]}" .
  ) || fail "Gitleaks candidate-file scan failed"

  npm pack --ignore-scripts --pack-destination "$tmp_dir" >/dev/null \
    || fail "npm pack failed"
  local tarball
  tarball="$(find "$tmp_dir" -maxdepth 1 -type f -name '*.tgz' -print -quit)"
  [ -n "$tarball" ] || fail "npm pack produced no tarball"
  tar -xzf "$tarball" -C "$package_dir" || fail "cannot extract npm tarball"
  find "$package_dir" -name .gitleaksignore -exec rm -rf -- {} +
  cp "$tmp_dir/.gitleaks.toml" "$package_dir/.gitleaks.toml"
  if [ -f "$tmp_dir/.gitleaks-base.toml" ]; then
    cp "$tmp_dir/.gitleaks-base.toml" "$package_dir/.gitleaks-base.toml"
  fi

  (
    cd "$package_dir"
    "$gitleaks_bin" dir "${scan_args[@]}" .
  ) || fail "Gitleaks npm-tarball scan failed"
}

if [ "$mode" = "public" ]; then
  scan_archive_paths
fi

check_pinned_policy_history
scan_git_history
scan_lockfile_history
if [ "$mode" = "public" ]; then
  scan_public_tree
fi

printf 'gitleaks-scan: %s scan passed\n' "$mode"
