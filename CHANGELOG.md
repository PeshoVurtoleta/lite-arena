# Changelog

All notable changes to `@zakkster/lite-arena` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

Repo-only test tooling and docs. `Arena.js`, `Arena.d.ts` and `llms.txt` are unchanged.

### Tests / tooling
- `test/tools/lite-utils-run.mjs` (repo-only, not published): after a SIGINT / SIGTERM / SIGHUP to the wrapper, once
  the script is gone, the wrapper now SIGKILLs what is left of the script's process group every 20 ms until the group
  is gone, for at most 2 s after the script ended. Before, it sent one SIGKILL and then only probed, so a process
  forked while that kill was being delivered could survive, and the SIGTERM row of `test/lite-utils.test.js` could
  fail at random (same defect and fix as lite-pick, which saw it in CI on node 24, macOS). Found in review: the
  wrapper read every error from the group kill as "the group is gone"; only ESRCH means that (macOS answers EPERM
  while only zombies are left), so it could exit 2 before the group was gone.
- `test/lite-utils.test.js` (1 new row, 87 -> 88 in that file; DETERMINISTIC): a preload answers the first group
  SIGKILL with EPERM and drops it; the row requires the kill to be sent again and the group to be gone. It fails on
  the old wrapper, on re-sending without the ESRCH check, and on the ESRCH check with a single kill. The stub of the
  existing SIGTERM row now prints the group id after its trap is set, so the process that ignores SIGTERM is in the
  group when the signal arrives.
- Test counts: 728 tests (726 pass, 0 fail, 2 skipped without `--expose-gc`; 728 pass, 0 skipped under
  `node --expose-gc --test test/*.test.js`; node v26.8.2, 2026-12-15).

## [1.13.1] - 2026-12-07

Docs and repo-only tooling. `Arena.js`, `Arena.d.ts` and `llms.txt` are byte-identical to 1.13.0; the published
package differs in `README.md`, `CHANGELOG.md` and `package.json` (the version and three repo-only npm scripts).

### Tests / tooling
- New `bench/deopt/run.sh` (`npm run deopt`, M-74 / M-91): the lite-utils 1.4.1 `deopt-diff.sh` (driver mode) wired to
  Arena, a frozen `BEFORE.js` against the live `Arena.js` (or an `AFTER.js`). Default lane =
  `bench/inline/workload.mjs`, `--indexed` = `bench/f2/inline-indexed/workload.mjs`. `--fn` = the ruled hot methods
  that are judged in the lane, plus the workload callers (and, in `--indexed` only, the entry `run`, M-105), because
  deopt-diff records a deopt under the outermost optimized function. Both drivers
  must print the same workload sink before any trace. The runner prints fixed "not judged" lines (a list in the
  script, not detected at run time; from a development probe, node v26.8.2, 3 runs per side): `joinN`, `hasFlags`,
  `clearFlags` and the entry `run` in the default lane, none in `--indexed` (M-98 / M-105). `--control` traces one
  build on both sides, with one provoking call added to the after driver (M-97). Exit 0 SAME / 1 DIFF / 2 NO-VERDICT
  or a refused input (the live or a git-tracked `Arena.js` as BEFORE, a missing or non-1.4.1 lite-utils, a reused
  `--out`); `--control` exit 0 CONTROL OK / 2 CONTROL FAILED (M-95). Tier: REPORTED, evidence-only; not part of `npm
  test`.
- New `bench/code-size/run.sh` (`npm run code-size`, M-80 / M-93): the lite-utils 1.4.1 `code-size-diff.sh` wired to
  Arena. With no `BEFORE.js` it reports the live `Arena.js`; with a frozen `BEFORE.js` it diffs the two builds;
  `--indexed` switches to the F2 indexed workload; `--control` (needs a `BEFORE.js`) is a must-fail run on a padded
  `joinN`. Both builds are staged so each side sees the script path `Arena.js`; the workload sink must be equal before
  any trace. After the tool output it prints one row per target and per workload caller: bytecode length, exact pin,
  the 460 B `joinN` ceiling, and the tool's REPORTED native sizes per tier. Pins, ceiling and the pinned node version
  are parsed from `test/bytecode-budget.test.js` at run time (no second copy). Tier: REPORTED; no size is gated and
  the runner is not part of `npm test`. Exit 0 OK / SAME, 1 DIFF, 2 NO-VERDICT or a refused input (the live or a
  git-tracked `Arena.js` as BEFORE, a missing or non-1.4.1 lite-utils, a reused `--out`); `--control` exit 0 CONTROL
  OK / 2 CONTROL FAILED (M-95). The fixed "not judged" rows (`joinN`, `hasFlags`, `clearFlags` in the default lane,
  none in `--indexed`) keep the bytecode length and pin; their native size can show only on the caller rows (M-98).
- New `bench/shape/run.sh` (`npm run shape`, M-101 / M-108 / M-112 / M-114): the lite-utils 1.4.1 `shape-diff.sh`
  (driver mode, `--fn Arena,ixInstall --include-transitions`) wired to Arena, a frozen `BEFORE.js` against the live
  `Arena.js` (or an `AFTER.js`). One workload (`bench/shape/workload.mjs`) runs the six arena kinds plain / ix0 / ixHi
  / ixBoth / checked / checkedIx; both builds are staged so each side sees the script `Arena.js`, and both drivers
  must print the same workload sink before any trace. VERDICT SAME = the map-event SITE multisets (one record per
  site: function, class, key) of the `Arena` constructor and `ixInstall` are identical before vs after; it does not
  say the kind set, the shape set or the own-key order is unchanged, nor that a call site shared between kinds is
  cheap (M-112). DIFF = a new or missing map-event site at one of the two doors, not "slower". NO-VERDICT = nothing
  known, never re-run for a 0. `--control` stages the AFTER build on both sides and inserts one line in the
  after-side copy (M-108). Exit 0 SAME / 1 DIFF / 2 NO-VERDICT or a refused input (the live or a git-tracked
  `Arena.js` as BEFORE, a missing or non-1.4.1 lite-utils, a reused `--out`); `--control` exit 0 CONTROL OK / 2
  CONTROL FAILED (M-95). Tier: REPORTED, evidence-only; not part of `npm test`.
- New npm scripts `deopt`, `code-size` and `shape` (`bash bench/deopt/run.sh`, `bash bench/code-size/run.sh`,
  `bash bench/shape/run.sh`).
- New fail-closed rows in `test/lite-utils.test.js` (M-96; 13 new rows, 68 -> 81 in that file; DETERMINISTIC, no row
  traces or times anything): per new runner the lookup rows and a control row, a second-lookup row for `code-size`,
  and a "live `Arena.js` as BEFORE is refused" row for each.
- New rows in `test/lite-utils.test.js` for `bench/shape/run.sh` (M-104; 6 new rows, 81 -> 87 in that file;
  DETERMINISTIC): the four lookup rows, the control row and the "live `Arena.js` as BEFORE is refused" row.
- New own-key rows in `test/ctor-options.test.js` (M-102; 9 new rows, 35 -> 44 in that file; DETERMINISTIC): the
  exact own keys, order included, of the six arena kinds (plain / ix0 / ixHi / ixBoth / checked / checkedIx), a
  census that the six lists are pairwise distinct, and two inserted-field must-fail controls. They gate the kind
  set and the own-key order that the `npm run shape` verdict does not.
- Tooling observations (REPORTED, not gates; map-event, deopt-record and code-size verdicts, not timings; Darwin
  27.2.0 arm64, 12 cores, node v26.8.2, lite-utils 1.4.1, 2026-12-07). `npm run deopt` (`--runs 3`) and `npm run
  code-size` (runner default, 3 runs per side), one invocation per step, BEFORE 1a5687e (sha256/8 0c9eaea6) vs AFTER
  09e4ffed (build 2725134), load1 1.72-2.03 per step (02:19Z-02:21Z; the first batch ended on a PRELIMINARY host
  reading, load1 2.34): `deopt` plain control CONTROL OK and pair VERDICT SAME; `deopt --indexed` control CONTROL OK
  and pair VERDICT SAME; `code-size --control` default and `--indexed` CONTROL OK; `code-size` report default and
  `--indexed` VERDICT OK; `code-size` diff default and `--indexed` VERDICT SAME (these two diff steps were refused as
  NOISY in the first batch and ran in a second batch, load1 1.79 and 1.90; only the second-batch results are counted).
  `npm run shape` (runner sha256/8 1db63a65, 16:25Z-16:26Z, `--runs 3` per invocation): A/A of the 2725134 build vs
  the live `Arena.js`, 3 of 3 exit 0 VERDICT SAME (`Arena` 57 | 57 sites, `ixInstall` 8 | 8; PRELIMINARY host, load1
  2.72, 2.58, 2.41); `--control`, 3 of 3 exit 0 CONTROL OK (`ixInstall` from 8 to 9 sites, MAP_TRANSITION `_ixHiSeen`,
  `Arena` SAME; QUIET host, load1 2.27, 2.15, 2.14); frozen 1a5687e vs the live `Arena.js`, 1 of 1 VERDICT SAME (QUIET
  host, load1 2.20). These say nothing about other hosts or node versions.
- Test counts: 727 tests (725 pass, 0 fail, 2 skipped without `--expose-gc`; 727 pass, 0 skipped under
  `node --expose-gc --test test/*.test.js`; node v26.8.2, 2026-12-07).

## [1.13.0] - 2026-12-06

### Changed (behavior; MINOR per M-85)
- `new Arena(n, options)` validates its options bag (audit F-6, M-85..M-88). Only `undefined` / `null` mean
  "no options"; anything else must be a plain object (prototype `Object.prototype` or `null`) whose every own
  key (Symbol / non-enumerable too) is `checked`. Three new throws:
  `lite-arena: Arena options accept only "checked"; got <key>` (a non-object, array or function reports its
  type; a function its name), `lite-arena: Arena options must be a plain object (prototype Object.prototype or
  null), got <...>`, and `lite-arena: Arena options.checked must be true or false, got <type>` (an own
  `checked` must be exactly `true` / `false`; own `undefined` = unchecked; inherited ignored).
- The `maxEntities` error still comes first; the bag is validated before anything is allocated; an own
  `checked` is read once, an absent one never.
- `DEV && { checked: true }` with `DEV` false now throws; pass `DEV ? { checked: true } : undefined`.
- `onRetire` (the rejected shape of ADR 0004 section 4) now throws instead of being silently inert.
- Unchanged: every production hot path, the bytecode pins, and the d.ts type `{ checked?: boolean }`.

### Tests
- New `test/ctor-options.test.js`, 35 rows (A1-A8 + A10): unknown keys, plain-object check, `checked` values,
  validation before allocation, Proxy trap order / single get, inherited `checked` ignored, parity vs 1a5687e (skips
  without git history), 1024-cycle throw count, absolute instance-shape key lists. The `onRetire` row in
  `test/Arena.test.js` now asserts the throw. Test counts: 699 tests (697 pass, 0 fail, 2 skipped without
  `--expose-gc`, node v26.8.2, 2026-12-06).

## [1.12.2] - 2026-12-06

1.12.2 test / tooling patch: no runtime change (Arena.js, Arena.d.ts, llms.txt unchanged); README test counts and
tooling rows.

### Tests / tooling
- The vendored `bench/inlining-budget-diff.sh` and `bench/bytecode-budget.sh` are deleted; the V8 tools now come from
  the exact-pinned devDependency `@zakkster/lite-utils` 1.4.1 (`dependencies` stays empty), reached through
  `test/tools/lite-utils.mjs` (resolver, fails closed on name / version) and `test/tools/lite-utils-run.mjs` (wrapper
  with a script allowlist; lookup failure, unknown script, signal or odd exit -> exit 2 NO-VERDICT). The deopt-diff
  pin / `--self-test` rows in `test/lite-utils.test.js` read the installed path directly.
- npm scripts `inline-budget-diff` and `bytecode-budget` go through the wrapper; new `deopt-diff` (M-74: deopt-records
  diff of named functions; its `--self-test` is gated, no Arena runner yet). `bytecode-budget.sh` bytes are identical
  to lite-utils 1.0.0; `inlining-budget-diff.sh` (1.3.2 Maglev-probe fix) and `deopt-diff.sh` are re-pinned (M-79).
  `bench/inline/run.sh` and `bench/f2/inline-indexed/run.sh` resolve the tool through the wrapper and need a fresh
  `--out` (DIR/diff must be new or empty).
- New `test/lite-utils.test.js` (package pin, resolver and wrapper fail-closed rows, process-group hygiene, run.sh
  refusals, deopt-diff pin + `--self-test`); the script sha256 pins + `--self-test` smoke stay in the two tool tests.
- M-73: the 12 + 8 script-mutant rows and the gate mutants are dropped; lite-utils' own suite owns the tool internals.
  The Arena bytecode PINS / IX_PINS gate and its must-fail rows are unchanged (despawn 222, joinN 435 <= 460).
  Recorded observation (STATISTICAL, not gated): the `bench/inline` runners' turbo / maglev verdicts were identical
  under lite-utils 1.0.0 and 1.4.1 on node v26.8.2 (one run per runner and mode, 2026-12-06).
- New npm scripts `shape-diff`, `code-size-diff` and `import-audit` via `test/tools/lite-utils-run.mjs` (M-80), each
  with a sha256 pin + `--self-test` smoke in `npm test` (`test/lite-utils-new-tools.test.js`). `shape-diff` /
  `code-size-diff` have no Arena runner yet (like `deopt-diff`).
- New gate: `import-audit` audits `Arena.js` in `npm test` and must read CLEAN -- the first gate on `package.json`'s
  `sideEffects: false` claim (within import-audit's G / H / E / L / M / P records, accidental side effects only; not
  detected: lite-utils llms.txt Known limits #182) (DETERMINISTIC, import-audit's own tier). Must-fail controls: a
  side-effecting fixture and an `Arena.js` copy with an appended global both read DIRTY. Runs on node 24 / 26 / 27
  only.
- M-78: the rows that spawn a lite-utils script skip with a named reason on node < 22 (pin / teeth / resolver / stub
  rows always run); the import-audit live and must-fail rows skip on node majors other than 24 / 26 / 27.
- Declined: `alloc-per-op` (M-81; the arena B/op lanes gate allocation) and `allocation-diff` (M-76); `ic-diff` is not
  wired (M-75; superseded by M-80: the shape-diff driver design).
- M-82 / M-83 / M-84: the maintainer's full gate run (2026-12-06, node v26.8.2, gate-20261206T040120Z.log) went red on
  one pre-existing row, `test/flags-indexed-hi.test.js` A5 (Hi): arrayBuffers retention delta -370816, expected 0 (the
  row passed earlier the same day). The cause is unexplained (GC sweeper and runner stdout pipe probed, neither
  reproduced). The four A5 retention rows (word 0 and Hi, each with a 65536-byte retention control) now run each in a
  `node --expose-gc` child (`test/fixtures/a5-retention-child.mjs`, started by `runA5Child` in
  `test/tools/a5-settle.mjs`); the parent fails closed on a malformed result and asserts delta exactly 0 (control
  exactly +65536) and the exact sinks (186145 word 0, 896683 Hi) (DETERMINISTIC; still a RETENTION gate only, M-50).
- Test counts: 664 tests (662 pass, 2 skipped without `--expose-gc`, node v26.8.2, 2026-12-06); +34 rows in the tool
  test files, +4 rows in the two A5 files: the A5 rows moved into the child; the new rows are 2 retention controls
  (word 0, Hi; in the child) and 2 in-process settle fail-closed controls (word 0, Hi: one gc call per read (count
  only, order not enforced), throws when reads never repeat, throws when gc is missing).

## [1.12.1] - 2026-11-17

1.12.1 hardening (cold paths and checked mode; audit 2026-11-06).

### Fixed
- `registerComponent(schema, options)` options (F-1, M-56): `options` must be a plain object whose only own key
  is `buffers`; `5`, `'x'`, `true`, `[]`, a class instance and any other key (a `{ buffer }` typo) now throw instead
  of silently own-allocating a payload meant to be shared.
- Caller-supplied buffers are read once per field, as OWN keys only (O-3, M-70): a getter can no longer swap in
  a wrong-length buffer after validation, and an inherited field now throws "missing a buffer".
- One buffer may not back two fields of a component (F-4, M-61): registration and `rebind()` throw, so a write to
  `x[3]` no longer reads back at `y[3]`.
- A directly constructed `SparseSet` registers with its arena (O-4, M-62): it is reserved, despawned and cleared
  like any other set (before, `reserve()` left it short and `add()` of a high slot re-appended on every call).
  The arena keeps it for its lifetime (no unregister).
- `reserve(n)` with `n <= capacity` returns `false` on caller-backed, rebound and detached arenas (O-10 / F-3,
  M-59); it used to throw.
- A `>>> 0` / Uint32Array copy of a handle with generation >= 2048 (O-1, M-57 / M-68): production `despawn`
  canonicalizes it (`entity |= 0` after the alive check), so the entity is removed from every component instead of
  leaving a dead handle in `dense`. Checked mode throws on a non-int32 handle in `isAlive` / `despawn` / `add` /
  `has` / `remove` / `idx`. Production `isAlive` is safe on any number and never throws on one; production `add` / `has` / `remove` still TRUST
  the handle (`add(h >>> 0)` appends a duplicate and can push `count` past capacity): store handles in an
  `Int32Array` or use `h | 0`.
- Checked `hasFlags` / `hasFlagsHi` throw on a SUPPLIED `undefined` `excluded` mask (O-6, M-60), as `joinN` does;
  omitting it is still fine.

### Changed
- `despawn` bytecode 222 B (was 215; +7 B, `entity |= 0`), node v26.8.2. `ixDespawn` is 319 B (unchanged).
- Docs (M-58): README, llms.txt, Arena.d.ts and ADRs 0001 / 0004 no longer say a stale handle "can never alias", and say that
  `clear()` revives retired slots. Retirement never re-issues a generation, but `clear()` re-opens the ABA window and a
  fresh arena issues generation 1 again: retain no pre-clear or persisted handle across `clear()` or into a fresh arena.
- Docs (M-63): a mask whose `valueOf()` registers INDEXED flags while a prototype `setFlags` / `setFlagsHi` is
  converting it is documented as unsupported re-entrancy (it desyncs the column like a direct row write; register every
  flag before setting any).
- Docs (M-64): every benchmark / estimate figure in README and llms.txt carries a tier (REPORTED, NOMINAL or
  illustrative). The headline figures are labelled as the v1.6.1 run, not re-measured for 1.12.x; the llms.txt
  headline table is replaced by the README Workload 2 rows; the "hold across machines" and "you should see" wording
  is gone; the no-GC claim is attributed to `npm run torture`.
- Docs (M-67 / F-7): checked `join(a, b)` validates plan staleness only; the foreign-set / same-set guards belong to
  `joinN`.

### Tests
- New: `test/cold-paths-1121a.test.js` (+ `test/cold-1121a-probe.mjs`, golden `test/golden/cold-1121a-3eb87a7.json`),
  `test/handle-canonical.test.js` (+ `test/golden/handle-canonical-*`). Flipped: `test/flags-checked.test.js`,
  `test/flags-hi-checked.test.js` (a supplied undefined now throws). `test/torture.mjs` Phase A clean variant
  ends with every set empty.
- New: `test/docs-tier.test.js` (M-64 + M-71, 13 tests): every ms / x figure in README.md and llms.txt carries a tier marker
  (REPORTED / NOMINAL / illustrative / PRELIMINARY / DETERMINISTIC / derived / arithmetic) in its block, list item or caption,
  and neither file uses the banned phrasing of M-71, with must-fail controls.
- Test counts: 599 tests (597 pass, 2 skipped without `--expose-gc`, node v26.8.2, 2026-11-17).

## [1.12.0] - 2026-11-06

F2: indexed flags. A flag can be registered as indexed, which gives O(1) counts and an
ascending-slot walk over just the entities that carry it.

### Added
- Indexed flags (ADR 0011, M-35..M-44): `registerFlags(names, { indexed: [...] })` and
  `registerFlagsHi(names, { indexed: [...] })` (the same one-time call; unindexed arenas pay 0 B).
  Eight new methods: `flagCount`, `firstFlagged`, `nextFlagged`, `clearFlagAll` and the Hi twins
  `flagCountHi`, `firstFlaggedHi`, `nextFlaggedHi`, `clearFlagAllHi`. `firstFlagged` / `nextFlagged`
  return entity handles, -1 = end; `nextFlagged` continues from prev's slot (M-39).
- `joinN` plan fields `driverFlag` / `driverFlagCount`: a rare-flag driver hint (the mask and live count of
  the rarest indexed word-0 required bit, else 0 / -1). The checked plan exposes them via getters; a stale
  read throws (M-43).

### Changed
- `registerFlags` / `registerFlagsHi` options error text (M-40): an unknown key now throws
  `options accept only "indexed"; got <key>` (it was a bare "throws"). `options.indexed` must be an
  array of flag names; an entry that is not one of the names, or is a duplicate, throws.
- Indexed arenas install own `setFlags` / `clearFlags` / `despawn` (and Hi twins) at registration (M-42): a
  subclass override of these is bypassed on an indexed arena. Direct writes to an indexed flag row
  (`arena.flags[s] |= F.x`) are UNSUPPORTED (M-39).
- `joinN` bytecode 420 -> 435 B (fixed ceiling 460 unchanged).

### Measured (REPORTED)
- Indexed flags, one run per lane [REPORTED, 1 run, 2026-11-06, Node 26.8.2, darwin arm64 12 cores, QUIET host load1 ~2.9, K = 11 interleaved, median]: an indexed set + clear pair 12.6 ns/op vs 1.6 plain
  (7.6x); 4-bit set + despawn + spawn 40.5 vs 4.6 ns/op (9.2x); `flagCount` ~0.9 ns vs a 0.33-0.77 ms row count at
  1,048,575 slots; `clearFlagAll` 0.0035x-0.15x a row loop at 0.01-1% density, 0.98x at 10%. Walk timings are not
  reported.
- A call site shared by plain and indexed arenas costs the plain arena 1.8-4.9x (2 shapes) and 6.5-8.0x (6 shapes).
  Plain arenas measured within +-5% of 1.11.0 on set / clear and churn (0.999x / 1.003x); joinN 1.07x INCONCLUSIVE. [REPORTED, 1 run, 2026-11-06, Node 26.8.2, darwin arm64 12 cores, QUIET host load1 ~2.9, K = 11 interleaved, median of per-round ratios]
- Inlining A/B vs 1.11.0: SAME on TurboFan and Maglev; joinN 435 B (ceiling 460) still inlines into its caller. [REPORTED, 2026-11-06, Node 26.8.2, darwin arm64 12 cores, QUIET host load1 2.26-3.20, --runs 3]

### Tests
- `test/flags-indexed*.test.js`, `test/flags-f2-parity.test.js` (+ goldens), `test/joinN-hint.test.js`,
  `test/flags-indexed-alloc.test.js` (new-space allocation gate), `test/f2-bench-a.test.js` /
  `test/f2-bench-b.test.js`, `test/f2-qa-*.test.js`; `test/torture.mjs` Phase N (indexed flags + joinN
  hint, zero-GC).
- Test counts: 548 tests (546 pass, 2 skipped without `--expose-gc`, node v26.8.2; other node versions also skip
  the 5 version-pinned bytecode rows).

## [1.11.0] - 2026-11-04

F1 + M-33: a second 32-bit flag word (64 flags, Hi API, `joinN` Hi masks), the flag
methods convert the mask before the alive check, re-entrant `register*` fails closed;
vendored V8 inlining-diff and bytecode-budget tooling.

### Added
- Second flag word (M-26 / M-27): `registerFlagsHi(names?, options?)`, `arena.flagsHi`, `setFlagsHi` /
  `clearFlagsHi` / `hasFlagsHi`, and `joinN` Hi masks. 64 flags in two independent 32-name maps (a name may
  appear in both); `registerFlagsHi()` throws unless `registerFlags()` was called first (`registerFlags([])`
  for Hi-only). An arena that never registers it allocates no Hi row (0 B per slot; despawn() adds one nested null check). Capped at 64.

### Changed
- `joinN(required, excluded, reqMask, excMask, reqMaskHi, excMaskHi)`: two new optional args (existing calls
  unchanged); the plan gains `reqMaskHi` / `excMaskHi` / `flagsHi`. The extra cost is O(1) per call (not
  zero). Checked-plan construction moved to the cold function `stampCheckedJoinNPlan` (M-32) to keep `joinN`
  TurboFan-inlinable (<= 460 B).
- Tests: `test/flags-hi.test.js`, `test/flags-hi-checked.test.js`, `test/flags-hi-parity.test.js`, `test/joinN-hi.test.js`, `test/flags-hi-qa.test.js` (16 tests), `test/flags-m33.test.js` (17 tests) (+ golden `test/golden/joinN-mask.json` / `joinN-mask-workload.mjs`); `test/torture.mjs` Phase M (two-word flags: 528,384 frame ops + 200,000 `joinN(REQ, EXC, f0|f31, f5, h31|h0, h2)` calls at `{ maxMajor: 0, maxMinor: 0 }`, mirror oracle, 4,096-cycle retention leg with both rows' OR back to 0, `reserve(8192)` old Hi row unreachable), control `ARENA_TORTURE_WLEAK=1`.

### Fixed
- Flag methods (M-33): `setFlags` / `clearFlags` / `hasFlags` and the Hi twins now convert the mask (`mask | 0`;
  `hasFlags`: required and excluded, each once) BEFORE the alive check. A mask whose `valueOf()` despawns the
  entity could write a freed slot, and `hasFlags` could return `true` for an entity its own mask despawned.
- `registerFlags` / `registerFlagsHi` re-check "already called" after reading names / options: a names getter or
  an options Proxy trap that re-enters the method now makes the OUTER call throw the existing "already called"
  error (the inner call's map and row stand).
- Behaviour change: a BigInt or Symbol mask now throws TypeError on a dead handle too (it returned `false`
  before), live or dead. A number / undefined / plain-object mask on a dead handle still returns `false` with no
  write, but an object mask's `valueOf` now runs once (it was never called before), so a throwing `valueOf`
  propagates. Before `registerFlags()` on a live handle an object mask's `valueOf` runs once, then the TypeError.
  Checked mode is unchanged. Cost: +3 B of bytecode per method.

### Tooling
- `bench/inlining-budget-diff.sh`: the V8 TurboFan + Maglev inlining-decision diff, vendored from LiteUtils
  (as in lite-signal), with `bench/inline/run.sh` (frozen-before vs live `Arena.js`, plus a must-fail
  `--control`) and npm scripts `inline` / `inline-budget-diff`. Not shipped. Its `--self-test` is gated in
  `npm test` by `test/inlining-budget-diff.test.js` (43-check pin, 12 must-fail script mutants).
- `bench/bytecode-budget.sh`: the V8 bytecode-length report / gate tool, vendored from LiteUtils (as in
  lite-signal), npm script `bytecode-budget`. `test/bytecode-budget.test.js` gates its `--self-test` (49-check
  pin, 8 must-fail script mutants), real runs on a tiny driver, and Arena's hot methods: exact bytecode-length
  pins on node v26.8.2 (as first vendored: despawn 199, joinN 423; the second-flag-word change raised despawn to 215 and
  lowered joinN to 420; isAlive 40, spawn 93, setFlags 48, hasFlags 68, clearFlags 50, setFlagsHi 48,
  clearFlagsHi 50, hasFlagsHi 68 (M-33: were 45 / 65 / 47),
  SparseSet add 113 / has 66 / remove 140 / idx 16) plus a fixed joinN ceiling of 460 B (the TurboFan
  single-inline limit), with padded-copy must-fail rows.
- Test counts: 409 tests (407 pass, 2 skipped without `--expose-gc`, node v26.8.2; other node versions also skip
  the 5 version-pinned bytecode rows).

## [1.10.0] - 2026-10-27

Groups A + B + D + E: retirement-budget gate, free-slot FREE bit, entity
flags + joinN flag masks, zero-alloc `SparseSet.remove()`, checked-mode
hardening (M-20 / M-22 / M-25), caller-buffer brand check (M-23).

### Added

- `joinN` flag masks (M-4): `joinN(required, excluded, reqMask, excMask)`.
  Masks are normalised `| 0` (omitted -> 0); the caller's loop does ONE
  `flags[e & arena.indexMask]` read per candidate and tests
  `(w & rm) === rm && (w & xm) === 0`. The driver is still the smallest required
  set. M-10: a non-zero mask on an arena without `registerFlags()` throws before
  any state write. M-11: empty / null `required` still throws the required-set
  error first; a flags-only scan is a caller loop over `arena.flags`,
  O(capacity). M-13: `(reqMask & excMask) !== 0` matches nothing in production and
  throws in checked mode. M-12: the plan carries `reqMask`, `excMask` and
  `flags` (`arena.flags`, null without `registerFlags()`); `reserve()` replaces
  the row and refreshes the production plan's `flags`, but a hoisted row (and a
  checked plan) keeps the pre-reserve row: re-read after growing. With no masks the plan and loop
  are unchanged. NOMINAL: a mask outside [-2^30, 2^30 - 1] may be a heap number
  on pointer-compressed engines.
- Checked mode (M-20 / M-25): a SUPPLIED `joinN` mask must be a 32-bit integer,
  and a supplied-but-undefined one (a misspelled `F.tpyo`) throws "must be a
  32-bit integer, got undefined"; a truly omitted mask is 0. The throw fires
  before any state write. Production stays a plain `| 0` (a misspelled `joinN`
  mask reads 0 and fails open); the prototype `joinN` is byte-identical.
  In checked mode a non-SparseSet entry in `required` now gets the foreign-set
  error instead of a TypeError.
- `test/joinN-parity.test.js` with `test/golden/joinN-nomask.json`: a
  1,200-record no-mask golden parity test against the pre-program build;
  `test/joinN-masks.test.js` (flag-mask semantics); `test/joinN-checked.test.js`
  (checked-mode mask guard).
- Entity flags: `arena.registerFlags(names?, options?)` (once; allocates
  `arena.flags`, an Int32Array of one word per slot, and returns a frozen
  null-prototype `{ name: bit }` map, name i -> `1 << i`, name #32 ->
  -2147483648), `setFlags(e, mask)` / `clearFlags(e, mask)` (boolean; false and no
  write on a dead handle) and `hasFlags(e, required, excluded = 0)`. Masks are
  normalised with `| 0`. `registerFlags` throws on a second call, more than 32
  names, a duplicate / empty / non-string name, a non-plain options object or any
  options key. `despawn()` zeroes the slot's word before the retirement branch;
  `clear()` zeroes all words; `reserve()` replaces `arena.flags` (re-read it).
  The flag methods before `registerFlags()`, on a live handle (a dead handle returns false first), throw a native TypeError. Bit ops are
  inlined (no import). See decisions/0010-flags.md.
- `arena.indexMask` (read-only, 0xFFFFF today): hoist it in hot loops
  (`row[e & m]`); do not hard-code 0xFFFFF.
- Checked mode: `setFlags` / `clearFlags` / `hasFlags` throw unless every mask is a
  32-bit integer (non-number, NaN, fraction, +-Infinity or outside int32 and uint32;
  0x80000000 accepted). Production fails open on a typo: `F.tpyo` is undefined,
  `| 0` makes it 0, so `setFlags(e, F.tpyo)` is a silent no-op returning true.
  Checked mode does not reject unregistered bits.
- `test/budget.test.js`: deterministic retirement-budget gate in `npm test`
  (untimed, public API only). `capacity x 4095` despawns, `clear()` 4094 refill,
  `reserve()` growth, Arena(1000) C1 4,095,000 / C2 3,685,310 / C3 3,115,308
  (Math.imul LCG, seed 20261027).
- `test/free-slot.test.js` and `test/gen-stream.mjs`: census
  (`aliveCount === activeCount`) and generation-stream parity goldens.
- `test/torture.mjs`: Phase F liveness census, Phase J lifecycle churn
  zero-GC (`{ maxMajor: 0, maxMinor: 0 }`, pause reported, not gated; 200,000
  spawn/add/despawn on `Arena(4096)`), Phase K entity flags (528,384 ops, zero
  GC, mirror oracle, retention leg), Phase L masked joinN (Phase I's population,
  32 registered flags, 200,000 `joinN(REQ, EXC, f0|f31, f5)` calls, per-call
  count == brute-force hasFlags oracle, `{ maxMajor: 0, maxMinor: 0 }`; retention
  leg 4,096 cycles back to 0; after `reserve(8192)` the old flag row is
  unreachable (WeakRef) and `p.flags === arena.flags`), controls
  `ARENA_TORTURE_SLEAK=1` / `ARENA_TORTURE_FLEAK=1` / `ARENA_TORTURE_MLEAK=1`.

### Changed

- Behaviour change: assigning `comp.data[key] = ...` directly was never
  supported and is now NOT honoured by `remove()` (the cache keeps the old
  view). Replace a column only via `rebind()`; `reserve()` replaces every
  column (re-read `data.x` after).
- Behaviour change: a handle persisted from another run or arena and replayed
  into a fresh or just-`clear()`ed arena was accepted; it now fails closed.
  Handles are not unique across arenas. The generation sequence, retirement
  timing and budget are unchanged.

### Fixed

- `SparseSet.remove()` allocated on every swapping remove: its swap branch
  walked `for (const key in this.data)` over the dictionary-mode null-prototype
  `data` bag. Each set now caches its column views in an internal `_cols` array;
  `remove()` walks it by index, and a module-level `syncCols()` refreshes it in
  place after `_grow` (`reserve()`) and `rebind()`. Scavenges per 500,000
  swapping removes (Node 26.8.2, `--trace-gc`, 1 MiB semi-space, deterministic
  gate in test/remove-alloc.test.js): 1 Float32-class column 22-23 -> 0; 4
  columns (Float32, Float64, Int32, Uint8) 45-46 -> 0-1; tag set 0 -> 0 (2026-10-27, darwin, 7 runs after 20,000
  warm-up ops; gate <= noop + 1).
  Limit (maintainer decision M-19): after warm-up, remove() allocates nothing
  only while the whole app's components use <= 4 distinct TypedArray kinds at
  the shared swap site (V8 polymorphic limit). Above that each Float32/Float64
  column still boxes 16 B per swapping remove (pre-existing; Node's
  HeapNumber, 12 B pointer-compressed, NOMINAL) and a Uint32 value >= 2^31
  boxes too
  (below 2^31 vs at >= 2^31: 0 vs 7-8 scavenges per 500,000
  swapping removes (REPORTED, 2026-10-27, darwin 12 cores, Node 26.8.2, 6
  kinds warmed, 1 MiB semi-space; 11 runs: 7 in 9 runs at load1 4.5-6.8, 8 in
  2 runs at load1 1.56; scavenge counts, not timings));
  despawn() inherits the limit through remove(). REPORTED, 6 kinds:
  76 scavenges before, 16 now (7 runs on E).
- Checked `joinN` (M-22): a throwing call (foreign set, set in both lists,
  shared mask bits M-13, bad mask) now validates before any scratch write or
  epoch bump, so earlier plans stay valid. A direct
  `Arena.prototype.joinN.call(checkedArena, ...)` bypassing the wrapper still
  fails closed (earlier plans go stale).
- Caller-supplied buffers (`registerComponent` buffers / `rebind`, M-23) are
  brand-checked via the intrinsic ArrayBuffer / SharedArrayBuffer `byteLength`
  getters: prototype fakes and Proxies are rejected, cross-realm buffers (vm
  contexts) are accepted, and the size check uses the real length (an own
  `byteLength` shadow cannot pass).
- `rebind()` is now atomic: it reads each supplied buffer once, validates, and
  builds every view before re-pointing `data` and refreshing the cache, so a
  throw can no longer leave `data` partly re-pointed.
- A free slot's NEXT handle was alive. On a fresh `Arena(4)`,
  `isAlive((1 << 20) | 0)` was `true` with `activeCount` 0; `add()` on it
  succeeded and `spawn()` then returned exactly that handle already tagged. The
  same held for despawned, cleared and reserved slots. Free slots now store
  `gen | FREE` (`FREE = (GEN_MASK + 1) << 1`, 0x2000); `spawn()` strips it with
  XOR and stores the generation back (one `generations` load), `despawn()` sets
  it, the constructor / `reserve()` fill `1 | FREE`, `clear()` maps
  `(((g & ~FREE) % GEN_MASK) + 1) | FREE`. `isAlive` / `has` / `add` / `remove` /
  `idx` are byte-identical. See decisions/0009-free-slot-flag.md.
- `despawn()` of a free slot's handle returned `true`, drove `activeCount` to -1
  and inserted the slot into the free list twice (fresh `Arena(4)`,
  `despawn(1048576)`: `remainingCapacity()` 5). It now returns `false` and
  changes nothing.
- Bytecode (Node 26.8.2, `--print-bytecode`): `spawn` 81 -> 93 B, `despawn`
  177 -> 183 B (the `0x2000` literal is used in the hot bodies; the module const
  by name would cost 95 / 185 B via a 2-byte TDZ hole check).

### Docs

- Budget erratum (decisions/0001, dated 2026-10-27): retirement is a
  `capacity x 4095` despawn budget, not a rarity; "never fires on realistic
  workloads" removed from README, llms.txt and Arena.d.ts. ADR 0004 section 3
  and 0001 note "Amended by 0009".
- "32-bit SMI" corrected (decisions/0001, 0002 errata; Arena.d.ts, README): an
  int32 handle, a Smi on 64-bit Node, possibly a heap number on 31-bit-Smi
  platforms (pointer compression) for generations 1024..3071. Nominal.
- Source line counts removed (package.json description, llms.txt, README).
- `despawn()` documented as O(registered components), not O(1).
- Test counts: 280 tests (278 pass, 2 skipped without `--expose-gc`; 280 pass with it). Files added this cycle: test/flags.test.js, test/flags-checked.test.js, test/remove-alloc.test.js, test/remove-parity.test.js, test/rebind-atomic.test.js, test/joinN-parity.test.js, test/joinN-masks.test.js, test/joinN-checked.test.js.

## [1.9.0] - 2026-07-29

N-way / exclusion joins. `join(a, b)` is a two-input driver-picker; real systems
match on k components and often on an ABSENCE ("Renderable AND Position AND
Visible, but NOT Culled"). 1.9.0 adds `joinN(required, excluded)` -- the k-input
generalization -- while leaving `join(a, b)` byte-identical.

Additive and cold-path only: it is a new planner, not a change to any hot method.
The six hot methods are proven unchanged, and `joinN` allocates nothing in steady
state (its reused scratch's two arrays grow once to a high-water mark, then never
reallocate) -- so, like S5/S6, it is a minor. No thread/COI/transfer surface;
this is pure single-thread ECS ergonomics. See
[decisions/0008](decisions/0008-nway-exclusion-joins.md).

### Added

- `Arena.joinN(required, excluded)` -- cold planner for "entities in every
  `required` set AND in none of the `excluded` sets". Picks the globally rarest
  `required` set as `driver` (ties favour the first), and hands back a REUSED
  scratch `{ driver, count, others, othersCount, excl, exclCount }`: `others` are
  the remaining required sets to `has()`-check, `excl` the excluded sets to
  `!has()`-check. It plans, it does not iterate -- the caller writes the loop and
  fuses the match into their own pass. Loop to `othersCount`/`exclCount`, never
  `.length` (the arrays are grow-once scratch with a possible stale tail); consume
  before the next `join()`/`joinN()`.
- `joinN` fail-closed contract: empty or null `required` throws (no driver, no
  honest result -- null is not zero); `excluded` omitted or null is the empty NOT
  list; a set that is both required and excluded yields the empty match in
  production (every driver element is excluded) and throws in checked mode.
- Checked-mode `CheckedJoinNPlan`: shares the arena's join epoch with `join`, so a
  stale plan of either kind throws once a later `join()`/`joinN()` supersedes it,
  and additionally rejects a foreign set (not registered with this arena) and a
  required/excluded contradiction.
- `joinN` unit suite (14 tests: k-way oracle, single/multi exclusion, global-min
  driver + ties, empty-NOT-list, reused-scratch identity, stale-tail semantics,
  fail-closed empties, production contradiction -> empty, checked staleness /
  foreign / contradiction, and `join(a, b)` unchanged).
- Torture Phase I -- the S7 gate: `joinN` called `HOT_OPS_MIN` times with the
  canonical k-way + exclusion match loop, gated at `maxMajor:0` and checked
  against a brute-force oracle. Control `ARENA_TORTURE_JLEAK=1` retains a per-call
  allocation and MUST trip the gate.

### Unchanged (proven)

- `join(a, b)` -- same signature, same reused scratch, same numbers. The two-set
  fast path is untouched.
- The six hot methods (`spawn` / `despawn` / `add` / `has` / `remove` / `idx`)
  are byte-for-byte identical to 1.8.0.

### Demo (not shipped -- `demo/` is excluded from the npm tarball)

- The gravity-well demo's gold-ring highlight now runs a live `joinN` query,
  `Sparkle AND Position, NOT Faded`, in both arena-family backends: a particle is
  tagged `Faded` once it passes its half-life, and the NOT clause drops it from
  the ring mid-life -- the 1.9.0 exclusion join doing visible work every frame.
  A HUD row shows the live match count. Demo-only; no version change.

## [1.8.0] - 2026-07-29

Transferable-`ArrayBuffer` round-trip -- the cross-thread half of the S-track,
the piece that actually runs inside a Twitch Extension iframe. S5 (1.7.0) let a
component's payload live in a buffer you own; 1.8.0 closes the loop so you can
hand that buffer to a Worker with `postMessage(buf, [buf])`, let the Worker
transform it, and re-adopt it on return.

This SUPERSEDES the "shared iteration / v2.0.0" direction referenced in the
1.7.0 note. A Twitch Extension iframe cannot be cross-origin isolated, so
`SharedArrayBuffer` (and the seqlock shared-iteration design) is unavailable on
the flagship target; the platform's sanctioned zero-copy cross-thread path there
is the transferable `ArrayBuffer`. That path needs no cross-origin isolation, no
atomics, and no shared control block -- and, being opt-in and additive, it is a
minor: with no transfer the path is byte-for-byte 1.7.0, and the six hot methods
are proven unchanged by diff. SAB shared iteration remains a possible future item
for SAB-capable runtimes (Node `worker_threads`, Electron, COI'd same-origin
apps). See [decisions/0007](decisions/0007-transferable-roundtrip.md).

### Added

- `SparseSet.rebind(buffers)` -- re-point one or more `data[key]` views at
  caller-supplied buffers (the ones a Worker transferred back). A partial map;
  validated fail-closed in both directions (unknown key, wrong type, wrong size),
  and atomic: a bad buffer in a multi-field rebind re-points nothing. Marks the
  set caller-backed, so `reserve()` then refuses it.
- `SparseSet.detach(keys?)` -- collect the backing `ArrayBuffer`(s) for a
  `postMessage` transfer list (all fields if `keys` omitted). Validates the field
  names; does not itself detach.
- `SparseSet.isDetached(key)` -- truthful (`byteLength === 0`) detachment check,
  meant as a once-per-frame system guard, never per element.
- Cross-thread test (`test/transfer.test.js` + `test/transfer-worker.mjs`): a
  real `ArrayBuffer` transferred to a Worker, doubled, transferred back, and
  rebound -- twice, proving repeatable ping-pong. Plain `ArrayBuffer`, no SAB, no
  cross-origin isolation.
- Torture **Phase H**: the arena side of the hand-off (`detach` + `rebind`, same
  buffer) over many frames, gated `maxArrayBuffersGrowth:0` -- `rebind` is
  zero-copy (views the existing buffer, never reallocates). Its control is
  `ARENA_TORTURE_HLEAK=1` (a retained per-frame allocation that trips the gate).

### Changed

- `reserve()` now also refuses to grow an arena that has any component with a
  DETACHED field (buffer transferred away, not yet rebound), naming the component
  and field -- `_grow` would otherwise silently copy zero bytes. The existing
  caller-backed refusal (S5) is unchanged. Nothing else is breaking: the default,
  no-transfer path is byte-for-byte 1.7.0.

### Notes

- Non-goals (unchanged): no `SharedArrayBuffer`, no seqlock, no atomics, no
  shared iteration, no auto double-buffering. The arena provides
  `detach`/`rebind`; the caller owns the message plumbing.
- `VERSION` const deferred (see decisions/0007): it needs a docs-drift assertion
  tying it to `package.json` and `/release` taught a fourth sync place first.
- Unit suite: 111 cases (98 + 12 transfer unit + 1 cross-thread transfer; 2
  zero-alloc cases still need `--expose-gc`). Torture gate is now Phases A-H.
- Demo (repo only, NOT in the npm tarball): `demo/demo.html` gains a fourth
  backend, **lite-arena + Worker**, that runs the physics off the main thread via
  this release's transferable round-trip (`detach` -> transfer -> integrate in
  `demo/worker.js` -> transfer back -> `rebind`). Plain `ArrayBuffer`, no
  cross-origin isolation, no COOP/COEP headers -- so it needs only a static file
  server (module workers do not load over `file://`; the other three backends
  still do). The visible proof that the transferable path runs where
  `SharedArrayBuffer` cannot.

## [1.7.0] - 2026-07-28

Caller-supplied component payload buffers -- the first step of the S-track
(SharedArrayBuffer). A component's `data.*` can now VIEW buffers the caller
owns, so its payload can live in memory shared with a Worker. This release ships
ONLY the payload path: a Worker can read and write `data.*` over a range the
main thread hands it by message (the `postMessage` round trip is the fence). It
cannot iterate the set -- `count` and `dense` are not shared, that is S6
(v2.0.0). Additive and opt-in: with no `buffers` option the path is byte-for-byte
1.6.1, and the six hot methods are proven unchanged by diff.

### Added

- **`registerComponent(schema, { buffers })`.** Each `data[key]` views
  `buffers[key]` -- an `ArrayBuffer` or `SharedArrayBuffer` of exactly
  `capacity * BYTES_PER_ELEMENT` bytes -- instead of an allocated array. Both
  buffer types are accepted (the feature is "the caller owns the memory"; a
  plain `ArrayBuffer` makes the path testable without a Worker). Validated
  fail-closed in BOTH directions before any view is built: every declared field
  needs a correctly-typed, correctly-sized buffer, and no buffer may target a
  field the schema does not declare. A missing / null / undefined buffer for a
  declared field throws -- never a silent fall back to own-allocation, which
  would leave a component the caller thinks is shared quietly private. See
  [`decisions/0006`](decisions/0006-caller-supplied-buffers.md).
- **Cross-thread smoke test** (`test/cross-thread.test.js` + `sab-worker.mjs`):
  a `worker_threads` Worker registers a component over the same
  `SharedArrayBuffer`, reads what the main thread wrote, and writes back --
  proven visible on the main thread through the same view, postMessage-fenced,
  no atomics.
- **Torture Phase G**: the hot tick over own-allocated AND SAB-backed payload,
  each gated `maxMajor:0` / `maxPauseMs:4` / `maxArrayBuffersGrowth:0`
  (`measureOps` with `stabilize:'deep'`). Proves the caller-backed hot path
  allocates nothing -- not on the heap, not a single new backing buffer -- and is
  as quiet as own-allocation. Verified load-bearing: a per-op buffer allocation
  injected into the measured tick flips the gate to fail.

### Changed

- **`reserve()` now throws if any registered component is caller-backed** (option
  A, exclusive). The arena never resizes a buffer it does not own, and there is
  no synchronous way to tell a Worker its view detached. The throw names the
  offending component and its fields. Own-allocated arenas grow exactly as
  before. See [`decisions/0006`](decisions/0006-caller-supplied-buffers.md).

### Notes

- Non-goals, stated plainly and enforced by their absence: no shared
  `count`/`dense` (the Worker cannot iterate yet), no atomics, no multi-writer,
  no locking, no auto-threading. Those are S6.
- `Arena.js` changes are confined to cold paths: one new `validateBuffers`
  helper and three branches (`registerComponent`, the `SparseSet` ctor,
  `reserve`). `spawn` / `despawn` / `add` / `has` / `remove` / `idx` are
  byte-for-byte identical to 1.6.1 (verified by diff). Zero runtime deps.
- Unit suite: 98 cases (84 + 13 caller-buffer unit + 1 cross-thread; 2 zero-alloc
  cases still need `--expose-gc`). Torture gate is now Phases A-G, green at
  `maxMajor: 0`.

## [1.6.1] - 2026-07-28

Docs-reconciliation release (finishes finding AR-08). **No library logic
changed -- `Arena.js` is untouched.** The prose reconciliation shipped across
1.5.0 / 1.6.0; this release adds the guard that keeps the docs from drifting
again, and re-measures the benchmarks on current hardware.

### Added

- **Docs-drift guard test** (`test/docs-drift.test.js`). Fails CI when the docs
  and the code disagree, all checked against the shipped prototype surface (no
  allowlist to maintain): every public `Arena` / `SparseSet` method must be
  documented as a call in `llms.txt`; every method call shown in an `llms.txt`
  code block must be a real public method (no hallucinated signature for a
  sibling package to copy); every relative link in README and `llms.txt` must
  resolve to a repo file. Passes green today -- it ships as a ratchet against the
  next drift, not a fix. See
  [`decisions/0005`](decisions/0005-docs-drift-guard.md).

### Changed

- **Benchmark numbers re-measured and stamped.** The README headline block now
  carries fresh figures from a stated machine + Node + package version (median
  of 7 `npm run bench` trials), and the takeaway is corrected to what the numbers
  actually show on current hardware: iteration is the win (matches a hand-rolled
  SoA, ~1.9x over `Array<Object>`, ~2.7x over `Map`); one-shot removal is
  competitive rather than a 2-3x win (a fast native `Map` delete edges it on this
  engine); spawn/despawn churn is mid-pack by design. `llms.txt`'s headline table
  and the 50k-particle case study are marked illustrative and machine-stamped.

### Notes

- No behaviour change and no `Arena.js` diff -- a docs + test release. Unit suite:
  84 cases (81 + 3 drift-guard; 2 zero-alloc cases still need `--expose-gc`).
  Torture gate (Phases A-F) remains green at `maxMajor: 0`.
- Completes the lite-arena R-track (R1-R4). Findings AR-06 and AR-08 are both
  closed; the drift guard now enforces AR-08 going forward.

## [1.6.0] - 2026-07-28

Retirement observability and `clear()`. A shrinking arena can now say so:
`remainingCapacity()` reports the free count, `spawn()`'s exhaustion throw names
whether the arena is full or has retired slots, and `clear()` resets the arena in
place without reallocating. An optional checked mode makes two silent misuses
loud. All hot paths are untouched.

### Added

- **`remainingCapacity()`** (AR-05). O(1); returns
  `capacity - activeCount - retiredCount` -- the number of further entities that
  can be spawned right now. Equals the free-list length, so
  `activeCount + retiredCount + remainingCapacity() === capacity` holds after
  every operation. It falls below `capacity - activeCount` once slots retire,
  which is exactly the signal a phantom-leak hunt would otherwise miss.
- **`clear()`** (AR-05). Resets the arena to empty WITHOUT reallocating --
  rebuilds the free list, advances every generation, revives every retired slot,
  and drops each component's `count` to 0. O(capacity); allocates nothing. Every
  handle minted before `clear()` is invalid afterward (the honest contract of a
  reset); reviving retired slots restores full capacity and returns `retiredCount`
  to 0. Handle policy decided in
  [`decisions/0004`](decisions/0004-retirement-observability-and-clear.md).
- **Checked mode** -- `new Arena(n, { checked: true })` (AR-09, AR-11). OFF by
  default and zero-cost in production. When on: `join()` returns a plan that
  throws if read after a later `join()` superseded it (AR-09), and `idx()` throws
  on an entity that is dead or does not hold the component (AR-11). The checked
  `idx` is installed as an OWN property shadowing the prototype method, so the
  production `idx()` fast path is byte-for-byte untouched -- this closes the AR-11
  that 1.5.0 deferred, without the fast-path tax that forced the deferral.
- Torture **Phase F** (retirement soak): retires every slot of a small arena and
  then `clear()`s it, asserting the conservation law and `remainingCapacity()`
  exactness after every operation, that the exhaustion throw names retirement,
  and that `clear()` revives every retired slot. Self-controlling.
- Twelve tests covering `remainingCapacity()` exactness, both exhaustion
  messages, `clear()` semantics (pre-clear handles rejected, counts reset,
  buffers reused), the rejected `onRetire`, and checked-mode `join` / `idx`.
- Benchmark **Workload 4 (reset & refill)**: `clear()` reuse vs. a fresh
  `new Arena()` vs. `Map.clear()` vs. `Array.length = 0`. `clear()` resets in
  place allocation-free, several times faster than reallocating a fresh arena.

### Changed

- **`spawn()`'s exhaustion message now names the cause** (AR-05). It reports
  `capacity`, `activeCount`, and `retiredCount` inline, and when slots have
  retired it says so and points at `decisions/0001` rather than throwing a bare
  `"out of memory"` while `activeCount === 0`. The string still contains
  `"out of memory"`, so existing `/out of memory/` matchers are unaffected. Built
  in a cold `_exhausted()` helper; spawn()'s allocation path is unchanged.
- `Arena.d.ts`: the constructor gains the optional `{ checked?: boolean }`;
  `remainingCapacity()` and `clear()` are typed; `JoinPlan` and `idx()` document
  their checked-mode behavior.
- **README and `llms.txt` reconciled with the code** (AR-08, pulled forward from
  R4). Fixes a standing documentation error -- `SparseSet.dense` was still typed
  `Uint32Array` in the README though it has been `Int32Array` since 1.4.1 --
  documents `remainingCapacity()` / `clear()` / checked mode / schema validation,
  corrects the test count (41 -> 81) and the `verify` command, adds the
  `npm run torture` gate and the reset benchmark, and updates the "~190 lines"
  figure. The README method reference now matches the shipped surface.

### Notes

- **No `onRetire` callback** (rejected in writing; see
  [`decisions/0004`](decisions/0004-retirement-observability-and-clear.md)). A
  callback into user code from the despawn path is the wrong shape;
  `retiredCount` plus `remainingCapacity()` is the whole contract. Passing an
  `onRetire` option is silently inert.
- Hot paths unchanged: spawn's allocation path, `despawn`, `isAlive`, `add`,
  `has`, `remove`, and the prototype `idx()` are byte-for-byte identical (proven
  by diff). Phases A-F of the torture gate stay green at `maxMajor: 0`; `clear()`
  holds buffer identity across the reset.
- Docs reconciliation (AR-08) ships here rather than in a separate R4 pass, so
  the released README documents this version's surface and no longer carries the
  stale `dense` type or test counts.

## [1.5.0] - 2026-07-28

Schema validation and data hardening. A schema that lies about its field types
is now rejected at registration instead of silently voiding the zero-GC
guarantee. All validation is on the cold registration path; the hot loop is
untouched.

### Added

- **Schema validation in `registerComponent()` / `SparseSet`** (AR-03). Every
  field type must be one of the nine numeric TypedArray constructors
  (`Int8Array`, `Uint8Array`, `Uint8ClampedArray`, `Int16Array`, `Uint16Array`,
  `Int32Array`, `Uint32Array`, `Float32Array`, `Float64Array`). Anything else --
  `Array` (which used to produce a polymorphic, GC-visible sparse array),
  `Object` (a boxed `Number` that swallowed writes), `Function`,
  `SharedArrayBuffer`, `BigInt64Array` / `BigUint64Array` (numeric SoA is stored
  as `Number`, which a BigInt view rejects), a string, `null`, `undefined`, or a
  plain object -- throws a library error naming the offending key and describing
  what was passed. Runs once per component at startup; zero hot-path cost.
- **Owner + capacity validation on direct `SparseSet` construction** (AR-10).
  The constructor now requires an `Arena` owner and `maxEntities ===
  arena.capacity`; a mismatch throws instead of silently discarding out-of-range
  writes and leaking an unregistered (never-despawn-cleaned) set.
- Eight tests covering the nine accepted types, ten rejected types, the empty
  schema / `registerTag()` allowance, `__proto__` / symbol keys, `toString` /
  `constructor` field names, the null prototype, and rogue `SparseSet`
  construction. See
  [`decisions/0003-schema-validation.md`](decisions/0003-schema-validation.md).

### Changed

- **`comp.data` is now an `Object.create(null)` bag, not a plain `{}`** (AR-04).
  Consequences: `toString` / `constructor` are usable component field names
  (previously they collided with inherited `Object.prototype` members); a
  `__proto__` key in a schema literal now throws (previously it set the
  prototype and silently produced a component missing that field); symbol keys
  throw. Migration: code that read `data === {}` as literally-a-plain-object, or
  relied on `data.hasOwnProperty` / inherited `data.toString`, must adjust --
  `data` has no prototype. The docs' "`data === {}`" wording is corrected to "an
  empty null-prototype object" for tags.
- `Arena.d.ts`: `registerComponent` and the `SparseSet` constructor document the
  new `@throws`; `registerTag`'s `data === {}` note corrected.

### Notes

- Hot paths unchanged. `remove()`'s body is byte-for-byte identical; it iterates
  `data` with `for...in`, and `data`'s new null prototype only shortens that
  chain. Measured: ~36 ns/op (best) removing over a three-field component on a
  100k-entity arena. Phases A-E of the torture gate remain green at
  `maxMajor: 0`.
- AR-11 (a `checked: true` mode making `idx()` on an unattached entity throw) was
  considered and DEFERRED: any form of it adds a branch to the `idx()` fast path
  even when off. Recorded in decision 0003 as a separate future decision.

## [1.4.1] - 2026-07-28

A silent-corruption fix. Every `SparseSet` operation broke once a slot reached
generation 2048, on a package shipped to npm. If you run `@zakkster/lite-arena`
in a system that recycles entities steadily -- particles, bullets, anything with
per-frame churn -- upgrade.

### Fixed

- **Sign-bit corruption across half of every slot's generation range.** An
  entity handle is `(gen << 20) | index`, a SIGNED 32-bit int that goes NEGATIVE
  at generation 2048. `SparseSet.dense` was a `Uint32Array`, which stored the
  unsigned bit pattern while the caller held the negative handle, so the
  membership compare `dense[i] === entity` was ALWAYS false for `gen >= 2048`.
  Consequences, all silent: `has()` returned false for a live attached entity,
  `add()` appended a duplicate on every call, `remove()` could not detach, and
  `despawn()` returned `true` while its cascade removed nothing -- leaving the
  documented hot loop `dense[0..count)` full of dead and duplicated entities. A
  slot recycled once per frame at 60 fps hits generation 2048 in ~34 seconds,
  and the LIFO free list recycles hot slots first, so steady spawn/despawn
  workloads reach it routinely. The fix is one type: `dense` is now an
  `Int32Array` (in the constructor and in the `reserve()` grow path), so the
  stored and compared forms share signedness across the full range 1..4095. See
  [`decisions/0002-signed-handle-container.md`](decisions/0002-signed-handle-container.md),
  which also records why the `spawn()`-returns-`>>> 0` alternative was rejected
  (it boxes high handles as heap doubles, adding an allocation to the spawn
  path).
- **A false-confidence regression test.** The test named
  `high-generation handles work correctly even when their bit pattern is
  negative` asserted only `isAlive`/`despawn` on an arena with ZERO components
  registered, so the cascade was a no-op and it passed green while the entire
  SparseSet layer was broken. It now registers three components and exercises
  `add` (stable + idempotent), `has`, `idx`, `remove`, and the `despawn` cascade
  over a sign-bit-set handle. It fails against a `Uint32Array` `dense` and passes
  against `Int32Array`, with a comment forbidding a trim back to the old shape.
- **`package.json` metadata pointed at the wrong project.** `homepage`,
  `repository`, and `bugs` all resolved to `lite-scheduler`, so the npm page,
  `npm repo`, and `npm bugs` sent users -- and any filed issue -- to another
  package. All three now point at `lite-arena`.
- **Two dead demo links.** README (two spots) and `llms.txt` linked
  `example/demo.html`; the file lives at `demo/demo.html`. Corrected.

### Changed

- `SparseSet.dense` is a documented public member, and its TypeScript type in
  `Arena.d.ts` changes from `Uint32Array` to `Int32Array`. Migration: reading a
  handle out of `dense` and passing it straight back to the API is unaffected;
  do NOT copy `dense` into a `Uint32Array` view or apply `>>> 0` to a value read
  from it -- the handle is signed.

### Added

- Torture **Phase E (handle-space sweep)**: for generations bracketing the sign
  bit -- {1, 2047, 2048, 2049, 4094, 4095} -- drives a slot to that exact
  generation and asserts the full SparseSet contract (add stable/idempotent,
  has, idx, remove, count-to-zero, and a despawn cascade across three
  components), swept over many slot indices. It exits non-zero if `dense` is ever
  reverted to `Uint32Array`, so it is its own control. (Named E, not D: Phase D
  is the pre-existing 1.4.0 reserve gate; renaming it would falsify that entry.)

### Notes

- Hot paths are untouched. `Int32Array` and `Uint32Array` have identical
  load/store cost; the `spawn` / `despawn` / `isAlive` / `idx` bodies are
  otherwise byte-for-byte unchanged, and the Phase B iteration budget still
  passes at `maxMajor: 0`.

## [1.4.0] - 2026-07-27

An explicit, opt-in capacity escape hatch. The arena still never auto-grows --
`spawn()` at capacity throws exactly as before -- but a caller who KNOWS they are
between frames can now grow the universe loudly and on purpose.

### Added

- **`arena.reserve(newCapacity)`** -- the ONLY way the arena grows, and only
  when asked. Reallocates every backing buffer (the arena's `generations` /
  `freeList` and each component's `dense` + every `data.*`), copying live
  contents, so every handle, every component membership, and every dense index
  is preserved. Grow-only: `newCapacity <= capacity` is a defined no-op that
  returns `false`; a real grow returns `true`. Throws on a non-integer or a
  value above the 20-bit ceiling (`1048575`). Cold, between-frames path only.
- `reserve(newCapacity): boolean` in `Arena.d.ts`, with the stale-reference
  caveat documented in the type.
- Torture Phase D: fill to capacity, `reserve()` to grow between "frames" (a
  legitimate cold-path allocation), then run the hot tick over the grown arrays.
  Gated at `maxMajor: 0` -- proof that growth is a one-time cold cost and never
  leaks into the hot loop.
- Nine `reserve` tests: a grow oracle (live entities / memberships / SoA values
  all preserved), spawn-at-capacity-still-throws (no auto-grow), spawning into
  the freshly reserved region, free-list integrity across a grow, and an
  explicit check that hoisted `data.x` / `dense` refs point at the OLD buffer
  afterward (the documented footgun).

### Changed

- README FAQ "why no auto-grow" now points at `reserve()` as the explicit,
  between-frames alternative, with the re-hoist caveat and a code sample.
- `llms.txt` API surface and invariants document `reserve()` and the
  never-auto-grow guarantee.

### Notes

- Hot paths are untouched: `spawn()`, `despawn()`, `isAlive()`, and `idx()`
  bodies are byte-for-byte identical to 1.3.0. `reserve()` is a new cold method;
  nothing on any hot path reaches it, and `spawn()` never calls it.
- STALE REFERENCES BY DESIGN: after `reserve()` returns `true`, any typed-array
  reference hoisted before the call (`const x = comp.data.x`) points at the old,
  discarded buffer. Re-read it. This is exactly why growth is explicit and
  between-frames -- an implicit grow would invalidate such refs mid-frame.

## [1.3.0] - 2026-07-27

First-class tag components and a rarest-first join planner. Both formalize
patterns the README already recommended, WITHOUT adding a query API, a callback
iterator, or any per-iteration allocation. The hot loop stays the caller's.

### Added

- **`arena.registerTag()`** -- registers a zero-size tag component: a
  `SparseSet` whose `data` is an empty object, tracking membership only. Exactly
  `registerComponent({})` given a name so the intent reads at the call site. Use
  `add` / `has` / `remove` and iterate `dense[0..count)`; tags clear
  automatically on `despawn`.
- **`arena.join(a, b)`** -- a cold-path planner for a two-component join. Reads
  both counts and returns `{ driver, other, count }` with the smaller-count
  component as `driver`, so the caller iterates the rarer set and `has()`-checks
  the other. It is NOT a query API and does NOT iterate -- it hands back
  references so the caller writes the tight loop. It allocates nothing: the
  returned object is a scratch reused across calls, owned by the arena (consume
  it, or start your loop, before the next `join()` on the same arena).
- `JoinPlan` type in `Arena.d.ts`; `registerTag()` / `join()` fully typed.
- Torture Phase C: `arena.join()` called 200k times in a loop is gated at
  `maxMajor: 0` to prove the join path allocates zero bytes.
- Tag and join stress tests, plus a guard test asserting no `query()` /
  `forEach()` / `each()` API exists (NON-GOAL enforcement).

### Changed

- `demo/demo.html`: a ~3% subset of particles now carries a `registerTag()`
  marker, highlighted each frame via `arena.join()` (rarest-first). Also fixed
  the module import to point at `../Arena.js` (was `../Arena.d.ts`).

### Notes

- Hot paths are untouched: `isAlive()` and `idx()` bodies are byte-for-byte
  identical to 1.2.0. `join()` is called once per system (cold); the loop it
  enables is the caller's and stays allocation-free.

## [1.2.0] - 2026-07-27

Generational-rollover decision session. Full rationale and the rejected
alternatives (LEAVE, WIDEN) are recorded in
[`decisions/0001-generational-rollover.md`](decisions/0001-generational-rollover.md).

### Changed

- **Generational rollover is now fail-closed.** The 12-bit generation counter
  issues 4095 live generations per slot. Previously, the counter wrapped after
  4096 despawn cycles on a single slot and a stale handle from cycle 0 would
  alias as valid again -- a fail-**open** hole on the safe (`isAlive` / `has`)
  path. Now, on the despawn that would exhaust a slot's generations, the slot is
  **permanently retired**: poisoned to a generation one bit above the handle
  range and withdrawn from the free list, so it is never recycled and no handle
  can ever alias. The change lives entirely on the `despawn` **cold** path;
  `isAlive()` and `idx()` hot bodies are byte-for-byte unchanged, and the handle
  stays a 32-bit SMI with the same 20-bit index / 12-bit generation split (max
  1,048,575 entities is unchanged).

### Added

- `arena.retiredCount` (read-only): number of slots retired by generation
  exhaustion. `0` on any realistic workload; a non-zero value signals the
  adversarial-churn regime and bounded, documented capacity attrition.
- `decisions/0001-generational-rollover.md`: the decision record (context, the
  three options with exact bit/perf costs, the call, and the trade).
- Named boundary test
  `Arena: generational handles > retires a slot at generation exhaustion (no ABA alias)`
  asserting the exact documented outcome (slot retires, `retiredCount === 1`,
  no alias of the first handle, `spawn()` throws at exhaustion).

### Migration

- Behaviour change under adversarial churn only: a slot spawned/despawned 4095
  times now retires instead of aliasing. On such a slot, `spawn()` surfaces the
  withdrawal as the usual "out of memory" throw one cycle earlier than the old
  aliasing behaviour. Realistic workloads (entities living >= 1 frame) are
  unaffected -- retirement never fires, and the two behaviours are otherwise
  identical.

## [1.1.0] - 2026-07-27

### Added

- `test/torture.mjs` -- a standalone gate wired to the real `Arena.js` entry.
  `node --expose-gc test/torture.mjs` prints exactly `ok` (exit 0) on pass and
  exits non-zero on failure. It gates two independent properties:
  - **Retention (Phase A).** 4096 create/dispose cycles: spawn entities, attach
    three components, despawn all. A pass requires both `arena.activeCount` and
    an external `@zakkster/lite-leak` `tracker.size()` to return to 0. Each
    tracked resource is keyed by the raw 32-bit slot (a primitive) with a
    no-op release, so the FinalizationRegistry held value never pins its target.
  - **GC budget (Phase B).** Pre-spawn to capacity outside the loop, then run a
    hot tick over `dense[0..count)` (typed-array reads/writes only, no `idx()`
    safety, no allocation) for >= 200k iterations. The window is measured by
    `@zakkster/lite-gc-profiler` and gated with
    `checkNoGc(summary, { maxMajor: 0, maxPauseMs: 4 })`. The summary is read
    only after an awaited `settle()` tick, so the gate never passes on an empty
    observation window.
- Leaky control: `ARENA_TORTURE_LEAK=1 node --expose-gc test/torture.mjs` skips
  every despawn, leaving the retention oracles non-zero and forcing a non-zero
  exit -- proof that the gate can fail, so a pass means something.
- `@zakkster/lite-gc-profiler` and `@zakkster/lite-leak` as **devDependencies**.
  `Arena.js` keeps zero runtime dependencies.
- `npm run torture` script; `npm run verify` now also runs the torture gate.

### Changed

- `npm test` now scopes to `test/*.test.js` so the standalone torture gate,
  which requires `--expose-gc` and calls `process.exit`, is not swept into the
  default `node --test` discovery. Run it via `npm run torture`.

## [1.0.2]

- Initial published ECS: generational handles, SoA sparse sets, swap-and-pop,
  zero-allocation hot paths.
