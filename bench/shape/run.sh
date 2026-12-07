#!/usr/bin/env bash
# bench/shape/run.sh -- shape-SET A/B of the two shape-writing doors of Arena.js: the `Arena` constructor and
# `ixInstall` (M-101). Did the map events of those two functions change between two builds?
#
#   bench/shape/run.sh [--control] [--runs N] [--out DIR] BEFORE_ARENA_JS [AFTER_ARENA_JS]
#
# BEFORE_ARENA_JS  a FROZEN copy (e.g. .handoff/archive/1.13.0/frozen/C-1a5687e/Arena.js). Refused (exit 2) when it
#                  is the live ./Arena.js (same device:inode, also through a symlink) or a git-tracked file.
# AFTER_ARENA_JS   default: the live ./Arena.js.
# --control        must-fail control (M-108, the M-97 form): the SAME build (AFTER) is staged on both sides and the
#                  after-side staged copy gets ONE inserted line (the mutation, below). BEFORE is still required
#                  and checked, but not traced. Prints CONTROL OK and exits 0 (M-95) only when the tool exits 1
#                  with VERDICT DIFF, the ixInstall line is the only DIFF line and the Arena line says SAME;
#                  anything else prints CONTROL FAILED and exits 2.
# --runs N         node runs per side (default 3; run 1 vs runs 2..N is the tool's null control). Not checked
#                  here: the tool validates it (an integer in 2..20, else its exit 2, after DIR/stage exists).
# --out DIR        artifact dir (default: a new mktemp -d $TMPDIR/arena-shape-XXXXXX). Refused when DIR/diff,
#                  DIR/tool.out or DIR/stage already exists: a rerun needs a fresh --out (lite-utils 1.4.1 refuses
#                  a non-empty raw dir, and this runner would overwrite DIR/tool.out and DIR/stage first).
#
# Both sides run ONE workload file (bench/shape/workload.mjs) through shape-diff.sh (driver mode) of the
# exact-pinned devDependency @zakkster/lite-utils 1.4.1 (M-73), located by `node test/tools/lite-utils-run.mjs
# --path shape-diff.sh` (a missing, misnamed or non-1.4.1 copy exits 2). Each side is STAGED: DIR/stage/<side>/
# holds Arena.js (a copy of that side's build, cmp-checked), workload.mjs (cmp-checked) and a three-line
# driver.mjs, so both traces name the script `Arena.js`. Before tracing, both drivers must print the same workload
# sink, else exit 2 (behaviour changed: not a shape comparison). The tool runs with
#   --fn Arena,ixInstall --include-transitions
# and compares, per name, the multiset of shape records of run 1, before vs after. No count is fixed in this file:
# every site count it prints is the tool's own output.
#
# Workload: the six arena kinds of the mixed-call-site bench (bench/f2/mixed-child.mjs:52-57), two passes:
#   plain, ix0 (word-0 indexed), ixHi (Hi-only indexed), ixBoth, checked, checkedIx
# Per arena one spawn / setFlags / hasFlags / clearFlags (+ the Hi twins where registerFlagsHi ran) / despawn.
# Left out on purpose: registerTag, registerComponent, joinN, reserve and any Array push in the workload (their
# array elements-kind lines are not this lane's question). Not covered by this lane: the SparseSet shapes, the
# joinN scratch arrays, and engines other than the node that runs it (a pointer-compressed V8 may build another
# lattice).
#
# What a verdict means (shape-diff reads MAP events -- transitions, descriptor replacements, field
# generalizations, elements-kind moves -- not inline-cache states: a call site shared between arena kinds is
# invisible to it, M-101; the cost of such a site stays a REPORTED timing number of bench/f2/mixed-site.mjs).
# The tool keeps ONE record per SITE (function, class, key): hit counts, and WHICH arena kinds reach a site, are
# not compared (M-112):
#   SAME        means: the map-event SITE multisets attributed to `Arena` and `ixInstall` (one record per site:
#               function, class, key) are identical before vs after, and so is the tool's unattributed /
#               non-target instability multiset.
#               does NOT mean: a shared call site is cheap; inline-cache states are equal; there are six maps;
#               the shape set / the set of arena kinds is unchanged. A site shared by several kinds stays one
#               record: a change in WHICH kinds reach an existing site is invisible here. Observed 2026-12-07
#               (node v26.8.2, 2 of 2 invocations, REPORTED): the mutant `if (!c) a.despawn = ixDespawn;` (last
#               line of ixInstall, build 2725134 / 09e4ffed) read exit 0, VERDICT SAME, although checkedIx went
#               43 -> 42 own keys (= checked) and the bench/f2/mixed-child.mjs --config MEGA census 6 -> 5 maps.
#               That question is gated DETERMINISTICALLY by the own-key rows of test/ctor-options.test.js
#               (M-102: A1 checkedIx and A2 census fail on that mutant). For "the shape set the mixed-site
#               numbers were measured on", SAME here and green M-102 rows are needed TOGETHER.
#   DIFF        means: a NEW or MISSING map-event site at one of the two doors (a field added, an install line
#               added or removed, a new generalization). The mixed-site row is stale: re-run
#               bench/f2/mixed-site.mjs. A condition that only narrows WHICH kinds reach an existing site is
#               not one: it reads SAME (above). Another install ORDER is not reliably one either. Observed
#               2026-12-07 (node v26.8.2, build 2725134 / 09e4ffed, REPORTED): swapping the setFlags /
#               clearFlags installs read DIFF, attributed to `Arena`, not `ixInstall` (57 -> 59 sites, 1 of 1:
#               the checked constructor installs the same two keys); swapping the setFlagsHi / clearFlagsHi
#               installs read exit 0, VERDICT SAME (2 of 2), although the own-key order of ixHi and ixBoth
#               changed. Own-key ORDER is gated by the M-102 rows (A1 ixHi and ixBoth fail on that swap).
#               does NOT mean: slower.
#   NO-VERDICT  means: nothing is known -- a failed null control, no execution evidence, or instability that
#               changed outside the two names (the tool's line names its owner, e.g. `user:<fn>`). The step is
#               PENDING; it is never re-run to get a 0.
#               does NOT mean: SAME.
#
# Control mutation (M-108): in the after-side staged copy, the line
#       if (hi) a._ixHiSeen = true;
# is inserted right after the line `function ixInstall(a, hi) {`, which must match exactly once (else exit 2).
# It adds one own field on the Hi install path and keeps the workload sink.
# Development probe of 2026-12-07 (node v26.8.2, darwin arm64, lite-utils 1.4.1, --runs 3 per invocation, a
# PRELIMINARY host: load1 2.55-3.65; the workload of this lane on throwaway staging, frozen build 2725134 /
# 09e4ffed; REPORTED, not a gate):
#   - A/A null, 10 invocations: 10 of 10 ended exit 0, VERDICT SAME.
#   - control, 3 invocations: 3 of 3 ended exit 1, VERDICT DIFF, `Arena` SAME and ixInstall the only DIFF line,
#     with "before=0 after=1  ixInstall  MAP_TRANSITION  _ixHiSeen".
#   - the same control pair WITHOUT --include-transitions, 1 invocation: exit 0, VERDICT SAME. The control has
#     teeth only with the flag (the tool's default mode reports normal transitions and keeps them out of the
#     verdict), which is why this runner always passes it.
#   - six per-kind loops vs one shared loop on one build (the call-site question), 3 + 3 invocations with and
#     without the flag: 6 of 6 VERDICT SAME. A shared call site does not move this verdict.
# On another node version this is expected to need a new probe: a control that reads CONTROL FAILED (exit 2)
# voids the lane (LEDGER law 6), not the build.
#
# Exit: 0 SAME, 1 DIFF, 2 NO-VERDICT (or a refused input, or a tool exit code that does not match the tool's last
# stdout line `VERDICT <word>`). --control: 0 CONTROL OK, 2 otherwise. -h: 0. Every exit that is not one of these
# planned ones becomes 2 (an unplanned exit 0 or 1 included), and a reused --out is refused before anything is
# written (see --out). A refusal prints its reason and `VERDICT NO-VERDICT` on stderr and nothing on stdout.
# Prints: before / after path + sha256/8, node version, load, lite-utils version + tool sha256/8, the workload
# sha256/8, the sink, the tool arguments, the artifacts dir, then the tool report (also DIR/tool.out and
# DIR/diff/report.txt; raw traces in DIR/diff/raw). Once the tool has been started the last stdout line is
# `VERDICT <word>` (--control: `CONTROL OK ...` or `CONTROL FAILED ...`).
#
# Tier: REPORTED only (LEDGER law 7: no statistical host; lite-utils rates a user-driver verdict REPORTED).
# Evidence, never a gate, never in npm test / verify. Run it under the host quiet lock:
#   node ~/.claude/hooks/quiet-lock.mjs run "lite-arena shape" -- bench/shape/run.sh BEFORE.js
#
# MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>

set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

die() { printf 'shape/run.sh: %s\nVERDICT NO-VERDICT\n' "$1" >&2; exit 2; }
# Fail closed: every exit that is not a planned one (FINAL set: -h, a verdict) becomes 2 NO-VERDICT, never 0 or 1
# (a command failing under set -e; bash 3.2 can leave a set -u abort with status 0). die() exits 2 and stays silent.
FINAL=""
on_exit() {   # $1 = the exit status
  [[ -z $FINAL ]] || return 0
  [[ $1 -eq 2 ]] || printf 'shape/run.sh: unexpected failure (exit %s)\nVERDICT NO-VERDICT\n' "$1" >&2
  exit 2
}
trap 'on_exit $?' EXIT
# realpath (symlinks resolved): a symlink to the live or a tracked file must not pass the frozen-BEFORE checks
abspath() { node -e 'process.stdout.write(require("fs").realpathSync(process.argv[1]))' "$1"; }
devino() { if stat -f '%d:%i' "$1" >/dev/null 2>&1; then stat -f '%d:%i' "$1"; else stat -c '%d:%i' "$1"; fi; }
sha8() { shasum -a 256 "$1" | cut -c1-8; }

CONTROL=0; RUNS=3; OUT=""; POS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --control) CONTROL=1; shift ;;
    --runs) [[ $# -ge 2 ]] || die "--runs needs a value"; RUNS="$2"; shift 2 ;;
    --out) [[ $# -ge 2 ]] || die "--out needs a value"; OUT="$2"; shift 2 ;;
    -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; FINAL=1; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) POS+=("$1"); shift ;;
  esac
done

# ---- lane (M-101): the two shape-writing doors; the control mutates the second one (M-108)
WL_REL="bench/shape/workload.mjs"
WL="$ROOT/$WL_REL"
FNS="Arena,ixInstall"
CTL_FN="ixInstall"
CTL_HEAD='function ixInstall(a, hi) {'
CTL_LINE='    if (hi) a._ixHiSeen = true;'

# ---- refusals, in this order; nothing is created before the last one passes
[[ ${#POS[@]} -ge 1 && ${#POS[@]} -le 2 ]] || die "need BEFORE_ARENA_JS [AFTER_ARENA_JS] (see --help)"
# The tool: shape-diff.sh of the exact-pinned devDependency @zakkster/lite-utils (M-73), located by the wrapper's
# fail-closed lookup (node_modules/@zakkster/lite-utils only; name and exact version checked; its why is on stderr).
TOOL="$(node "$ROOT/test/tools/lite-utils-run.mjs" --path shape-diff.sh)" \
  || die "cannot locate lite-utils shape-diff.sh (see above)"
[[ -f "$TOOL" ]] || die "lite-utils shape-diff.sh is not a file: $TOOL"
TOOL_VER="$(node -p 'require(process.argv[1]).version' "$(dirname "$TOOL")/package.json")" \
  || die "cannot read the lite-utils version"

BEFORE="${POS[0]}"; AFTER="${POS[1]:-$ROOT/Arena.js}"
[[ -f "$BEFORE" ]] || die "no such file: $BEFORE"
[[ -f "$AFTER" ]] || die "no such file: $AFTER"
BEFORE="$(abspath "$BEFORE")" || die "cannot resolve $BEFORE"
AFTER="$(abspath "$AFTER")" || die "cannot resolve $AFTER"

# Fail closed: the before build must be frozen, never the live main file or a tracked file.
[[ "$(devino "$BEFORE")" != "$(devino "$ROOT/Arena.js")" ]] || die "BEFORE is the live Arena.js; freeze a copy first"
if git -C "$(dirname "$BEFORE")" ls-files --error-unmatch "$BEFORE" >/dev/null 2>&1; then
  die "BEFORE is git-tracked ($BEFORE); freeze a copy outside the tracked tree"
fi
[[ -f "$WL" ]] || die "workload not found: $WL"
if [[ -n "$OUT" ]]; then
  [[ ! -e "$OUT/diff" && ! -e "$OUT/tool.out" && ! -e "$OUT/stage" ]] \
    || die "--out $OUT already holds a run (diff, tool.out or stage); give a fresh DIR"
fi

if [[ -z "$OUT" ]]; then OUT="$(mktemp -d "${TMPDIR:-/tmp}/arena-shape-XXXXXX")" || die "mktemp failed"; fi
mkdir -p "$OUT" || die "cannot create $OUT"
OUT="$(cd "$OUT" && pwd -P)"

# ---- stage: both sides see the script paths Arena.js and workload.mjs. A frozen build is read-only and cp keeps
# the mode, so each staged Arena.js is made writable (the control rewrites the after-side copy).
stage() {   # side source-arena
  local d="$OUT/stage/$1"
  mkdir -p "$d" || die "cannot create $d"
  cp "$2" "$d/Arena.js" || die "cannot stage $2"
  chmod u+w "$d/Arena.js" || die "cannot make $d/Arena.js writable"
  cp "$WL" "$d/workload.mjs" || die "cannot stage $WL"
  printf '%s\n' 'import { Arena } from "./Arena.js";' 'import { run } from "./workload.mjs";' \
    'console.log("sink", run(Arena));' >"$d/driver.mjs"
  cmp -s "$2" "$d/Arena.js" || die "staged $1/Arena.js differs from its source $2"
  cmp -s "$WL" "$d/workload.mjs" || die "staged $1/workload.mjs differs from its source $WL"
}
# Control (M-108): both sides stage AFTER; the after-side copy then gets the mutation (after its cmp check above).
if [[ $CONTROL -eq 1 ]]; then
  stage before "$AFTER"
  stage after "$AFTER"
  node -e '
    const fs = require("fs");
    const [file, head, line] = process.argv.slice(1);
    const src = fs.readFileSync(file, "utf8");
    const n = src.split(head + "\n").length - 1;
    if (n !== 1) {
      console.error("shape/run.sh: control: the line `" + head + "` matches " + n + " times, want exactly 1");
      process.exit(1);
    }
    const at = src.indexOf(head + "\n") + head.length + 1;
    fs.writeFileSync(file, src.slice(0, at) + line + "\n" + src.slice(at));
  ' "$OUT/stage/after/Arena.js" "$CTL_HEAD" "$CTL_LINE" || die "control: could not build the mutated copy"
  [[ "$(grep -c -F -x -- "$CTL_LINE" "$OUT/stage/after/Arena.js")" == 1 ]] \
    || die "control: the mutated copy does not hold the inserted line exactly once"
  ! cmp -s "$AFTER" "$OUT/stage/after/Arena.js" || die "control: the mutated copy equals its source"
else
  stage before "$BEFORE"
  stage after "$AFTER"
fi
DRV_B="$OUT/stage/before/driver.mjs"; DRV_A="$OUT/stage/after/driver.mjs"

# ---- sink equality, before any trace: a behaviour change is not a shape comparison
SB="$(node "$DRV_B")" || die "before driver failed"
SA="$(node "$DRV_A")" || die "after driver failed"
[[ "$SA" =~ ^sink\ -?[0-9]+$ ]] || die "after driver printed no sink line ('$SA')"
[[ "$SB" == "$SA" ]] \
  || die "workload sink differs (before '$SB', after '$SA'): behaviour changed, not a shape comparison"

OTHERS="$(ps -Ao pcpu=,comm= | awk '{ p = $1 + 0; sub(/^ *[0-9.]+ +/, ""); sub(/.*\//, "");
  if ($0 == "node" && p >= 10) n++ } END { print n + 0 }')" || OTHERS="unknown (ps failed)"
printf 'shape/run.sh  %s  %s (sha256/8 %s)\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$WL_REL" "$(sha8 "$WL")"
if [[ $CONTROL -eq 1 ]]; then
  printf '              before %s (sha256/8 %s)  [checked, not traced]\n' "$BEFORE" "$(sha8 "$BEFORE")"
  printf '              after  %s (sha256/8 %s)  [CONTROL: staged on both sides]\n' "$AFTER" "$(sha8 "$AFTER")"
  printf '              control after-side copy (sha256/8 %s) = AFTER + `%s` after `%s`\n' \
    "$(sha8 "$OUT/stage/after/Arena.js")" "$CTL_LINE" "$CTL_HEAD"
else
  printf '              before %s (sha256/8 %s)\n' "$BEFORE" "$(sha8 "$BEFORE")"
  printf '              after  %s (sha256/8 %s)\n' "$AFTER" "$(sha8 "$AFTER")"
fi
printf '              node   %s\n' "$(node --version)"
printf '              load   %s (other node processes >= 10%% CPU: %s)\n' \
  "$(uptime | sed 's/.*load averages*: *//')" "$OTHERS"
printf '              lite-utils %s shape-diff.sh sha256/8 %s  %s\n' "$TOOL_VER" "$(sha8 "$TOOL")" "$TOOL"
printf '              %s\n' "$SA"
printf '              tool   --fn %s --include-transitions --runs %s\n' "$FNS" "$RUNS"
printf 'artifacts %s\n' "$OUT"

# ---- the tool: stdout to $OUT/tool.out, then printed; its exit code must match its last stdout line
set +e
bash "$TOOL" --fn "$FNS" --include-transitions --runs "$RUNS" --out "$OUT/diff" "$DRV_B" "$DRV_A" > "$OUT/tool.out"
RC=$?
set -e
cat "$OUT/tool.out"
LAST="$(tail -n 1 "$OUT/tool.out")"
case "$RC:$LAST" in
  "0:VERDICT SAME"|"1:VERDICT DIFF"|"2:VERDICT NO-VERDICT") ;;
  2:*) echo "shape/run.sh: the tool exited 2 before a verdict line (its reason is on stderr)"
       echo "VERDICT NO-VERDICT" ;;
  *) echo "shape/run.sh: tool exit $RC does not match its last stdout line '$LAST' (not a verdict)"
     echo "VERDICT NO-VERDICT"; RC=2 ;;
esac

if [[ $CONTROL -eq 1 ]]; then
  if [[ $RC -ne 1 ]]; then echo "CONTROL FAILED (expected DIFF = exit 1, got exit $RC)"; FINAL=1; exit 2; fi
  # the mutated name is the ONLY DIFF line; every other name of --fn (here: Arena) has a SAME line
  NFN="$(printf '%s\n' "$FNS" | tr ',' '\n' | wc -l | tr -d ' ')"
  GOT="$(awk -v want="$CTL_FN" '
    /^  [A-Za-z_$][A-Za-z0-9_$]*: DIFF -- / { d++; if ($1 == want ":") hit++ }
    /^  [A-Za-z_$][A-Za-z0-9_$]*: SAME -- / { s++ }
    END { printf "%d %d %d", d, hit, s }' "$OUT/tool.out")"
  if [[ "$GOT" == "1 1 $((NFN - 1))" ]]; then
    echo "CONTROL OK ($CTL_FN -> DIFF, $((NFN - 1)) other name(s) SAME)"; FINAL=1; exit 0
  fi
  echo "CONTROL FAILED (exit 1, but DIFF lines / DIFF on $CTL_FN / SAME lines = $GOT, want 1 1 $((NFN - 1)))"
  FINAL=1; exit 2
fi
FINAL=1
exit "$RC"
