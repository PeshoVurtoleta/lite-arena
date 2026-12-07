#!/usr/bin/env bash
# bench/deopt/run.sh -- deoptimization A/B of the Arena.js hot methods and their workload callers (M-74, M-91).
#
#   bench/deopt/run.sh [--indexed] [--control] [--runs N] [--out DIR] BEFORE_ARENA_JS [AFTER_ARENA_JS]
#
# BEFORE_ARENA_JS  a FROZEN copy (e.g. .handoff/archive/1.13.0/frozen/C-1a5687e/Arena.js). Refused (exit 2) when it
#                  is the live ./Arena.js (same device:inode, also through a symlink) or a git-tracked file.
# AFTER_ARENA_JS   default: the live ./Arena.js.
# --indexed        the indexed-flag lane (workload and names below). Default: the plain lane.
# --control        must-fail control (M-97): the SAME build (AFTER) is traced on both sides; driver-after is
#                  driver-before plus ONE appended line that prints nothing (the provocation, below). BEFORE is
#                  still required and checked, but not traced. Prints CONTROL OK and exits 0 (M-95) only when the
#                  tool exits 1 with VERDICT DIFF, the provoked name's line says DIFF and every other name's line
#                  says SAME; anything else prints CONTROL FAILED and exits 2.
# --runs N         node runs per side (default 3; run 1 vs runs 2..N is the tool's null control). Not checked
#                  here: the tool validates it (an integer in 2..20, else its exit 2, after DIR/drivers exists).
# --out DIR        artifact dir (default: a new mktemp -d $TMPDIR/arena-deopt-XXXXXX). Refused when DIR/diff or
#                  DIR/tool.out already exists: a rerun needs a fresh --out (lite-utils 1.4.1 refuses a reused raw
#                  dir, and this runner would overwrite DIR/tool.out first).
#
# Both sides run ONE workload file (copied into DIR/drivers and cmp-checked) through deopt-diff.sh (driver mode) of
# the exact-pinned devDependency @zakkster/lite-utils 1.4.1 (M-73), located by `node test/tools/lite-utils-run.mjs
# --path deopt-diff.sh` (a missing, misnamed or non-1.4.1 copy exits 2). Before tracing, both drivers must print the
# same workload sink, else exit 2 (behaviour changed: not a deopt comparison). Per name the tool compares the
# multiset of deopt records (code tier, kind, reason) of run 1, before vs after. A deopt is recorded under the
# OUTERMOST optimized function, so each lane lists its workload's caller functions next to the M-91 targets.
#
# Lanes (M-91):
#   default    bench/inline/workload.mjs
#              targets  despawn, joinN, isAlive, spawn, setFlags, hasFlags, clearFlags, add, has, remove, idx
#              callers  spawnAll, query, pairs, churn
#              entry    run  (not judged in this lane: M-105, below)
#   --indexed  bench/f2/inline-indexed/workload.mjs
#              targets  ixSetFlags, ixClearFlags, ixSetFlagsHi, ixClearFlagsHi, ixDespawn, ixSet, ixUnset,
#                       ixWordFrom, nextFlagged, nextFlaggedHi, flagCount, flagCountHi, firstFlagged,
#                       firstFlaggedHi, joinN, pickFlagDriver  (the 16 names of bench/f2/inline-indexed/run.sh)
#              callers  spawnAll, mark, walk, walkHi, firsts, counts, query, toggle, churn
#              entry    run  (in --fn in this lane: M-105, below)
# Not judged (M-98): a target with no optimized code object of its own in a lane is left out of --fn there and
# printed as
#   <fn>: not judged (no own optimized code in this lane: inlined, see caller rows)
# The lists are fixed below (NOT_JUDGED), not detected at run time; a caller row is expected to carry those deopts.
#   default    joinN, hasFlags, clearFlags   (so --fn = 8 targets + 4 callers = 12 names)
#   --indexed  none                          (so --fn = 16 targets + 9 callers + run = 26 names)
# Source: probe 0b of 2026-12-06 (the tool once per lane on 1a5687e / 0c9eaea6 vs e3cc0bc / 09e4ffed, --runs 3,
# node v26.8.2, load1 2.6-2.9 = PRELIMINARY host): on both builds those three had "no optimized compile ... in run
# 1" (no E, no D record) and every other name, each caller included, had at least one optimized compile; no null
# control line; at most one sfi per listed name in each run-1 trace.
# Workload entry `run` (M-105): in --fn in the --indexed lane only. There it calls flagCount / flagCountHi itself
# and has optimized code of its own, so a deopt can be recorded under it. In the default lane it is left out of --fn
# (the tool is expected to read NO-VERDICT there: no optimized compile) and printed as
#   run: not judged (no optimized compile in this lane)
# Source: the raw traces of probe 0b-r1 (3 runs per side, node v26.8.2, a development run on a PRELIMINARY host;
# `run` was not in that probe's --fn). --indexed, every run, both builds: one `(target MAGLEV) OSR` compile of `run`
# and one `deopt-eager (Insufficient type feedback for generic keyed access)` record under it. Default lane, every
# run, both builds: no optimized compile of `run`.
#
# Control provocation (P-MAP): one call of a public target on a `class extends Arena {}` instance.
#   default    new (class extends Arena {})(8).isAlive(0);
#   --indexed  flagCount(F.a) on such an instance, after the workload's own registerFlags(..., { indexed })
# Probe 0e of 2026-12-06 (3 invocations per lane, --runs 3 each, node v26.8.2, load1 3.8-5.2 = PRELIMINARY host):
# 3 of 3 per lane ended exit 1, VERDICT DIFF, the provoked name the only DIFF line with
# "before=0 after=1  [<fn>@MAGLEV] deopt-eager (wrong map)". On another node version, or once the provoked name
# stops getting Maglev code of its own, this is expected to read CONTROL FAILED (exit 2): then the control is void
# (LEDGER law 6), not the build. Natives syntax is never used (the M-100 fallback was not needed).
#
# Exit: 0 SAME, 1 DIFF, 2 NO-VERDICT (or a refused input, or a tool exit code that does not match the tool's last
# stdout line `VERDICT <word>`). --control: 0 CONTROL OK, 2 otherwise. -h: 0. Stricter than the two inline runners:
# every exit that is not one of these planned ones becomes 2 (an unplanned exit 0 or 1 included), and a reused
# --out is refused before anything is written (see --out).
# Prints: lane, before / after path + sha256/8, node version, load, lite-utils version + tool sha256/8, the sink,
# the --fn list, the "not judged" lines, the tool report (also DIR/tool.out and DIR/diff/report.txt; raw traces in
# DIR/diff/raw), the artifacts dir.
#
# Tier: REPORTED only (LEDGER law 7: no statistical host; lite-utils rates a user-driver verdict STATISTICAL).
# Evidence, never a gate, never in npm test / verify (M-74). Run it under the host quiet lock:
#   node ~/.claude/hooks/quiet-lock.mjs run "lite-arena deopt" -- bench/deopt/run.sh BEFORE.js
#
# MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>

set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

die() { printf 'deopt/run.sh: %s\nVERDICT NO-VERDICT\n' "$1" >&2; exit 2; }
# Fail closed: every exit that is not a planned one (FINAL set: -h, a verdict) becomes 2 NO-VERDICT, never 0 or 1
# (a command failing under set -e; bash 3.2 can leave a set -u abort with status 0). die() exits 2 and stays silent.
FINAL=""
on_exit() {   # $1 = the exit status
  [[ -z $FINAL ]] || return 0
  [[ $1 -eq 2 ]] || printf 'deopt/run.sh: unexpected failure (exit %s)\nVERDICT NO-VERDICT\n' "$1" >&2
  exit 2
}
trap 'on_exit $?' EXIT
# realpath (symlinks resolved): a symlink to the live or a tracked file must not pass the frozen-BEFORE checks
abspath() { node -e 'process.stdout.write(require("fs").realpathSync(process.argv[1]))' "$1"; }
devino() { if stat -f '%d:%i' "$1" >/dev/null 2>&1; then stat -f '%d:%i' "$1"; else stat -c '%d:%i' "$1"; fi; }
sha8() { shasum -a 256 "$1" | cut -c1-8; }

INDEXED=0; CONTROL=0; RUNS=3; OUT=""; POS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --indexed) INDEXED=1; shift ;;
    --control) CONTROL=1; shift ;;
    --runs) [[ $# -ge 2 ]] || die "--runs needs a value"; RUNS="$2"; shift 2 ;;
    --out) [[ $# -ge 2 ]] || die "--out needs a value"; OUT="$2"; shift 2 ;;
    -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; FINAL=1; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) POS+=("$1"); shift ;;
  esac
done

# ---- lane table (M-91). JUDGED + NOT_JUDGED = the lane's M-91 targets; NOT_JUDGED is fixed from the probe (M-98).
# Probe logs: .handoff/evidence/tooling-U1/probe/ (0b-r1, 0cdf-r1.log, 0e-r1), 2026-12-06, node v26.8.2.
# RUN_JUDGED (M-105): 1 = the workload entry `run` joins --fn; 0 = it gets its fixed "not judged" line instead.
if [[ $INDEXED -eq 1 ]]; then
  LANE="indexed"; WL_REL="bench/f2/inline-indexed/workload.mjs"
  JUDGED="ixSetFlags,ixClearFlags,ixSetFlagsHi,ixClearFlagsHi,ixDespawn,ixSet,ixUnset,ixWordFrom,nextFlagged"
  JUDGED="$JUDGED,nextFlaggedHi,flagCount,flagCountHi,firstFlagged,firstFlaggedHi,joinN,pickFlagDriver"
  NOT_JUDGED=""
  CALLERS="spawnAll,mark,walk,walkHi,firsts,counts,query,toggle,churn"
  RUN_JUDGED=1
  CTL_FN="flagCount"
  CTL_LINE='const ctlArena = new (class extends Arena {})(8);'
  CTL_LINE="$CTL_LINE"' ctlArena.flagCount(ctlArena.registerFlags(["a", "b", "c", "z"], { indexed: ["a", "z"] }).a);'
else
  LANE="plain"; WL_REL="bench/inline/workload.mjs"
  JUDGED="despawn,isAlive,spawn,setFlags,add,has,remove,idx"
  NOT_JUDGED="joinN hasFlags clearFlags"
  CALLERS="spawnAll,query,pairs,churn"
  RUN_JUDGED=0
  CTL_FN="isAlive"
  CTL_LINE='new (class extends Arena {})(8).isAlive(0);'
fi
FNS="$JUDGED,$CALLERS"
[[ $RUN_JUDGED -eq 0 ]] || FNS="$FNS,run"
WL="$ROOT/$WL_REL"

# ---- refusals, in this order; nothing is created before the last one passes
[[ ${#POS[@]} -ge 1 && ${#POS[@]} -le 2 ]] || die "need BEFORE_ARENA_JS [AFTER_ARENA_JS] (see --help)"
# The tool: deopt-diff.sh of the exact-pinned devDependency @zakkster/lite-utils (M-73), located by the wrapper's
# fail-closed lookup (node_modules/@zakkster/lite-utils only; name and exact version checked; its why is on stderr).
TOOL="$(node "$ROOT/test/tools/lite-utils-run.mjs" --path deopt-diff.sh)" \
  || die "cannot locate lite-utils deopt-diff.sh (see above)"
[[ -f "$TOOL" ]] || die "lite-utils deopt-diff.sh is not a file: $TOOL"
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
  [[ ! -e "$OUT/diff" && ! -e "$OUT/tool.out" ]] \
    || die "--out $OUT already holds a run (diff or tool.out); give a fresh DIR"
fi

if [[ -z "$OUT" ]]; then OUT="$(mktemp -d "${TMPDIR:-/tmp}/arena-deopt-XXXXXX")" || die "mktemp failed"; fi
mkdir -p "$OUT" || die "cannot create $OUT"
OUT="$(cd "$OUT" && pwd -P)"
WORK="$OUT/drivers"; mkdir -p "$WORK"
cp "$WL" "$WORK/workload.mjs"
cmp -s "$WL" "$WORK/workload.mjs" || die "the workload copy differs from $WL"

# ---- drivers. Control (M-97): both sides import AFTER; driver-after gets the provocation line after the sink line.
mkdriver() {   # side module [extra line]; the import is a file URL built by node (absolute path; ' ' and '#' escaped)
  node -e '
    const { pathToFileURL } = require("url");
    const u = JSON.stringify(pathToFileURL(process.argv[1]).href);
    const extra = process.argv[3] === "" ? "" : process.argv[3] + "\n";
    require("fs").writeFileSync(process.argv[2], "import { Arena } from " + u + ";\n" +
      "import { run } from \"./workload.mjs\";\nconsole.log(\"sink\", run(Arena));\n" + extra);
  ' "$2" "$WORK/driver-$1.mjs" "${3:-}"
}
if [[ $CONTROL -eq 1 ]]; then
  mkdriver before "$AFTER"
  mkdriver after "$AFTER" "$CTL_LINE"
else
  mkdriver before "$BEFORE"
  mkdriver after "$AFTER"
fi

SB="$(node "$WORK/driver-before.mjs")" || die "before driver failed"
SA="$(node "$WORK/driver-after.mjs")" || die "after driver failed"
[[ "$SB" == "$SA" ]] \
  || die "workload sink differs (before '$SB', after '$SA'): behaviour changed, not a deopt comparison"

printf 'deopt/run.sh  lane   %s (%s)\n' "$LANE" "$WL_REL"
if [[ $CONTROL -eq 1 ]]; then
  printf '              before %s (sha256/8 %s)  [checked, not traced]\n' "$BEFORE" "$(sha8 "$BEFORE")"
  printf '              after  %s (sha256/8 %s)  [CONTROL: traced on both sides]\n' "$AFTER" "$(sha8 "$AFTER")"
  printf '              control driver-after = driver-before + %s\n' "$CTL_LINE"
else
  printf '              before %s (sha256/8 %s)\n' "$BEFORE" "$(sha8 "$BEFORE")"
  printf '              after  %s (sha256/8 %s)\n' "$AFTER" "$(sha8 "$AFTER")"
fi
printf '              node   %s\n' "$(node --version)"
printf '              load   %s\n' "$(uptime | sed 's/.*load averages*: *//')"
printf '              lite-utils %s deopt-diff.sh sha256/8 %s  %s\n' "$TOOL_VER" "$(sha8 "$TOOL")" "$TOOL"
printf '              %s\n' "$SA"
printf '              fn     %s\n' "$FNS"
for fn in $NOT_JUDGED; do
  printf '  %s: not judged (no own optimized code in this lane: inlined, see caller rows)\n' "$fn"
done
[[ $RUN_JUDGED -eq 1 ]] || printf '  run: not judged (no optimized compile in this lane)\n'

# ---- the tool: stdout to $OUT/tool.out, then printed; its exit code must match its last stdout line
set +e
bash "$TOOL" --fn "$FNS" --runs "$RUNS" --out "$OUT/diff" "$WORK/driver-before.mjs" "$WORK/driver-after.mjs" \
  > "$OUT/tool.out"
RC=$?
set -e
cat "$OUT/tool.out"
printf 'artifacts %s\n' "$OUT"
LAST="$(tail -n 1 "$OUT/tool.out")"
case "$RC:$LAST" in
  "0:VERDICT SAME"|"1:VERDICT DIFF"|"2:VERDICT NO-VERDICT") ;;
  2:*) echo "deopt/run.sh: the tool exited 2 before a verdict line (its reason is on stderr)" ;;
  *) echo "deopt/run.sh: tool exit $RC does not match its last stdout line '$LAST' (not a verdict)"
     echo "VERDICT NO-VERDICT"; RC=2 ;;
esac

if [[ $CONTROL -eq 1 ]]; then
  if [[ $RC -ne 1 ]]; then echo "CONTROL FAILED (expected DIFF = exit 1, got exit $RC)"; FINAL=1; exit 2; fi
  # the provoked name is the ONLY DIFF line; every other name of --fn has a SAME line
  NFN="$(printf '%s\n' "$FNS" | tr ',' '\n' | wc -l | tr -d ' ')"
  GOT="$(awk -v want="$CTL_FN" '
    /^  [A-Za-z_$][A-Za-z0-9_$]*: DIFF -- / { d++; if ($1 == want ":") hit++ }
    /^  [A-Za-z_$][A-Za-z0-9_$]*: SAME -- / { s++ }
    END { printf "%d %d %d", d, hit, s }' "$OUT/tool.out")"
  if [[ "$GOT" == "1 1 $((NFN - 1))" ]]; then
    echo "CONTROL OK ($CTL_FN -> DIFF, $((NFN - 1)) other names SAME)"; FINAL=1; exit 0
  fi
  echo "CONTROL FAILED (exit 1, but DIFF lines / DIFF on $CTL_FN / SAME lines = $GOT, want 1 1 $((NFN - 1)))"
  FINAL=1; exit 2
fi
FINAL=1
exit "$RC"
