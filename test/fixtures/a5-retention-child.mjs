// a5-retention-child.mjs -- the A5 arrayBuffers RETENTION rows, each in a dedicated process (DECISIONS M-83).
// Run by test/tools/a5-settle.mjs runA5Child(mode) as `node --expose-gc a5-retention-child.mjs <mode>`; nothing
// else belongs in this heap (no earlier tests, no runner writes). Writes NOTHING until the end, then exactly one
// JSON line to stdout: { mode, before, after, delta, sink, reads }. Any throw: one line { mode, error }, exit 1.
// Arena is imported honoring LITE_ARENA_PATH exactly as the flags-indexed test files do.
//
// Modes (seeds, CAP0, W0 / HI and the op mix are the in-process A5 rows' values, unchanged):
//   a5-word0 / a5-hi           warm-up 30,000 ops, settle, 100,000 ops, settle (the parent asserts delta 0)
//   retain-word0 / retain-hi   the same, plus an A5_R-byte ArrayBuffer held across the window (delta === A5_R)
// `sink` is the 100,000-op window's sink; the parent asserts it exactly (186145 word 0 / 896683 Hi), so a skipped or
// shortened window is red (M-84).
// The arena stays reachable (KEEP) until the `after` settle has returned, so its own columns can never be
// collected inside the window.

import { pathToFileURL } from 'node:url';
import { settledArrayBuffers, A5_R } from '../tools/a5-settle.mjs';

const MODES = ['a5-word0', 'a5-hi', 'retain-word0', 'retain-hi'];
const KEEP = [];
let Arena = null;                     // set by main() from the build under test
const HELD = [];

// ---- helpers: bodies identical to test/flags-indexed.test.js / test/flags-indexed-hi.test.js ----
// mulberry32: 32-bit-exact seeded PRNG (Math.imul / >>> 0 only).
function mulberry32(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return (t ^ (t >>> 14)) >>> 0;
    };
}
const NAMES = Array.from({ length: 32 }, (_, i) => 'n' + i);
const optOf = (bits) => (bits.length === 0 ? undefined : { indexed: bits.map((b) => NAMES[b]) });
const CAP0 = 4096;
const W0 = [0, 5, 31];
const HI = [0, 31];

function mkArena(cap, w0Bits, hiBits, extra) {
    const a = new Arena(cap, extra);
    const F = a.registerFlags(NAMES, optOf(w0Bits));
    let H = null;
    if (hiBits !== null) H = a.registerFlagsHi(NAMES, optOf(hiBits));
    return { a, F, H };
}

function a5Ops(a, F, H, n, seed) {
    const r = mulberry32(seed);
    const flags0 = [F.n0, F.n5, F.n31];
    const hs = new Int32Array(a.capacity);
    let nLive = 0, sink = 0;
    for (let i = 0; i < n; i++) {
        const x = r();
        const k = x % 8;
        if (k === 0 && nLive < hs.length) { hs[nLive++] = a.spawn(); }
        else if (k === 1 && nLive > 0) { const j = (x >>> 4) % nLive; a.despawn(hs[j]); hs[j] = hs[--nLive]; }
        else if (k === 2 && nLive > 0) { a.setFlags(hs[(x >>> 4) % nLive], r() | 0); }
        else if (k === 3 && nLive > 0) { a.clearFlags(hs[(x >>> 4) % nLive], r() | 0); }
        else if (k === 4 && H !== null && nLive > 0) { a.setFlagsHi(hs[(x >>> 4) % nLive], r() | 0); }
        else if (k === 5) { sink += a.flagCount(flags0[(x >>> 4) % 3]); if (H !== null) sink += a.flagCountHi(H.n31); }
        else if (k === 6) {
            const f = flags0[(x >>> 4) % 3];
            for (let h = a.firstFlagged(f), c = 0; h !== -1 && c < 8; h = a.nextFlagged(f, h), c++) sink += h & 1;
            if (H !== null) for (let h = a.firstFlaggedHi(H.n0), c = 0; h !== -1 && c < 8; h = a.nextFlaggedHi(H.n0, h), c++) sink += h & 1;
        }
        else if (k === 7 && nLive > 0) { a.clearFlags(hs[(x >>> 4) % nLive], -1); if (H !== null) a.clearFlagsHi(hs[(x >>> 4) % nLive], -1); }
    }
    return sink;
}

async function main(mode) {
    if (!MODES.includes(mode)) throw new Error('unknown mode ' + JSON.stringify(mode) + ' (want one of ' + MODES.join(', ') + ')');
    const gc = globalThis.gc;
    if (typeof gc !== 'function') throw new Error('gc missing: the child must run under --expose-gc');
    ({ Arena } = await import(process.env.LITE_ARENA_PATH
        ? pathToFileURL(process.env.LITE_ARENA_PATH).href
        : '../../Arena.js'));
    const hi = mode.endsWith('-hi');
    let reads = 0;
    const read = () => { reads++; return process.memoryUsage().arrayBuffers; };
    const { a, F, H } = mkArena(CAP0, W0, hi ? HI : null);
    KEEP.push(a);
    a5Ops(a, F, H, 30000, hi ? 0xA6A6 : 0xA5A5);        // warm-up (JIT + any lazy one-time state)
    const before = await settledArrayBuffers(gc, read);
    const sink = a5Ops(a, F, H, 100000, hi ? 0x6A6A : 0x5A5A);
    if (mode.startsWith('retain-')) HELD.push(new ArrayBuffer(A5_R));
    const after = await settledArrayBuffers(gc, read);
    KEEP.length = 0;
    HELD.length = 0;
    return { mode, before, after, delta: after - before, sink, reads };
}

const mode = process.argv[2];
try {
    process.stdout.write(JSON.stringify(await main(mode)) + '\n');
} catch (e) {
    process.stdout.write(JSON.stringify({ mode, error: String(e && e.stack || e) }) + '\n');
    process.exitCode = 1;
}
