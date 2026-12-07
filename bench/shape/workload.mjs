// @zakkster/lite-arena -- shape-set lane workload (bench/shape/run.sh; REPORTED, M-101).
// Builds the six arena kinds of the mixed-call-site bench (bench/f2/mixed-child.mjs:52-57: plain, ix0, ixHi,
// ixBoth, checked, checkedIx), two passes, so that shape-diff `--fn Arena,ixInstall --include-transitions` reads
// the map events of the two shape-writing doors: the Arena constructor and ixInstall.
// Per arena ONE call each: spawn, setFlags, hasFlags, clearFlags (+ the Hi twins where registerFlagsHi ran),
// despawn. No registerTag / registerComponent / joinN / reserve and no Array push in this file.
// The sink is an int32 fold of the handles and the hasFlags results only, kept in one Int32Array slot. It never
// reads own keys: the runner's --control adds an own key to the arena and must keep the sink.
// Every build runs byte-identical workload code; only the imported Arena.js differs.
//
// MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
const CAP = 64;
const PASSES = 2;
const KINDS = 6;
const NAMES = ['f0'];
const INDEXED = { indexed: NAMES };
const CHECKED = { checked: true };
const SINK = new Int32Array(1);

// kind: 0 plain | 1 ix0 (word-0 indexed) | 2 ixHi (Hi-only indexed) | 3 ixBoth | 4 checked | 5 checkedIx
function shapeKind(Arena, kind) {
    const checked = kind === 4 || kind === 5;
    const a = checked ? new Arena(CAP, CHECKED) : new Arena(CAP);
    const ix0 = kind === 1 || kind === 3 || kind === 5;
    const F = ix0 ? a.registerFlags(NAMES, INDEXED) : a.registerFlags(NAMES);
    const hi = kind === 2 || kind === 3;
    const H = hi ? a.registerFlagsHi(NAMES, INDEXED) : F;
    const e = a.spawn();
    SINK[0] = (Math.imul(SINK[0], 31) + e) | 0;
    a.setFlags(e, F.f0);
    SINK[0] = (Math.imul(SINK[0], 31) + (a.hasFlags(e, F.f0) ? 1 : 0)) | 0;
    a.clearFlags(e, F.f0);
    if (hi) {
        a.setFlagsHi(e, H.f0);
        SINK[0] = (Math.imul(SINK[0], 31) + (a.hasFlagsHi(e, H.f0) ? 1 : 0)) | 0;
        a.clearFlagsHi(e, H.f0);
    }
    a.despawn(e);
}

export function run(Arena) {
    SINK[0] = 0;
    for (let pass = 0; pass < PASSES; pass++) {
        for (let kind = 0; kind < KINDS; kind++) shapeKind(Arena, kind);
    }
    return SINK[0];
}
