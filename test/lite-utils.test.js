/**
 * @zakkster/lite-arena -- the exact-pinned devDependency @zakkster/lite-utils 1.4.1 and its fail-closed tooling.
 * Decisions: M-73 (exact pin, resolver test/tools/lite-utils.mjs), M-74 (wrapper test/tools/lite-utils-run.mjs,
 * npm scripts, deopt-diff.sh pinned + self-tested here), M-75 (ic-diff.sh not wired: wrapper exit 2),
 * M-76 (allocation-diff.sh declined: wrapper exit 2), M-78 (the node skip helpers liteUtilsNodeSkip /
 * importAuditNodeSkip and their control), M-79 (pin 1.4.1; the old 1.0.0 is refused), M-80 (shape-diff.sh,
 * code-size-diff.sh, import-audit.sh wired: npm scripts + wrapper passthrough here; their sha pins and
 * self-tests live in test/lite-utils-new-tools.test.js), M-81 (alloc-per-op.mjs declined: wrapper exit 2),
 * M-96 (live-BEFORE rows for bench/deopt/run.sh and bench/code-size/run.sh), M-104 (the same fail-closed
 * rows for bench/shape/run.sh).
 * The sha pins and self-tests of inlining-budget-diff.sh and bytecode-budget.sh live in
 * test/inlining-budget-diff.test.js and test/bytecode-budget.test.js, not here.
 * Tier: DETERMINISTIC (no V8 trace; every tree is a temp dir built here, except the three live-BEFORE
 * rows (M-96, M-104), which run bench/deopt/run.sh, bench/code-size/run.sh and bench/shape/run.sh in this
 * checkout and are refused before any write or trace). Expected values come from the plan
 * assertions (A1-A3, A7) and the wrapper contract, never from running the code. The one row that spawns a
 * real lite-utils script (deopt-diff.sh --self-test) skips on win32 or, with a named reason, on a node older
 * than lite-utils' engines (M-78); stub-tree rows always run on POSIX. Revert checks point this file at a
 * mutated copy by copying it (with test/tools, bench, package.json, Arena.js and node_modules) into a temp
 * root: every path below derives from this file's own location.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, existsSync, realpathSync, symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liteUtilsScript, liteUtilsNodeSkip, importAuditNodeSkip } from './tools/lite-utils.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TOOLS = join(ROOT, 'test', 'tools');
const skip = process.platform === 'win32' ? 'bash / POSIX process groups: POSIX hosts only' : false;
const WANT_NAME = '@zakkster/lite-utils';
const WANT_VERSION = '1.4.1';   // M-79; the old pin '1.0.0' must be refused
const DEOPT_SHA = 'fc66f071d1ce2ad5ba9a4e49d63b14392366fafdc60de9fecba6f908debf9772';
const DEOPT_LINES = 1864;
const DEOPT_CHECKS = 107;
const RUNSH = ['bench/inline/run.sh', 'bench/f2/inline-indexed/run.sh', 'bench/deopt/run.sh',
    'bench/code-size/run.sh',
    'bench/shape/run.sh'];
// M-96: the new runners also name the failed lookup (<dir>/run.sh: cannot locate lite-utils <tool> (see above)).
const NEW_RUNSH = { 'bench/deopt/run.sh': ['deopt', 'deopt-diff.sh'],
    'bench/code-size/run.sh': ['code-size', 'code-size-diff.sh'],
    'bench/shape/run.sh': ['shape', 'shape-diff.sh'] };   // M-104: sibling parity

const temps = [];
function tmp(prefix) { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d; }
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function cleanEnv() {
    const e = {};
    for (const k of Object.keys(process.env)) if (!k.startsWith('GIT_') && k !== 'NODE_OPTIONS') e[k] = process.env[k];
    return e;
}
function run(cmd, args, { cwd, timeout = 60000 } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { cwd, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
        child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
        child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', (status, signal) => { clearTimeout(timer); resolve({ status, signal, stdout, stderr }); });
    });
}

// A stub root: <root>/node_modules/@zakkster/lite-utils/{package.json, scripts} + the real tools and run.sh copies.
// pj: object (JSON-encoded), string (raw bytes) or null (no package at all). scripts: { name: bash body }.
const WIRED = ['inlining-budget-diff.sh', 'bytecode-budget.sh', 'deopt-diff.sh', 'shape-diff.sh', 'code-size-diff.sh',
    'import-audit.sh'];
const NOT_WIRED = [['alloc-per-op.mjs', 'M-81'], ['ic-diff.sh', 'M-75'], ['allocation-diff.sh', 'M-76']];
function stubRoot({ pj = { name: WANT_NAME, version: WANT_VERSION }, scripts = null, withRunSh = true } = {}) {
    const root = tmp('lu-stub-');
    mkdirSync(join(root, 'test', 'tools'), { recursive: true });
    for (const f of ['lite-utils.mjs', 'lite-utils-run.mjs']) {
        copyFileSync(join(TOOLS, f), join(root, 'test', 'tools', f));
    }
    if (withRunSh) {
        for (const rel of RUNSH) {
            mkdirSync(dirname(join(root, rel)), { recursive: true });
            copyFileSync(join(ROOT, rel), join(root, rel));
        }
    }
    if (pj !== null) {
        const dir = join(root, 'node_modules', '@zakkster', 'lite-utils');
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'package.json'), typeof pj === 'string' ? pj : JSON.stringify(pj));
        const all = [...WIRED, ...NOT_WIRED.map(([n]) => n)];
        const s = scripts || Object.fromEntries(all.map((n) => [n, 'echo "stub ' + n + ' ran"\nexit 0\n']));
        for (const [n, body] of Object.entries(s)) writeFileSync(join(dir, n), '#!/usr/bin/env bash\n' + body);
    }
    return root;
}
function wrapper(root, args, opts) {
    return run(process.execPath, [join(root, 'test', 'tools', 'lite-utils-run.mjs'), ...args], opts);
}

describe('package.json pin (M-73, M-79)', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    test('devDependency is the exact string 1.4.1', () => {
        assert.equal(pkg.devDependencies[WANT_NAME], '1.4.1');
    });
    test('no runtime dependencies (zero-deps law)', () => {
        assert.ok(pkg.dependencies === undefined || Object.keys(pkg.dependencies).length === 0);
    });
    for (const n of ['inline-budget-diff', 'bytecode-budget', 'deopt-diff', 'shape-diff', 'code-size-diff', 'import-audit']) {
        test(`script ${n} runs the wrapper`, () => {
            const file = n === 'inline-budget-diff' ? 'inlining-budget-diff.sh' : n + '.sh';
            assert.equal(pkg.scripts[n], 'node test/tools/lite-utils-run.mjs ' + file);
        });
    }
    test('installed copy names @zakkster/lite-utils at exactly 1.4.1', () => {
        const pj = join(ROOT, 'node_modules', '@zakkster', 'lite-utils', 'package.json');
        const m = JSON.parse(readFileSync(pj, 'utf8'));
        assert.equal(m.name, WANT_NAME);
        assert.equal(m.version, '1.4.1');
    });
    test('alloc-per-op has no npm script (M-81)', () => {
        assert.equal(Object.keys(pkg.scripts).some((k) => /alloc-per-op/.test(k + ' ' + pkg.scripts[k])), false);
    });
    test('no vendored copy: bench/inlining-budget-diff.sh, bench/bytecode-budget.sh gone', () => {
        assert.equal(existsSync(join(ROOT, 'bench', 'inlining-budget-diff.sh')), false);
        assert.equal(existsSync(join(ROOT, 'bench', 'bytecode-budget.sh')), false);
    });
});

describe('resolver liteUtilsScript (A2)', () => {
    test('control: a 1.4.1 stub resolves', () => {
        const root = stubRoot({ withRunSh: false });
        const r = liteUtilsScript(root, 'deopt-diff.sh');
        assert.equal(r.ok, true);
        assert.equal(r.path, join(root, 'node_modules', '@zakkster', 'lite-utils', 'deopt-diff.sh'));
    });
    const bad = [
        ['no package', () => stubRoot({ pj: null, withRunSh: false }), 'deopt-diff.sh', /^lite-utils missing: /],
        ['version 1.0.1', () => stubRoot({ pj: { name: WANT_NAME, version: '1.0.1' }, withRunSh: false }),
            'deopt-diff.sh',
            /^lite-utils version 1\.0\.1 at .*, want exactly 1\.4\.1$/],
        ['the old pin 1.0.0 (M-79)', () => stubRoot({ pj: { name: WANT_NAME, version: '1.0.0' }, withRunSh: false }),
            'deopt-diff.sh',
            /^lite-utils version 1\.0\.0 at .*, want exactly 1\.4\.1$/],
        ['wrong name', () => stubRoot({ pj: { name: '@zakkster/lite-utilz', version: '1.4.1' }, withRunSh: false }),
            'deopt-diff.sh', /^lite-utils package.json names @zakkster\/lite-utilz, want @zakkster\/lite-utils$/],
        ['missing script', () => stubRoot({ withRunSh: false }), 'nope.sh', /^lite-utils script missing: /],
        ['unreadable package.json', () => stubRoot({ pj: '{not json', withRunSh: false }), 'deopt-diff.sh',
            /^lite-utils package.json unreadable: /],
        ['relative root', () => 'rel/dir', 'deopt-diff.sh', /^lite-utils missing: /],
        ['non-string file', () => stubRoot({ withRunSh: false }), 5, /^lite-utils script missing: /],
        ['../ file name', () => stubRoot({ withRunSh: false }), '../../../test/tools/lite-utils.mjs', /^lite-utils script missing: /],
    ];
    for (const [name, mk, file, re] of bad) {
        test(`refuses: ${name}`, () => {
            const r = liteUtilsScript(mk(), file);
            assert.equal(r.ok, false);
            assert.match(r.why, re);
        });
    }
    test('refuses a non-string root without throwing', () => {
        assert.equal(liteUtilsScript(undefined, 'deopt-diff.sh').ok, false);
    });
});

describe('wrapper lite-utils-run.mjs (A3)', { skip }, () => {
    test('control: --path on a good stub prints the path, exit 0', async () => {
        const root = stubRoot();
        const r = await wrapper(root, ['--path', 'deopt-diff.sh']);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.stdout.trim(), join(root, 'node_modules', '@zakkster', 'lite-utils', 'deopt-diff.sh'));
    });
    for (const [f, ruling] of NOT_WIRED) {
        test(`${f} is refused: exit 2, a lite-utils-run line naming ${ruling}, VERDICT NO-VERDICT`, async () => {
            const r = await wrapper(stubRoot(), [f]);
            assert.equal(r.status, 2, r.stderr);
            assert.match(r.stderr, new RegExp('^lite-utils-run: ' + f.replace(/\./g, '\\.') + ' .*\\(' + ruling + ': ', 'm'));
            assert.match(r.stderr, /VERDICT NO-VERDICT/);
            assert.doesNotMatch(r.stdout, /stub .* ran/);   // refused before the (present) stub script runs
        });
    }
    test('nope.sh is unknown: exit 2 with VERDICT NO-VERDICT', async () => {
        const r = await wrapper(stubRoot(), ['nope.sh']);
        assert.equal(r.status, 2);
        assert.match(r.stderr, /^lite-utils-run: unknown FILE "nope\.sh"/m);
        assert.match(r.stderr, /VERDICT NO-VERDICT/);
    });
    for (const f of ['shape-diff.sh', 'code-size-diff.sh', 'import-audit.sh']) {
        test(`${f} is wired (M-80): the wrapper runs the stub script, exit 0`, async () => {
            const r = await wrapper(stubRoot(), [f]);
            assert.equal(r.status, 0, r.stderr);
            assert.equal(r.stdout, `stub ${f} ran\n`);
            assert.doesNotMatch(r.stderr, /VERDICT NO-VERDICT/);
        });
    }
    const lookups = [
        ['no package', { pj: null }, /lite-utils-run: lite-utils missing: /],
        ['version 1.0.1', { pj: { name: WANT_NAME, version: '1.0.1' } },
            /lite-utils-run: lite-utils version 1\.0\.1 at /],
        ['wrong name', { pj: { name: '@zakkster/lite-utilz', version: '1.4.1' } },
            /lite-utils-run: lite-utils package.json names /],
        ['missing script', { scripts: { 'bytecode-budget.sh': 'exit 0\n' } },
            /lite-utils-run: lite-utils script missing: /],
        ['unreadable package.json', { pj: '{x' }, /lite-utils-run: lite-utils package.json unreadable: /],
    ];
    for (const [name, o, re] of lookups) {
        test(`lookup failure (${name}): exit 2, why + VERDICT NO-VERDICT`, async () => {
            const r = await wrapper(stubRoot(o), ['deopt-diff.sh']);
            assert.equal(r.status, 2, r.stderr);
            assert.match(r.stderr, re);
            assert.match(r.stderr, /VERDICT NO-VERDICT/);
        });
    }
    for (const [code, want] of [[0, 0], [1, 1], [2, 2], [7, 2], [255, 2]]) {
        test(`script exit ${code} -> wrapper exit ${want}`, async () => {
            const root = stubRoot({ scripts: { 'deopt-diff.sh': `exit ${code}\n` } });
            const r = await wrapper(root, ['deopt-diff.sh']);
            assert.equal(r.status, want, r.stderr);
            if (want === 2 && code !== 2) assert.match(r.stderr, /VERDICT NO-VERDICT/);
        });
    }
    test('script killed by SIGTERM -> exit 2', async () => {
        const root = stubRoot({ scripts: { 'deopt-diff.sh': 'kill -TERM $$\nsleep 5\n' } });
        const r = await wrapper(root, ['deopt-diff.sh']);
        assert.equal(r.status, 2, r.stderr);
        assert.match(r.stderr, /VERDICT NO-VERDICT/);
    });
    test('args are forwarded verbatim (space, empty, quote)', async () => {
        const root = stubRoot({ scripts: { 'bytecode-budget.sh': 'for a in "$@"; do printf "[%s]\\n" "$a"; done\n' } });
        const r = await wrapper(root, ['bytecode-budget.sh', 'a b', '', 'say "hi"', "it's"]);
        assert.equal(r.status, 0, r.stderr);
        assert.equal(r.stdout, '[a b]\n[]\n[say "hi"]\n[it\'s]\n');
    });
    // SIGTERM the wrapper once its script runs: exit 2, and no process of the script's group is left. nodeArgs go
    // before the wrapper path. Returns the wrapper's stderr. The pid (in a subshell $$ is still the script's = the
    // group id) is printed AFTER the trap is set, so a process that ignores SIGTERM is in the group at the signal.
    async function stopRow(nodeArgs) {
        const root = stubRoot({ scripts: { 'deopt-diff.sh': '( trap "" TERM; echo $$; sleep 60 ) &\nwait\n' } });
        const runner = join(root, 'test', 'tools', 'lite-utils-run.mjs');
        const child = spawn(process.execPath, [...nodeArgs, runner, 'deopt-diff.sh'],
            { env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
        let out = '', err = '', pgid = 0;
        child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
        child.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
        const timer = setTimeout(() => child.kill('SIGKILL'), 30000);
        try {
            const started = Date.now();
            while (!/\n/.test(out) && Date.now() - started < 15000) await new Promise((r) => setTimeout(r, 20));
            pgid = Number(out.trim());
            assert.ok(pgid > 1, 'fake script did not print its pid: ' + JSON.stringify(out));
            const closed = new Promise((res) => child.on('exit', (s, sig) => res({ s, sig })));
            child.kill('SIGTERM');
            const c = await closed;
            assert.equal(c.s, 2, err);
            assert.throws(() => process.kill(-pgid, 0), (e) => e.code === 'ESRCH');
            return err;
        } finally {
            clearTimeout(timer);
            child.kill('SIGKILL');
            if (pgid > 1) { try { process.kill(-pgid, 'SIGKILL'); } catch { /* gone */ } }
        }
    }
    test('SIGTERM to the wrapper: exit 2 and the child process group is gone', async () => { await stopRow([]); });
    // A process forked while the group SIGKILL is being delivered can miss it. Made certain here: a preload drops
    // the wrapper's FIRST group SIGKILL, so only a repeated one empties the group (the runner's 3 s grace-timer
    // SIGKILL comes too late: it waits at most 2 s for the group). The dropped kill answers EPERM, as macOS does for
    // a group with only zombies left: the runner must not read that as "the group is gone" (only ESRCH is).
    test('SIGTERM to the wrapper, first group SIGKILL missed: it is sent again and the group is gone', async () => {
        const pre = join(tmp('arena-lu-pre-'), 'drop-first-kill.cjs');
        writeFileSync(pre, `const kill = process.kill.bind(process);
let dropped = false;
process.kill = (pid, sig) => {
    if (!dropped && pid < 0 && sig === 'SIGKILL') {
        dropped = true;
        process.stderr.write('DROPPED\\n');
        throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
    }
    return kill(pid, sig);
};
`);
        assert.match(await stopRow(['--require', pre]), /^DROPPED$/m);
    });
});

describe('run.sh lookup (A3)', { skip }, () => {
    const cases = [
        ['no package', { pj: null }, /lite-utils missing: /],
        ['version 1.0.1', { pj: { name: WANT_NAME, version: '1.0.1' } }, /lite-utils version 1\.0\.1 at /],
        ['wrong name', { pj: { name: '@zakkster/lite-utilz', version: '1.4.1' } }, /lite-utils package.json names /],
        // import-audit.sh is looked up by no runner, so "missing" means the runner's own tool is missing (all five)
        ['missing script', { scripts: { 'import-audit.sh': 'exit 0\n' } }, /lite-utils script missing: /],
    ];
    for (const rel of RUNSH) {
        for (const [name, o, re] of cases) {
            test(`${rel}: ${name} -> exit 2 before the BEFORE check`, async () => {
                const root = stubRoot(o);
                const r = await run('bash', [join(root, rel), join(root, 'no-such-before.js')], { cwd: root });
                assert.equal(r.status, 2, r.stderr);
                assert.match(r.stderr, re);
                assert.match(r.stderr, /VERDICT NO-VERDICT/);
                assert.doesNotMatch(r.stderr, /no such file:/);
                if (NEW_RUNSH[rel]) {
                    const [d, tool] = NEW_RUNSH[rel];
                    const want = `${d}/run.sh: cannot locate lite-utils ${tool} (see above)`;
                    assert.ok(r.stderr.includes(want), r.stderr);
                }
            });
        }
        test(`${rel}: control, a 1.4.1 stub passes the lookup and fails on the missing BEFORE`, async () => {
            const root = stubRoot();
            const r = await run('bash', [join(root, rel), join(root, 'no-such-before.js')], { cwd: root });
            assert.equal(r.status, 2, r.stderr);
            assert.match(r.stderr, /no such file: /);
            assert.match(r.stderr, /VERDICT NO-VERDICT/);
            assert.doesNotMatch(r.stderr, /lite-utils (missing|version|package\.json|script)/);
        });
    }
});

describe('bench/code-size/run.sh second lookup (M-96, O-1)', { skip }, () => {
    test('only code-size-diff.sh present: bytecode-budget.sh lookup fails, exit 2, pre-BEFORE', async () => {
        const root = stubRoot({ scripts: { 'code-size-diff.sh': 'exit 0\n' } });
        const r = await run('bash', [join(root, 'bench/code-size/run.sh'), join(root, 'no-such-before.js')],
            { cwd: root });
        assert.equal(r.status, 2, r.stderr);
        assert.match(r.stderr, /lite-utils script missing: /);
        assert.match(r.stderr, /cannot locate lite-utils bytecode-budget\.sh/);
        assert.match(r.stderr, /VERDICT NO-VERDICT/);
        assert.doesNotMatch(r.stderr, /no such file:/);
    });
});

describe('new runners refuse the live Arena.js as BEFORE (M-96)', { skip }, () => {
    for (const [rel, [d]] of Object.entries(NEW_RUNSH)) {
        test(`${rel}: the live Arena.js, direct and through a symlink -> exit 2, nothing written`, async () => {
            const dir = tmp('lu-live-');
            const link = join(dir, 'link.js');
            symlinkSync(join(ROOT, 'Arena.js'), link);
            for (const before of [join(ROOT, 'Arena.js'), link]) {
                const out = join(dir, 'o');
                const r = await run('bash', [join(ROOT, rel), '--out', out, before], { cwd: ROOT });
                assert.equal(r.status, 2, before + ': ' + r.stderr);
                assert.ok(r.stderr.includes(`${d}/run.sh: BEFORE is the live Arena.js; freeze a copy first`), r.stderr);
                assert.match(r.stderr, /VERDICT NO-VERDICT/);
                assert.equal(r.stdout, '');
                assert.equal(existsSync(out), false, before + ': --out was created');
            }
        });
    }
});

describe('deopt-diff.sh (M-74)', { skip }, () => {
    const path = join(ROOT, 'node_modules', '@zakkster', 'lite-utils', 'deopt-diff.sh');
    const sha = (b) => createHash('sha256').update(b).digest('hex');
    const lines = (b) => b.toString('latin1').split('\n').length - 1;
    test('pinned sha256 and line count', () => {
        const b = readFileSync(path);
        assert.equal(sha(b), DEOPT_SHA);
        assert.equal(lines(b), DEOPT_LINES);
    });
    test('pin teeth: a flipped byte and an appended newline both break the pin', () => {
        const b = Buffer.from(readFileSync(path));
        const flipped = Buffer.from(b); flipped[100] ^= 1;
        assert.notEqual(sha(flipped), DEOPT_SHA);
        assert.notEqual(sha(Buffer.concat([b, Buffer.from('\n')])), DEOPT_SHA);
    });
    test(`--self-test: exit 0, ${DEOPT_CHECKS} ok, zero FAIL`, { skip: skip || liteUtilsNodeSkip() }, async () => {
        const cwd = tmp('lu-deopt-');
        const r = await run('bash', [path, '--self-test'], { cwd, timeout: 170000 });
        assert.equal(r.status, 0, r.stdout.slice(-600) + r.stderr.slice(-600));
        const out = r.stdout.split('\n').filter((l) => l !== '');
        assert.equal(out[out.length - 1], `self-test: ${DEOPT_CHECKS} check(s) ok`);
        assert.equal((r.stdout.match(/^ok /gm) || []).length, DEOPT_CHECKS);
        assert.equal((r.stdout.match(/^FAIL/gm) || []).length, 0);
    });
});

describe('node skip helpers (M-78, A7)', () => {
    for (const v of ['v18.20.0', 'v20.11.1']) {
        test(`liteUtilsNodeSkip('${v}') is a skip string naming ${v}`, () => {
            const r = liteUtilsNodeSkip(v);
            assert.equal(typeof r, 'string');
            assert.equal(r, `lite-utils 1.4.1 needs node >= 22 (engines), running ${v}`);
        });
    }
    for (const v of ['v22.0.0', 'v26.8.2']) {
        test(`liteUtilsNodeSkip('${v}') === false (runs)`, () => {
            assert.equal(liteUtilsNodeSkip(v), false);
        });
    }
    for (const v of ['v22.12.0', 'v25.0.0']) {
        test(`importAuditNodeSkip('${v}') is a skip string naming ${v}`, () => {
            const r = importAuditNodeSkip(v);
            assert.equal(typeof r, 'string');
            assert.equal(r, `import-audit runs on node 24 / 26 / 27 only, running ${v}`);
        });
    }
    for (const v of ['v24.0.0', 'v26.8.2', 'v27.0.0']) {
        test(`importAuditNodeSkip('${v}') === false (runs)`, () => {
            assert.equal(importAuditNodeSkip(v), false);
        });
    }
    test('fail closed: a malformed version is a skip string for both, never false', () => {
        for (const v of ['garbage', '', '26.8.2', 'v26', 'v26.8', 'vX.1.2', ' v26.8.2']) {
            const a = liteUtilsNodeSkip(v);
            const b = importAuditNodeSkip(v);
            assert.equal(typeof a, 'string', 'liteUtilsNodeSkip(' + JSON.stringify(v) + ')');
            assert.match(a, /^lite-utils 1\.4\.1 needs node >= 22 \(engines\), running /);
            assert.equal(typeof b, 'string', 'importAuditNodeSkip(' + JSON.stringify(v) + ')');
            assert.match(b, /^import-audit runs on node 24 \/ 26 \/ 27 only, running /);
        }
    });
    test('pure: same input, same output; the default argument is process.version', () => {
        assert.equal(liteUtilsNodeSkip(), liteUtilsNodeSkip(process.version));
        assert.equal(importAuditNodeSkip(), importAuditNodeSkip(process.version));
    });
    test(`control: on the running node (${process.version}) a supported major is never skipped`, () => {
        // the real lite-utils rows must not be silently skipped on a supported host (the pin host v26.8.2:
        // both false). The expectation comes from this row's own parse, not from the helper.
        const m = /^v(\d+)\./.exec(process.version);
        assert.ok(m, 'unparsable process.version ' + process.version);
        const major = Number(m[1]);
        if (major >= 22) assert.equal(liteUtilsNodeSkip(), false, 'liteUtilsNodeSkip() fired on ' + process.version);
        else assert.equal(typeof liteUtilsNodeSkip(), 'string', 'liteUtilsNodeSkip() ran on ' + process.version);
        if (major === 24 || major === 26 || major === 27) {
            assert.equal(importAuditNodeSkip(), false, 'importAuditNodeSkip() fired on ' + process.version);
        } else {
            assert.equal(typeof importAuditNodeSkip(), 'string', 'importAuditNodeSkip() ran on ' + process.version);
        }
    });
});
