/**
 * @zakkster/lite-arena -- the three lite-utils 1.4.1 tools wired by Burst A: shape-diff.sh, code-size-diff.sh,
 * import-audit.sh. Decisions: M-78 (node-version skips), M-80 (import-audit is the first gate on package.json
 * sideEffects:false for Arena.js), M-81 (alloc-per-op.mjs declined, so it has no row here). Pins and self-tests of
 * the older tools live in test/lite-utils.test.js, test/inlining-budget-diff.test.js, test/bytecode-budget.test.js.
 * Tier: DETERMINISTIC (no timing; every tree is a temp dir built here). Expected values come from the plan
 * assertions A4-A6 and the measured T0 facts (sha256, line counts, check counts), never from this code's output.
 * Revert checks run a copy of this file in a temp root: every path below derives from this file's own location.
 *
 * MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liteUtilsScript, liteUtilsNodeSkip, importAuditNodeSkip } from './tools/lite-utils.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const posix = process.platform === 'win32' ? 'bash / POSIX: POSIX hosts only' : false;
const spawnSkip = posix || liteUtilsNodeSkip();
const auditSkip = spawnSkip || importAuditNodeSkip();

// name -> [sha256, line count (count of \n), self-test check count]; values measured in T0 for 1.4.1.
const TOOLS = {
    'shape-diff.sh': ['31d6ac8748e20b4b452535f456b4ae29194908522f58d8e0a39f441ea2628999', 4288, 314],
    'code-size-diff.sh': ['8539ac0fdf3de2e884a49bfd2015366106d5ab9d37f575fd9fdcd86e504cd5a8', 1982, 104],
    'import-audit.sh': ['b52adee78c0eefe8937ea0248046e2abe9b1f0164f8c7e5797bde24ff9e28f25', 1895, 81],
};

const temps = [];
function tmp(prefix) { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); temps.push(d); return d; }
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

function cleanEnv() {
    const e = {};
    for (const k of Object.keys(process.env)) if (!k.startsWith('GIT_') && k !== 'NODE_OPTIONS') e[k] = process.env[k];
    return e;
}
function run(cmd, args, { cwd, timeout = 120000 } = {}) {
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
function script(name) {
    const r = liteUtilsScript(ROOT, name);
    assert.equal(r.ok, true, r.why);
    return r.path;
}
const sha = (b) => createHash('sha256').update(b).digest('hex');
const nl = (b) => b.toString('latin1').split('\n').length - 1;
const lastLine = (s) => { const o = s.split('\n').filter((l) => l !== ''); return o[o.length - 1]; };
const hasLine = (s, line) => s.split('\n').includes(line);

describe('pins and self-tests (A4, A5)', { concurrency: true }, () => {
    for (const [name, [SHA, LINES, CHECKS]] of Object.entries(TOOLS)) {
        describe(name, () => {
            test('pinned sha256 and line count', () => {
                const b = readFileSync(script(name));
                assert.equal(sha(b), SHA);
                assert.equal(nl(b), LINES);
            });
            test('pin teeth: a flipped byte and an appended newline both miss the pin', () => {
                const b = Buffer.from(readFileSync(script(name)));
                const flipped = Buffer.from(b); flipped[100] ^= 1;
                assert.notEqual(sha(flipped), SHA);
                assert.notEqual(sha(Buffer.concat([b, Buffer.from('\n')])), SHA);
            });
            test(`--self-test: exit 0, ${CHECKS} ok, zero FAIL`, { skip: spawnSkip }, async () => {
                const r = await run('bash', [script(name), '--self-test'], { cwd: tmp('lu-nt-') });
                assert.equal(r.status, 0, r.stdout.slice(-600) + r.stderr.slice(-600));
                assert.equal(lastLine(r.stdout), `self-test: ${CHECKS} check(s) ok`);
                assert.equal((r.stdout.match(/^ok /gm) || []).length, CHECKS);
                assert.equal((r.stdout.match(/FAIL/g) || []).length, 0);
            });
        });
    }
});

describe('import-audit.sh live on Arena.js (A6, M-80)', { skip: auditSkip }, () => {
    test('package.json declares sideEffects: false (the claim this gate backs)', () => {
        const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
        assert.equal(pkg.sideEffects, false);
    });
    test('Arena.js: exit 0, VERDICT CLEAN, the CLEAN record line', async () => {
        const r = await run('bash', [script('import-audit.sh'), join(ROOT, 'Arena.js')], { cwd: tmp('lu-ia-') });
        assert.equal(r.status, 0, r.stdout.slice(-600) + r.stderr.slice(-600));
        assert.equal(lastLine(r.stdout), 'VERDICT CLEAN');
        assert.ok(hasLine(r.stdout, '  CLEAN -- no G / H / E / L / M / P record (every run equal to run 1)'), r.stdout);
    });
});

describe('import-audit.sh MUST-FAIL controls (A6, LEDGER #35)', { skip: auditSkip }, () => {
    test('side-effect fixture: exit 1, VERDICT DIRTY, G record naming the key', async () => {
        const fx = join(ROOT, 'test', 'fixtures', 'import-audit', 'side-effect.mjs');
        const r = await run('bash', [script('import-audit.sh'), fx], { cwd: tmp('lu-ia-') });
        assert.equal(r.status, 1, r.stdout.slice(-600) + r.stderr.slice(-600));
        assert.equal(lastLine(r.stdout), 'VERDICT DIRTY');
        assert.ok(hasLine(r.stdout, '  G added __liteArenaIaFixture x1'), r.stdout);
    });
    test('Arena.js mutant (one appended global): exit 1, VERDICT DIRTY, G record', async () => {
        const dir = tmp('lu-ia-mut-');
        const copy = join(dir, 'Arena.js');
        copyFileSync(join(ROOT, 'Arena.js'), copy);
        writeFileSync(copy, readFileSync(copy, 'utf8') + '\nglobalThis.__liteArenaIaMutant = 1;\n');
        const r = await run('bash', [script('import-audit.sh'), copy], { cwd: dir });
        assert.equal(r.status, 1, r.stdout.slice(-600) + r.stderr.slice(-600));
        assert.equal(lastLine(r.stdout), 'VERDICT DIRTY');
        assert.ok(hasLine(r.stdout, '  G added __liteArenaIaMutant x1'), r.stdout);
    });
});
