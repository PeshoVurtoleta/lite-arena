#!/usr/bin/env bash
# bench/code-size/run.sh -- native code size per V8 tier next to the bytecode budget, for Arena.js (M-93).
#
#   bench/code-size/run.sh [--indexed] [--control] [--runs N] [--tiers LIST] [--out DIR]
#                          [BEFORE_ARENA_JS [AFTER_ARENA_JS]]
#
# no BEFORE        REPORT: the live ./Arena.js alone. Exit 0 OK, 2 NO-VERDICT.
# BEFORE_ARENA_JS  DIFF: a FROZEN copy against AFTER. Refused (exit 2) when it is the live ./Arena.js (same
#                  device:inode, symlinks resolved) or a git-tracked file. Exit 0 SAME, 1 DIFF, 2 NO-VERDICT.
# AFTER_ARENA_JS   default: the live ./Arena.js.
# --indexed        the F2 indexed lane: bench/f2/inline-indexed/workload.mjs and its 16 targets (the 14 IX_PINS
#                  names + joinN + pickFlagDriver). Default lane: bench/inline/workload.mjs and 11 targets (M-91).
# --control        must-fail control (needs a BEFORE): AFTER becomes a staged copy whose joinN() carries 60 dead
#                  stores behind an impossible branch. CONTROL OK (exit 0) needs all of: a clean DIFF verdict (no
#                  NO-VERDICT reason), a DIFF line on joinN@Arena.js or query@workload.mjs, and a table that reads
#                  joinN over the ceiling and `pin != N` (so the table measured the staged build). Anything else
#                  is CONTROL FAILED, exit 2 (M-95). On a node other than the pin node the pin cell reads n/a, so
#                  --control reads CONTROL FAILED there: run it on the pin node.
# --runs N         runs per side, passed to code-size-diff (default 3; run 1 vs runs 2..N is its null control).
# --tiers LIST     passed to code-size-diff (a subset of turbo,maglev,sparkplug,ignition). Default: not passed, so
#                  the tool default applies (M-99; see "Probed this cycle" below). The not-judged lists below are
#                  for that default: with another LIST a judged entry is expected to read NO-VERDICT when a
#                  listed tier has no code object for it (e.g. --tiers turbo and isAlive in the default lane).
# --out DIR        artifact dir (default: a new mktemp -d $TMPDIR/arena-code-size-XXXXXX). Refused (exit 2) when
#                  it already holds stage/, bytecode/ or size/: every run needs a fresh DIR.
#
# What runs. Both builds are STAGED: DIR/stage/{before,after}/{Arena.js,workload.mjs,driver.mjs}, each copy's
# sha256 checked against its source, so both sides see the script path `Arena.js` (code-size-diff reads a target
# whose script path differs between the sides as NO-VERDICT). Arena.js imports nothing, so a staged copy runs.
# Before any trace both builds must return the same workload sink, else exit 2 (not a size comparison).
# Then two tools of the exact-pinned devDependency @zakkster/lite-utils 1.4.1 (M-73), each located by
# `node test/tools/lite-utils-run.mjs --path <script>` (a missing, misnamed or non-1.4.1 copy exits 2):
#   bytecode-budget.sh   report mode on the staged AFTER driver: the bytecode length of every row
#   code-size-diff.sh    --report (no BEFORE) or the diff, with --fn = every judged target as name@Arena.js plus
#                        the lane's workload callers as name@workload.mjs
# Callers are listed and judged because a method TurboFan / Maglev always inlines has no optimized code object
# of its own: its bytes sit inside its caller, so the caller row is the only place such a change can show.
# `run` is never listed (it only OSRs).
# Not judged (M-98): a target with no own optimized code object in a lane leaves --fn for that lane; its row
# keeps the bytecode length and pin. The lists below are FIXED from this cycle's probe, not detected at run time:
#   default lane:   joinN, hasFlags, clearFlags (Sparkplug + Ignition code only in each of the 3 probe runs)
#   --indexed lane: none (all 16 targets and all 9 callers have their own Maglev code, most TurboFan code too)
# A build that changes what gets its own code object makes the tool read NO-VERDICT on that entry: re-probe.
#
# The table (AFTER build, after the tools' own output): bytecode length | exact pin | joinN ceiling | the tool's
# REPORTED native-size text, copied, never re-parsed. Pins, the joinN ceiling and the pinned node version are
# parsed at run time from test/bytecode-budget.test.js (PINS, IX_PINS, JOINN_CEILING, PIN_NODE); a miss exits 2.
# There is no second copy of the pins here. A `!=` pin cell does not change the exit: npm test gates the pins.
# NO-VERDICT (exit 2) also when: bytecode-budget does not exit 0, a row is not exactly `1 match(es)`, a judged
# entry has no REPORTED line, or a tool's VERDICT line disagrees with its exit code.
# Last stdout line: `VERDICT OK|SAME|DIFF|NO-VERDICT`, or `CONTROL OK|FAILED (...)` with --control.
# Fail closed, on top of the bench/inline/run.sh skeleton: any exit this script did not plan becomes 2
# NO-VERDICT, an exit 0 included; both tools get `--node` = the node that `command -v node` finds, the binary
# this script runs and compares to the pin node ($NODE is not consulted); a reused --out is refused here.
#
# Tier: REPORTED. Native sizes are a measurement of one host, one node binary and N runs; nothing here gates a
# size (M-80), and a DIFF means the machine code changed, cause unverified (lite-utils limit #159). Never part
# of npm test / verify. Run once per release under the host quiet lock, a fresh --out each time:
#   node ~/.claude/hooks/quiet-lock.mjs run "lite-arena code-size" -- bench/code-size/run.sh BEFORE.js
#
# Probed this cycle (2026-12-06, node v26.8.2, darwin-arm64, lite-utils 1.4.1; development runs, one host):
#   staged copies, name@Arena.js: no ambiguous and no moved target (1 report run per lane, 3 tool runs each,
#     load1 2.6-2.8, host PRELIMINARY); the not-judged census above is from the same runs
#   bytecode-budget: every row `1 match(es)` in both lanes (2 tool runs per name, load1 2.6-2.8)
#   M-99: 3 report runs per lane, 3 tool runs each, tool-default tiers (turbo,maglev): 6 of 6 VERDICT OK, no
#     null-control line, entry and REPORTED lines identical across the 3 runs of each lane (load1 1.9-2.0, host
#     QUIET). Maglev size repeated, so the tool default stays; `--tiers turbo` is not the default
#   --control (padded joinN, hand-staged): DIFF 3 of 3 in both lanes (default lane on query@workload.mjs,
#     --indexed lane on joinN@Arena.js; load1 2.0-2.3, host QUIET)
# Anything else said above about what the two tools print or how they judge is expected from the lite-utils
# 1.4.1 llms.txt and script headers, not probed here.
#
# MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>

set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"

# Lane targets (M-91) and the workload functions that call them. NJ_* = not judged (M-98), from the probe.
T_DEF="despawn joinN isAlive spawn setFlags hasFlags clearFlags add has remove idx"
C_DEF="spawnAll query pairs churn"
NJ_DEF="joinN hasFlags clearFlags"
T_IX="ixSetFlags ixClearFlags ixSetFlagsHi ixClearFlagsHi ixDespawn ixSet ixUnset ixWordFrom nextFlagged"
T_IX="$T_IX nextFlaggedHi flagCount flagCountHi firstFlagged firstFlaggedHi joinN pickFlagDriver"
C_IX="spawnAll mark walk walkHi firsts counts query toggle churn"
NJ_IX=""
NJ_TEXT="not judged (no own optimized code in this lane: inlined, see caller rows)"

die() { printf 'code-size/run.sh: %s\nVERDICT NO-VERDICT\n' "$1" >&2; exit 2; }
# Fail closed: only a planned exit (FINAL set) or a 2 leaves as it is; any other exit, 0 included, becomes
# 2 NO-VERDICT.
FINAL=""
trap 'rc=$?; [[ -n $FINAL || $rc -eq 2 ]] || {
  printf "code-size/run.sh: unexpected failure (exit %s)\nVERDICT NO-VERDICT\n" "$rc" >&2; exit 2; }' EXIT
# realpath (symlinks resolved): a symlink to the live or a tracked file must not pass the frozen-BEFORE checks
abspath() { node -e 'process.stdout.write(require("fs").realpathSync(process.argv[1]))' "$1"; }
devino() { if stat -f '%d:%i' "$1" >/dev/null 2>&1; then stat -f '%d:%i' "$1"; else stat -c '%d:%i' "$1"; fi; }
sha() { shasum -a 256 "$1" | cut -c1-64; }
sha8() { shasum -a 256 "$1" | cut -c1-8; }

INDEXED=0; CONTROL=0; RUNS=3; TIERS=""; OUT=""; POS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --indexed) INDEXED=1; shift ;;
    --control) CONTROL=1; shift ;;
    --runs) [[ $# -ge 2 ]] || die "--runs needs a value"; RUNS="$2"; shift 2 ;;
    --tiers) [[ $# -ge 2 ]] || die "--tiers needs a value"; TIERS="$2"; shift 2 ;;
    --out) [[ $# -ge 2 ]] || die "--out needs a value"; OUT="$2"; shift 2 ;;
    -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; FINAL=1; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) POS+=("$1"); shift ;;
  esac
done
[[ ${#POS[@]} -le 2 ]] || die "at most BEFORE_ARENA_JS [AFTER_ARENA_JS] (see --help)"
[[ $CONTROL -eq 0 || ${#POS[@]} -ge 1 ]] || die "--control needs a BEFORE_ARENA_JS (see --help)"
if [[ ${#POS[@]} -eq 0 ]]; then MODE=report; elif [[ $CONTROL -eq 1 ]]; then MODE=control; else MODE=diff; fi

# The tools: two scripts of the exact-pinned devDependency @zakkster/lite-utils (M-73), located by the wrapper's
# fail-closed lookup (node_modules/@zakkster/lite-utils only; name and exact version checked; its why is on
# stderr). Both lookups come before the BEFORE check (M-96).
WRAP="$ROOT/test/tools/lite-utils-run.mjs"
TOOL="$(node "$WRAP" --path code-size-diff.sh)" || die "cannot locate lite-utils code-size-diff.sh (see above)"
[[ -f "$TOOL" ]] || die "lite-utils code-size-diff.sh is not a file: $TOOL"
BBT="$(node "$WRAP" --path bytecode-budget.sh)" || die "cannot locate lite-utils bytecode-budget.sh (see above)"
[[ -f "$BBT" ]] || die "lite-utils bytecode-budget.sh is not a file: $BBT"

LIVE="$ROOT/Arena.js"
if [[ $MODE == report ]]; then
  BEFORE=""; AFTER="$LIVE"
  [[ -f "$AFTER" ]] || die "no such file: $AFTER"
else
  BEFORE="${POS[0]}"; AFTER="${POS[1]:-$LIVE}"
  [[ -f "$BEFORE" ]] || die "no such file: $BEFORE"
  [[ -f "$AFTER" ]] || die "no such file: $AFTER"
  BEFORE="$(abspath "$BEFORE")" || die "cannot resolve $BEFORE"
fi
AFTER="$(abspath "$AFTER")" || die "cannot resolve $AFTER"

# Fail closed: the before build must be frozen, never the live main file or a tracked file.
if [[ $MODE != report ]]; then
  [[ "$(devino "$BEFORE")" != "$(devino "$LIVE")" ]] || die "BEFORE is the live Arena.js; freeze a copy first"
  if git -C "$(dirname "$BEFORE")" ls-files --error-unmatch "$BEFORE" >/dev/null 2>&1; then
    die "BEFORE is git-tracked ($BEFORE); freeze a copy outside the tracked tree"
  fi
fi

if [[ $INDEXED -eq 1 ]]; then
  LANE=indexed; WL="$ROOT/bench/f2/inline-indexed/workload.mjs"; TARGETS="$T_IX"; CALLERS="$C_IX"; NJ="$NJ_IX"
else
  LANE=default; WL="$ROOT/bench/inline/workload.mjs"; TARGETS="$T_DEF"; CALLERS="$C_DEF"; NJ="$NJ_DEF"
fi
PINFILE="$ROOT/test/bytecode-budget.test.js"
[[ -f "$WL" ]] || die "no such file: $WL"
[[ -f "$PINFILE" ]] || die "no such file: $PINFILE"
NODE_BIN="$(command -v node)" || die "node is not on PATH"
TOOL_VER="$(node -p 'require(process.argv[1]).version' "$(dirname "$TOOL")/package.json")" \
  || die "cannot read the lite-utils version"

# ---- first write ----
if [[ -z "$OUT" ]]; then OUT="$(mktemp -d "${TMPDIR:-/tmp}/arena-code-size-XXXXXX")" || die "mktemp failed"; fi
mkdir -p "$OUT" || die "cannot create $OUT"
OUT="$(cd "$OUT" && pwd -P)"
for d in stage bytecode size; do
  [[ ! -e "$OUT/$d" ]] || die "--out $OUT already holds $d/: every run needs a fresh DIR"
done

# ---- pins: parsed from the gate test at run time, never copied here ----
node -e '
  const fs = require("fs");
  const src = fs.readFileSync(process.argv[1], "utf8");
  const fail = (m) => { console.error("code-size/run.sh: pins: " + m); process.exit(1); };
  const one = (re, what) => {
    const n = (src.match(new RegExp(re.source, "gm")) || []).length;
    if (n !== 1) fail(what + " must match exactly once in " + process.argv[1] + ", got " + n);
    return re.exec(src);
  };
  const out = [];
  out.push("NODE " + one(/^const PIN_NODE = \x27(v\d+\.\d+\.\d+)\x27;/m, "PIN_NODE")[1]);
  out.push("CEILING " + one(/^const JOINN_CEILING = ([1-9]\d{0,8});/m, "JOINN_CEILING")[1]);
  const seen = new Set();
  for (const name of ["PINS", "IX_PINS"]) {
    const body = one(new RegExp("^const " + name + " = \\{([^{}]*)\\};", "m"), name)[1];
    const items = body.replace(/\/\/[^\n]*/g, "").split(",").map((s) => s.trim()).filter((s) => s !== "");
    if (items.length === 0) fail(name + " is empty");
    for (const it of items) {
      const m = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*([1-9]\d{0,8})$/.exec(it);
      if (m === null) fail(name + ": cannot read the entry " + JSON.stringify(it));
      if (seen.has(m[1])) fail("pin " + m[1] + " is listed twice");
      seen.add(m[1]);
      out.push("PIN " + m[1] + " " + m[2]);
    }
  }
  if (!seen.has("joinN")) fail("no joinN pin");
  fs.writeFileSync(process.argv[2], out.join("\n") + "\n");
' "$PINFILE" "$OUT/pins.txt" || die "cannot parse PINS / IX_PINS / JOINN_CEILING / PIN_NODE from $PINFILE"
PIN_NODE="$(awk '$1 == "NODE" { print $2 }' "$OUT/pins.txt")"
CEILING="$(awk '$1 == "CEILING" { print $2 }' "$OUT/pins.txt")"
[[ -n "$PIN_NODE" && -n "$CEILING" ]] || die "pins: no node version or no joinN ceiling in $OUT/pins.txt"
pin_of() { awk -v n="$1" '$1 == "PIN" && $2 == n { print $3 }' "$OUT/pins.txt"; }

# ---- stage: both sides see the script paths Arena.js and workload.mjs ----
stage() {   # side source-arena
  local d="$OUT/stage/$1"
  mkdir -p "$d"
  cp "$2" "$d/Arena.js"
  cp "$WL" "$d/workload.mjs"
  printf '%s\n' 'import { Arena } from "./Arena.js";' 'import { run } from "./workload.mjs";' \
    'console.log("sink", run(Arena));' >"$d/driver.mjs"
  [[ "$(sha "$d/Arena.js")" == "$(sha "$2")" ]] || die "staged $1/Arena.js differs from its source $2"
  [[ "$(sha "$d/workload.mjs")" == "$(sha "$WL")" ]] || die "staged $1/workload.mjs differs from its source $WL"
}
[[ $MODE == report ]] || stage before "$BEFORE"
stage after "$AFTER"
DRV_B="$OUT/stage/before/driver.mjs"; DRV_A="$OUT/stage/after/driver.mjs"

if [[ $MODE == control ]]; then   # the staged AFTER gets the padded joinN (after its sha check above)
  node -e '
    const fs = require("fs");
    const src = fs.readFileSync(process.argv[1], "utf8");
    const head = "    joinN(required, excluded, reqMask, excMask, reqMaskHi, excMaskHi) {\n";
    const fail = (m) => { console.error("code-size/run.sh: control: " + m); process.exit(1); };
    if (src.split(head).length !== 2) fail("the joinN header must match exactly once");
    let pad = "        if (reqMask === 0x7ffffff1) {\n";
    for (let i = 1; i <= 60; i++) pad += "            this.activeCount = (this.activeCount + " + i + ") | 0;\n";
    fs.writeFileSync(process.argv[2], src.replace(head, head + pad + "        }\n"));
  ' "$AFTER" "$OUT/stage/after/Arena.js" || die "control: could not build the padded copy"
fi

# ---- sink equality: a behaviour change is not a size comparison ----
SA="$("$NODE_BIN" "$DRV_A")" || die "after driver failed"
[[ "$SA" =~ ^sink\ -?[0-9]+$ ]] || die "after driver printed no sink line ('$SA')"
if [[ $MODE != report ]]; then
  SB="$("$NODE_BIN" "$DRV_B")" || die "before driver failed"
  [[ "$SB" == "$SA" ]] \
    || die "workload sink differs (before '$SB', after '$SA'): behaviour changed, not a code-size comparison"
fi

# ---- --fn: judged targets as name@Arena.js, callers as name@workload.mjs; bytecode-budget takes plain names ----
FN=""; NAMES=""
for n in $TARGETS; do
  NAMES="$NAMES,$n"
  case " $NJ " in *" $n "*) ;; *) FN="$FN,$n@Arena.js" ;; esac
done
for n in $CALLERS; do NAMES="$NAMES,$n"; FN="$FN,$n@workload.mjs"; done
FN="${FN#,}"; NAMES="${NAMES#,}"

# ---- provenance ----
NODE_VER="$("$NODE_BIN" --version)" || die "node --version failed"
OTHERS="$(ps -Ao pcpu=,comm= | awk '{ p = $1 + 0; sub(/^ *[0-9.]+ +/, ""); sub(/.*\//, "");
  if ($0 == "node" && p >= 10) n++ } END { print n + 0 }')" || OTHERS="unknown (ps failed)"
printf 'code-size/run.sh  %s  %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$(uname -srm)"
printf '  load        %s (other node processes >= 10%% CPU: %s)\n' "$(uptime | sed 's/.*load averages*: *//')" "$OTHERS"
printf '  node        %s  %s\n' "$NODE_VER" "$NODE_BIN"
printf '  lane        %s (%s sha256/8 %s)  mode %s\n' "$LANE" "${WL#"$ROOT"/}" "$(sha8 "$WL")" "$MODE"
printf '  runs        %s  tiers %s\n' "$RUNS" "${TIERS:-the code-size-diff default}"
[[ $MODE == report ]] || printf '  before      %s (sha256/8 %s)\n' "$BEFORE" "$(sha8 "$BEFORE")"
printf '  after       %s (sha256/8 %s)%s\n' "$AFTER" "$(sha8 "$AFTER")" "$([[ $MODE != control ]] \
  || printf '  [CONTROL: padded joinN, staged sha256/8 %s]' "$(sha8 "$OUT/stage/after/Arena.js")")"
printf '  sink        %s\n' "$SA"
printf '  lite-utils  %s  code-size-diff.sh sha256/8 %s  bytecode-budget.sh sha256/8 %s\n' "$TOOL_VER" \
  "$(sha8 "$TOOL")" "$(sha8 "$BBT")"
printf '  out         %s\n' "$OUT"

# ---- the two tools ----
CSD=(--node "$NODE_BIN" --fn "$FN" --runs "$RUNS" --out "$OUT/size")
[[ -z "$TIERS" ]] || CSD+=(--tiers "$TIERS")
if [[ $MODE == report ]]; then CSD+=(--report "$DRV_A"); else CSD+=("$DRV_B" "$DRV_A"); fi
set +e
bash "$BBT" --node "$NODE_BIN" --fn "$NAMES" --out "$OUT/bytecode" "$DRV_A" | tee "$OUT/bytecode.stdout"
PST=("${PIPESTATUS[@]}"); RC_BB=${PST[0]}; RC_T1=${PST[1]}
bash "$TOOL" "${CSD[@]}" | tee "$OUT/size.stdout"
PST=("${PIPESTATUS[@]}"); RC_CS=${PST[0]}; RC_T2=${PST[1]}
set -e
[[ $RC_T1 -eq 0 && $RC_T2 -eq 0 ]] || die "cannot keep the tool output in $OUT (tee exited $RC_T1 / $RC_T2)"
V_BB="$(grep -E '^VERDICT ' "$OUT/bytecode.stdout" | tail -1 || true)"
V_CS="$(grep -E '^VERDICT ' "$OUT/size.stdout" | tail -1 || true)"

# ---- verdict composition: NO-VERDICT reasons pile up in NV ----
NV=""
nv() { NV="$NV""code-size/run.sh: $1"$'\n'; }
[[ $RC_BB -eq 0 && "$V_BB" == "VERDICT REPORTED" ]] \
  || nv "bytecode-budget: exit $RC_BB with '${V_BB:-no VERDICT line}' (want exit 0 and VERDICT REPORTED)"
V=""
case "$MODE:$RC_CS:$V_CS" in
  "report:0:VERDICT OK") V=OK ;;
  "diff:0:VERDICT SAME"|"control:0:VERDICT SAME") V=SAME ;;
  "diff:1:VERDICT DIFF"|"control:1:VERDICT DIFF") V=DIFF ;;
  *) nv "code-size-diff ($MODE): exit $RC_CS with '${V_CS:-no VERDICT line}' (not a verdict of this mode)" ;;
esac

# "  <fn>: <count> match(es): <lengths>" of bytecode-budget -> "<count> <lengths>"
len_of() {
  awk -v p="  $1: " 'index($0, p) == 1 { r = substr($0, length(p) + 1)
    if (r ~ /^[0-9]+ match\(es\): /) { c = r; sub(/ .*/, "", c); sub(/^[0-9]+ match\(es\): /, "", r); print c, r; exit }
  }' "$OUT/bytecode.stdout"
}
# the verdict word of one code-size-diff entry: "  <entry>: <WORD> -- ..."
word_of() {
  awk -v p="  $1: " 'index($0, p) == 1 { r = substr($0, length(p) + 1); sub(/ .*/, "", r); print r; exit }' \
    "$OUT/size.stdout"
}
# the text after "    REPORTED <key>" inside one entry's block, as the tool printed it. A block starts at its
# "  <entry>: <WORD> -- " line; the "  before=N after=M ..." record lines of a DIFF do not end it.
reported_of() {
  awk -v p="  $1: " -v k="    REPORTED $2" '
    /^  [^ ].*: (OK|SAME|DIFF|NO-VERDICT) -- / { cur = (index($0, p) == 1) }
    cur && index($0, k) == 1 { r = substr($0, length(k) + 1); sub(/^ +/, "", r); print r; exit }
  ' "$OUT/size.stdout"
}

# The tool's REPORTED text names only the tiers that have a code object. An optimized tier with none is shown
# as `<tier>=--` (never 0); the tool's own sizes are copied as they are.
dashes() {
  local s="$1" t
  for t in maglev turbo; do
    case "  $s" in *"  $t="*|*"  $t-osr="*) ;; *) s="$s  $t=--" ;; esac
  done
  printf '%s' "$s"
}

JOINN_LEN=""; JOINN_PIN=""
row() {   # name suffix judged(1/0)
  local n="$1" ent="$1@$2" got c l pin pcell ccell ncell w b a
  got="$(len_of "$n")"; c="${got%% *}"; l="${got#* }"
  if [[ "$c" != 1 || ! "$l" =~ ^[0-9]+$ ]]; then
    nv "bytecode-budget: $n reads '${got:-no match line}' (want exactly 1 match(es) and one length)"; l="?"
  fi
  pin="$(pin_of "$n")"
  if [[ -z "$pin" ]]; then pcell="no pin"
  elif [[ "$NODE_VER" != "$PIN_NODE" ]]; then pcell="pin n/a (node != $PIN_NODE)"
  elif [[ "$l" == "$pin" ]]; then pcell="pin = $pin"
  else pcell="pin != $pin"; fi
  ccell=""
  if [[ $n == joinN && $2 == Arena.js ]]; then
    JOINN_LEN="$l"; JOINN_PIN="$pcell"
    if [[ "$l" == "?" ]]; then ccell="ceiling $CEILING ?"
    elif [[ $l -le $CEILING ]]; then ccell="ceiling $CEILING inside"
    else ccell="ceiling $CEILING OUTSIDE"; fi
  fi
  if [[ $3 -eq 0 ]]; then ncell="$NJ_TEXT"
  else
    w="$(word_of "$ent")"
    if [[ $MODE == report ]]; then
      a="$(reported_of "$ent" "all tiers:")"
      if [[ -z "$a" ]]; then nv "code-size-diff: $ent has no REPORTED all tiers line (${w:-no entry line})"
        ncell="${w:-MISSING} (no REPORTED line)"
      else ncell="$(dashes "$a")"; fi
    else
      b="$(reported_of "$ent" "before:")"; a="$(reported_of "$ent" "after:")"
      if [[ -z "$b" || -z "$a" ]]; then
        nv "code-size-diff: $ent has no REPORTED before / after line (${w:-no entry line})"
        ncell="${w:-MISSING} (no REPORTED line)"
      else ncell="$w | before $(dashes "$b") | after $(dashes "$a")"; fi
    fi
  fi
  printf '  %-16s %5s B | %-10s | %-19s | %s\n' "$n" "$l" "$pcell" "$ccell" "$ncell"
}

printf '=== code size, AFTER build (REPORTED: one host, one node, %s runs; not a gate; ' "$RUNS"
printf 'DIFF = machine code changed, cause unverified)\n'
for n in $TARGETS; do
  case " $NJ " in *" $n "*) row "$n" Arena.js 0 ;; *) row "$n" Arena.js 1 ;; esac
done
echo "  -- callers (workload.mjs; no pin; native size includes inlined target bodies)"
for n in $CALLERS; do row "$n" workload.mjs 1; done

if [[ $MODE == control ]]; then
  WHY=""
  [[ -z "$NV" && "$V" == DIFF ]] || WHY="$WHY; the diff is not a clean DIFF (exit $RC_CS, ${V_CS:-no VERDICT line})"
  [[ "$(word_of joinN@Arena.js)" == DIFF || "$(word_of query@workload.mjs)" == DIFF ]] \
    || WHY="$WHY; no DIFF line on joinN@Arena.js or query@workload.mjs"
  [[ "$JOINN_LEN" =~ ^[0-9]+$ && $JOINN_LEN -gt $CEILING ]] \
    || WHY="$WHY; the table does not read joinN over the ceiling $CEILING (${JOINN_LEN:-no} B)"
  [[ "$JOINN_PIN" == "pin != "* ]] || WHY="$WHY; the joinN pin cell is '${JOINN_PIN:-missing}', not 'pin != N'"
  printf '%s' "$NV"
  if [[ -z "$WHY" ]]; then
    echo "CONTROL OK (padded joinN -> DIFF, $JOINN_LEN B over the ceiling $CEILING)"; FINAL=1; exit 0
  fi
  echo "CONTROL FAILED (${WHY#; })"; exit 2
fi
if [[ -n "$NV" ]]; then printf '%s' "$NV"; echo "VERDICT NO-VERDICT"; exit 2; fi
echo "VERDICT $V"
case "$V" in OK|SAME) FINAL=1; exit 0 ;; DIFF) FINAL=1; exit 1 ;; *) exit 2 ;; esac
