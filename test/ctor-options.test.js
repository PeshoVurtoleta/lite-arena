/**
 * @zakkster/lite-arena -- PLAN-C-options (FILLER 36 / Group C): Arena ctor options hardening.
 * Expected values come from the planner ASSERTIONS A1-A8 (R = must FAIL on 1a5687e, P = parity,
 * passes on 1a5687e by design), never from running the build under test. A9 lives in Arena.test.js.
 *
 * Run: `node --test test/ctor-options.test.js`
 * Control: LITE_ARENA_PATH=/abs/path/Arena.js node --test test/ctor-options.test.js
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mod = await import(process.env.LITE_ARENA_PATH
    ? pathToFileURL(process.env.LITE_ARENA_PATH).href
    : '../Arena.js');
const { Arena } = mod;

const ONLY = 'lite-arena: Arena options accept only "checked"; got ';
const PLAIN = 'lite-arena: Arena options must be a plain object (prototype Object.prototype or null), got ';
const BOOL = 'lite-arena: Arena options.checked must be true or false, got ';
const exact = (msg) => ({ name: 'Error', message: msg });

// ---------------------------------------------------------------- case tables (fresh bag per call)
function nonEnum() {
    const o = {};
    Object.defineProperty(o, 'x', { value: 1, enumerable: false });
    return o;
}
function nullProto(o) { return Object.assign(Object.create(null), o); }
function f() {}

const A1 = [
    ['{checkd:true}', () => ({ checkd: true }), 'checkd'],
    ['{checked,extra}', () => ({ checked: true, extra: 1 }), 'extra'],
    ['{[Symbol(s)]:1}', () => ({ [Symbol('s')]: 1 }), 'Symbol(s)'],
    ['own non-enumerable x', nonEnum, 'x'],
    ['false', () => false, 'boolean'],
    ['0', () => 0, 'number'],
    ["''", () => '', 'string'],
    ['[true]', () => [true], 'object'],
    ['function f', () => f, 'f'],
    ['inline arrow', () => () => {}, 'an anonymous function'],
    ['1n', () => 1n, 'bigint'],
];
const A2 = [
    ['Object.create({checked:true})', () => Object.create({ checked: true }), 'an object with a custom prototype'],
    ['class Opts instance', () => new (class Opts { constructor() { this.checked = true; } })(), 'a Opts'],
    ['other-realm object', () => vm.runInNewContext('({checked:true})'), 'an Object from another realm'],
];
const A3 = [
    ['1', () => ({ checked: 1 }), 'number'],
    ['0', () => ({ checked: 0 }), 'number'],
    ["'true'", () => ({ checked: 'true' }), 'string'],
    ['null', () => ({ checked: null }), 'null'],
    ['{}', () => ({ checked: {} }), 'object'],
    ['new Boolean(true)', () => ({ checked: new Boolean(true) }), 'object'],
    ['Symbol()', () => ({ checked: Symbol() }), 'symbol'],
    ['1n', () => ({ checked: 1n }), 'bigint'],
    ['Boolean fn', () => ({ checked: Boolean }), 'Boolean'],
    ['getter returning 1', () => ({ get checked() { return 1; } }), 'number'],
    ['null-proto checked:1', () => nullProto({ checked: 1 }), 'number'],
];

// Run fn with globalThis.Uint32Array swapped for a counting subclass; restore in finally.
function counting(fn) {
    const Orig = globalThis.Uint32Array;
    let n = 0;
    class Counting extends Orig { constructor(...a) { n++; super(...a); } }
    let err = null;
    globalThis.Uint32Array = Counting;
    try { fn(); } catch (e) { err = e; } finally { globalThis.Uint32Array = Orig; }
    return { n, err };
}

// ---------------------------------------------------------------- A1 / A2 / A3
test('A1 R: unknown keys and non-objects throw the exact "accept only" text', () => {
    for (const [label, mk, k] of A1) {
        assert.throws(() => new Arena(8, mk()), exact(ONLY + k), label);
    }
});

test('A2 R: non-plain prototypes throw the exact "plain object" text', () => {
    for (const [label, mk, d] of A2) {
        assert.throws(() => new Arena(8, mk()), exact(PLAIN + d), label);
    }
});

test('A3 R: non-boolean checked throws the exact "true or false" text', () => {
    for (const [label, mk, d] of A3) {
        assert.throws(() => new Arena(8, mk()), exact(BOOL + d), label);
    }
});

// ---------------------------------------------------------------- A4
test('A4a P: the maxEntities error wins over a bad options bag', () => {
    const base = 'lite-arena: maxEntities must be an integer in [1, 1048575], got ';
    assert.throws(() => new Arena(0, { checkd: true }), exact(base + '0'));
    assert.throws(() => new Arena(1.5, false), exact(base + '1.5'));
});

test('A4b R: every A1-A3 input throws with 0 Uint32Array constructions', () => {
    for (const [label, mk] of [...A1, ...A2, ...A3]) {
        const bag = mk();
        const { n, err } = counting(() => new Arena(8, bag));
        assert.ok(err instanceof Error, 'must throw: ' + label);
        assert.equal(n, 0, 'constructions before the throw: ' + label);
    }
});

test('A4b R: a throwing checked getter rejects with 0 Uint32Array constructions', () => {
    const bag = { get checked() { throw new Error('boom'); } };
    const { n, err } = counting(() => new Arena(8, bag));
    assert.ok(err instanceof Error && /boom/.test(err.message), 'rejects /boom/');
    assert.equal(n, 0);
});

test('A4c P: a checked getter is read exactly once', () => {
    let n = 0;
    const a = new Arena(8, { get checked() { n++; return true; } });
    assert.equal(n, 1);
    assert.equal(a._checked, true);
});

// ---------------------------------------------------------------- A5
const TRAPS = ['getPrototypeOf', 'setPrototypeOf', 'isExtensible', 'preventExtensions',
    'getOwnPropertyDescriptor', 'defineProperty', 'has', 'get', 'set', 'deleteProperty',
    'ownKeys', 'apply', 'construct'];

function spy(target) {
    const log = [];
    const handler = {};
    for (const t of TRAPS) {
        handler[t] = (tg, ...rest) => {
            const key = (t === 'get' || t === 'getOwnPropertyDescriptor') ? ':' + String(rest[0]) : '';
            log.push(t + key);
            return Reflect[t](tg, ...rest);
        };
    }
    return { proxy: new Proxy(target, handler), log, handler };
}
const gets = (log) => log.filter((s) => s.startsWith('get:')).length;

test('A5a R: Proxy({checked:true}) trap log is exactly ownKeys, getPrototypeOf, gOPD:checked, get:checked', () => {
    const { proxy, log } = spy({ checked: true });
    const a = new Arena(8, proxy);
    assert.deepEqual(log, ['ownKeys', 'getPrototypeOf', 'getOwnPropertyDescriptor:checked', 'get:checked']);
    assert.equal(gets(log), 1);
    assert.equal(a._checked, true);
});

test('A5b R: Proxy({}) logs the first three only, 0 gets, unchecked', () => {
    const { proxy, log } = spy({});
    const a = new Arena(8, proxy);
    assert.deepEqual(log, ['ownKeys', 'getPrototypeOf', 'getOwnPropertyDescriptor:checked']);
    assert.equal(gets(log), 0);
    assert.equal(a._checked, false);
});

test('A5c R: Proxy({checkd:true}) logs [ownKeys] then throws the A1 text', () => {
    const { proxy, log } = spy({ checkd: true });
    assert.throws(() => new Arena(8, proxy), exact(ONLY + 'checkd'));
    assert.deepEqual(log, ['ownKeys']);
});

// NOTE: the old build also throws a TypeError here (its options.checked get hits the revoked proxy), so this
// row is P in effect although the plan lists it under A5 (R).
test('A5d P: a revoked proxy throws a TypeError with 0 traps logged', () => {
    const { proxy, log, handler } = spy({ checked: true });
    const r = Proxy.revocable({ checked: true }, handler);
    r.revoke();
    assert.throws(() => new Arena(8, r.proxy), TypeError);
    assert.deepEqual(log, []);
    assert.ok(proxy);
});

// ---------------------------------------------------------------- A6
test('A6a R: an inherited Object.prototype.checked is ignored (own-key read only)', () => {
    Object.prototype.checked = true;
    try {
        const a = new Arena(8, {});
        assert.equal(a._checked, false);
        assert.equal(a.isAlive(0x80000000), false);
    } finally {
        delete Object.prototype.checked;
    }
});

test('A6b P: new Arena(8) stays unchecked with Object.prototype.checked set', () => {
    Object.prototype.checked = true;
    try {
        const a = new Arena(8);
        assert.equal(a._checked, false);
        assert.equal(a.isAlive(0x80000000), false);
    } finally {
        delete Object.prototype.checked;
    }
});

// ---------------------------------------------------------------- A7
const getter = (v) => ({ get checked() { return v; } });
// [label, args, expected _checked]. args [] = the options argument omitted entirely.
const A7 = [
    ['omitted', [], false],
    ['undefined', [undefined], false],
    ['null', [null], false],
    ['{}', [{}], false],
    ['{checked:true}', [{ checked: true }], true],
    ['{checked:false}', [{ checked: false }], false],
    ['{checked:undefined}', [{ checked: undefined }], false],
    ['Object.create(null)', [Object.create(null)], false],
    ['null-proto true', [nullProto({ checked: true })], true],
    ['null-proto false', [nullProto({ checked: false })], false],
    ['frozen {checked:true}', [Object.freeze({ checked: true })], true],
    ['own non-enumerable checked:true', [Object.defineProperty({}, 'checked', { value: true })], true],
    ['getter true', [getter(true)], true],
    ['getter false', [getter(false)], false],
    ['getter undefined', [getter(undefined)], false],
    ['JSON.parse true', [JSON.parse('{"checked":true}')], true],
    ['Proxy({checked:true})', [new Proxy({ checked: true }, {})], true],
    ['Proxy({})', [new Proxy({}, {})], false],
];

function mkArena(M, args) { return new M.Arena(8, ...args); }

for (const [label, args, want] of A7) {
    test(`A7 P absolute: valid bag "${label}" builds a ${want ? 'checked' : 'unchecked'} arena`, () => {
        const a = mkArena(mod, args);
        assert.equal(typeof a._checked, 'boolean');
        assert.equal(a._checked, want);
        const own = Object.hasOwn(a, 'isAlive') && a.isAlive.name === 'checkedIsAlive';
        assert.equal(own, want, 'own checkedIsAlive iff checked');
        if (want) assert.throws(() => a.isAlive(2 ** 31), /int32/);
        else assert.doesNotThrow(() => a.isAlive(2 ** 31));
        const V = args[0];
        if ((typeof V === 'object' && V !== null) || typeof V === 'function') {
            for (const k of Reflect.ownKeys(a)) assert.notEqual(a[k], V, 'retains the bag via ' + String(k));
        }
    });
}

function fingerprint(M, args) {
    const a = mkArena(M, args);
    const keys = Reflect.ownKeys(a).map(String);
    const fns = [];
    for (const k of Reflect.ownKeys(a)) if (typeof a[k] === 'function') fns.push(String(k) + '=' + a[k].name);
    let isAliveThrows = false;
    try { a.isAlive(2 ** 31); } catch { isAliveThrows = true; }
    let staleJoinThrows = false;
    try {
        const A = a.registerTag();
        const B = a.registerTag();
        const p1 = a.join(A, B);
        a.join(A, B);
        void p1.count;
    } catch { staleJoinThrows = true; }
    return { _checked: a._checked, keys, fns, isAliveThrows, staleJoinThrows };
}

let diffSkip = false;
try {
    execFileSync('git', ['cat-file', '-e', '1a5687e:Arena.js'], { cwd: ROOT, stdio: 'ignore' });
} catch {
    diffSkip = 'git history for 1a5687e:Arena.js is unavailable (no .git or shallow clone)';
}

test('A7 P differential: every valid bag fingerprints equal to the 1a5687e build', { skip: diffSkip }, async () => {
    const src = execFileSync('git', ['show', '1a5687e:Arena.js'], { cwd: ROOT, encoding: 'utf8' });
    const sha = createHash('sha256').update(src).digest('hex');
    assert.ok(sha.startsWith('0c9eaea6'), 'materialized 1a5687e Arena.js sha256 ' + sha);
    const dir = mkdtempSync(join(tmpdir(), 'arena-ctor-options-'));
    try {
        writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
        writeFileSync(join(dir, 'Arena.js'), src);
        const old = await import(pathToFileURL(join(dir, 'Arena.js')).href);
        for (const [label, args] of A7) {
            assert.deepEqual(fingerprint(mod, args), fingerprint(old, args), label);
        }
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

// ---------------------------------------------------------------- A8
test('A8 R: 1024 ctor cycles (valid bag / A1 bag) throw exactly 512 times with the A1 text', () => {
    const valid = [() => ({ checked: true }), () => ({ checked: false }), () => ({})];
    let threw = 0;
    for (let i = 0; i < 1024; i++) {
        if ((i & 1) === 1) {
            assert.throws(() => new Arena(8, { checkd: true }), exact(ONLY + 'checkd'), 'cycle ' + i);
            threw++;
        } else {
            assert.ok(new Arena(8, valid[(i >> 1) % 3]()) instanceof Arena, 'cycle ' + i);
        }
    }
    assert.equal(threw, 512);
});

// ---------------------------------------------------------------- A10
// Literal arrays copied from the 1a5687e build (probe output: evidence a10-keys.txt), not from the live build.
const KEYS = {
    u: [
        'capacity', 'activeCount', 'retiredCount', 'generations', 'freeList', 'freeHead', 'components',
        '_joinResult', '_joinNOthers', '_joinNExcl', '_joinNResult', '_checked', '_joinEpoch', 'flags',
        'flagsHi', 'indexMask', '_ixMask', '_ixW', '_ixS1', '_ixS2', '_ixCnt', '_ixMaskHi', '_ixWHi',
        '_ixS1Hi', '_ixS2Hi', '_ixCntHi',
    ],
    c: [
        'capacity', 'activeCount', 'retiredCount', 'generations', 'freeList', 'freeHead', 'components',
        '_joinResult', '_joinNOthers', '_joinNExcl', '_joinNResult', '_checked', '_joinEpoch', 'flags',
        'flagsHi', 'indexMask', '_ixMask', '_ixW', '_ixS1', '_ixS2', '_ixCnt', '_ixMaskHi', '_ixWHi',
        '_ixS1Hi', '_ixS2Hi', '_ixCntHi', 'setFlags', 'clearFlags', 'hasFlags', 'setFlagsHi',
        'clearFlagsHi', 'hasFlagsHi', 'isAlive', 'joinN', 'flagCount', 'firstFlagged', 'nextFlagged',
        'clearFlagAll', 'flagCountHi', 'firstFlaggedHi', 'nextFlaggedHi', 'clearFlagAllHi',
    ],
};
test('A10 P absolute: own-key shape of an unchecked arena equals the 1a5687e literal', () => {
    assert.deepEqual(Reflect.ownKeys(new Arena(8)), KEYS.u);
});
test('A10 P absolute: own-key shape of a checked arena equals the 1a5687e literal', () => {
    assert.deepEqual(Reflect.ownKeys(new Arena(8, { checked: true })), KEYS.c);
});

// ---------------------------------------------------------------- M-102 own-key census (U3)
// Literals below are the 2725134 build's probe output (Reflect.ownKeys of the six kinds, A1 calls), copied from
// that build's probe output, not from the live build at test-writing time: U / C are the A10 lists above and each
// delta is the probe's tail after them (the 1a5687e build prints the identical six lists). Expected values come
// from the planner ASSERTIONS A1-A3 of PLAN-U3. The test reads no .handoff/ path.
import { readFileSync } from 'node:fs';

const M102_N = ['f0'];
const M102_X = { indexed: M102_N };
const M102_KINDS = ['plain', 'ix0', 'ixHi', 'ixBoth', 'checked', 'checkedIx'];
function m102Build(M, kind) {
    const A = M.Arena;
    const a = kind === 'checked' || kind === 'checkedIx' ? new A(8, { checked: true }) : new A(8);
    if (kind === 'plain' || kind === 'checked') a.registerFlags(M102_N);
    else if (kind === 'ixHi') { a.registerFlags(M102_N); a.registerFlagsHi(M102_N, M102_X); }
    else { a.registerFlags(M102_N, M102_X); if (kind === 'ixBoth') a.registerFlagsHi(M102_N, M102_X); }
    return a;
}
const m102Keys = (M, kind) => Reflect.ownKeys(m102Build(M, kind));
const M102 = {
    plain: KEYS.u,
    ix0: [...KEYS.u, 'setFlags', 'clearFlags', 'despawn'],
    ixHi: [...KEYS.u, 'setFlagsHi', 'clearFlagsHi', 'despawn'],
    ixBoth: [...KEYS.u, 'setFlags', 'clearFlags', 'despawn', 'setFlagsHi', 'clearFlagsHi'],
    checked: KEYS.c,
    checkedIx: [...KEYS.c, 'despawn'],
};
const M102_LEN = { plain: 26, ix0: 29, ixHi: 29, ixBoth: 31, checked: 42, checkedIx: 43 };
const m102Splice = (list, i) => [...list.slice(0, i), '_m102', ...list.slice(i)];

for (const kind of M102_KINDS) {
    test(`A1 P M-102 ${kind}: own keys equal the 2725134 literal (${M102_LEN[kind]} keys, order included)`, () => {
        assert.equal(M102[kind].length, M102_LEN[kind]);
        assert.deepEqual(m102Keys(mod, kind), M102[kind]);
    });
}

test('A2 P M-102 census: the six own-key lists are pairwise distinct', () => {
    const seen = new Set();
    for (const kind of M102_KINDS) seen.add(JSON.stringify(m102Keys(mod, kind)));
    assert.equal(seen.size, 6);
});

// A3 must-fail controls (LEDGER law 5): a tmpdir copy of the live Arena.js with one count-checked insertion;
// the live lists must then move exactly as predicted, so the A1 literals are shown to have teeth.
async function m102Mutant(anchor, insertion) {
    const src = readFileSync(join(ROOT, 'Arena.js'), 'utf8');
    const parts = src.split(anchor);
    assert.equal(parts.length - 1, 1, 'mutation anchor must match exactly once, found ' + (parts.length - 1));
    const dir = mkdtempSync(join(tmpdir(), 'arena-m102-'));
    try {
        writeFileSync(join(dir, 'package.json'), '{"type":"module"}\n');
        writeFileSync(join(dir, 'Arena.js'), parts[0] + anchor + insertion + parts[1]);
        return await import(pathToFileURL(join(dir, 'Arena.js')).href);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

test('A3 M-102 control MC: ctor `this._m102 = 0;` after _ixCntHi lands at index 26 in all six lists', async () => {
    const m = await m102Mutant('        this._ixCntHi = null;\n', '        this._m102 = 0;\n');
    for (const kind of M102_KINDS) {
        assert.deepEqual(m102Keys(m, kind), m102Splice(M102[kind], 26), kind);
    }
});

test('A3 M-102 control MI: ixInstall `a._m102 = 0;` lands at 26 (ix0, ixHi, ixBoth) / 42 (checkedIx)', async () => {
    const m = await m102Mutant('function ixInstall(a, hi) {\n', '    a._m102 = 0;\n');
    assert.deepEqual(m102Keys(m, 'plain'), M102.plain);
    assert.deepEqual(m102Keys(m, 'checked'), M102.checked);
    for (const kind of ['ix0', 'ixHi', 'ixBoth']) assert.deepEqual(m102Keys(m, kind), m102Splice(M102[kind], 26), kind);
    assert.deepEqual(m102Keys(m, 'checkedIx'), m102Splice(M102.checkedIx, 42));
});
