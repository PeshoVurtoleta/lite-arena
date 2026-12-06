// a5-settle.mjs -- the A5 arrayBuffers RETENTION gate's settle and its child runner (DECISIONS M-82, M-83).
// Test tooling only: not shipped. No side effects at import (two functions and four constants).
//
// settledArrayBuffers(gc, read?, cap?) -- full gc() plus a real timer yield, repeated until `read()` (default:
//   process.memoryUsage().arrayBuffers) returns the same value SETTLE_K times in a row. Fails CLOSED: gc not a
//   function -> TypeError; never settles within `cap` reads -> Error naming the last reads. Never returns an
//   unsettled value. K = 4, 5 ms, cap 200 reads (burstA2 settle-probe, .handoff evidence; not read here).
//
// runA5Child(mode) -- runs test/fixtures/a5-retention-child.mjs <mode> in its own `node --expose-gc` process
//   (cwd = package root, env = process.env minus NODE_OPTIONS, LITE_ARENA_PATH kept, 30 s timeout) and returns
//   its one result line { mode, before, after, delta, sink, reads }. Fails CLOSED (throws, with the child's
//   stdout and stderr in the message) on: a spawn error or timeout, a signal, a nonzero exit, stdout that is not
//   exactly one JSON line, a missing or non-integer field, delta !== after - before, or a mode echo mismatch.
//   A relative LITE_ARENA_PATH is refused before spawning (the child's cwd is the package root, not the caller's);
//   an empty one is unset, as in the test files and the child.

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';

export const SETTLE_K = 4;
export const SETTLE_MS = 5;
export const SETTLE_CAP = 200;
// Bytes the retain control holds across its window; the parent asserts delta === A5_R exactly.
export const A5_R = 65536;

const readArrayBuffers = () => process.memoryUsage().arrayBuffers;

export async function settledArrayBuffers(gc, read = readArrayBuffers, cap = SETTLE_CAP) {
    if (typeof gc !== 'function') throw new TypeError('settledArrayBuffers: gc is not a function (run under --expose-gc)');
    const last = [];
    let run = 0;
    for (let i = 0; i < cap; i++) {
        gc();
        await new Promise((r) => setTimeout(r, SETTLE_MS));
        const cur = read();
        run = last.length > 0 && cur === last[last.length - 1] ? run + 1 : 1;
        last.push(cur);
        if (last.length > SETTLE_K) last.shift();
        if (run >= SETTLE_K) return cur;
    }
    throw new Error('arrayBuffers never settled in ' + cap + ' reads (last: ' + last.join(', ') + ')');
}

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const CHILD = fileURLToPath(new URL('../fixtures/a5-retention-child.mjs', import.meta.url));
const FIELDS = ['before', 'after', 'delta', 'sink', 'reads'];

export function runA5Child(mode) {
    const lap = process.env.LITE_ARENA_PATH;
    if (lap !== undefined && lap !== '' && !isAbsolute(lap)) throw new Error('a5 child ' + mode + ': LITE_ARENA_PATH must be absolute, got ' + JSON.stringify(lap));
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    const r = spawnSync(process.execPath, ['--expose-gc', CHILD, mode], {
        cwd: ROOT, env, timeout: 30000, encoding: 'utf8', maxBuffer: 1 << 20,
    });
    const out = typeof r.stdout === 'string' ? r.stdout : '';
    const err = typeof r.stderr === 'string' ? r.stderr : '';
    const fail = (why) => new Error('a5 child ' + mode + ': ' + why + '\n  stdout: ' + JSON.stringify(out) + '\n  stderr: ' + JSON.stringify(err));
    if (r.error) throw fail('spawn error ' + r.error.message);
    if (r.signal !== null) throw fail('killed by ' + r.signal);
    if (r.status !== 0) throw fail('exit ' + r.status);
    const lines = out.split('\n');
    if (lines.length !== 2 || lines[1] !== '' || lines[0] === '') throw fail('stdout is not exactly one line');
    let o;
    try { o = JSON.parse(lines[0]); } catch (e) { throw fail('stdout is not JSON (' + e.message + ')'); }
    if (o === null || typeof o !== 'object' || Array.isArray(o)) throw fail('result is not a plain object');
    if (o.mode !== mode) throw fail('mode echo ' + JSON.stringify(o.mode) + ', want ' + JSON.stringify(mode));
    for (const k of FIELDS) if (!Number.isInteger(o[k])) throw fail('field ' + k + ' is not an integer');
    if (o.delta !== o.after - o.before) throw fail('delta ' + o.delta + ' !== after - before ' + (o.after - o.before));
    return o;
}
