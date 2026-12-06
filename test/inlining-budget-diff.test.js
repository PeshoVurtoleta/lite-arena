/**
 * @zakkster/lite-arena -- inlining-budget-diff.sh gate (decisions M-29, M-73). The script is the one of the
 * exact-pinned devDependency @zakkster/lite-utils 1.4.1 (M-79), located by test/tools/lite-utils.mjs
 * (<root>/node_modules/@zakkster/lite-utils only, name and EXACT version checked). A failed lookup turns
 * every row here red with its why: never a skip. The one row that spawns the script skips on win32 and, with
 * a named reason, on a node older than lite-utils' engines (>= 22) via liteUtilsNodeSkip() (M-78).
 * Rows: a sha256 pin of the 1.4.1 bytes, the pin's teeth (a flipped byte and an appended "\n" both miss it),
 * and the script's own --self-test (exact last line and ok count, no FAIL line). No V8 spawn: every self-test
 * sub-run passes --node false or a fake node. The real before / after trace runs (bench/inline/run.sh) are
 * STATISTICAL verdict / REPORTED budget and never run in npm test.
 * M-73 dropped the 12 tool-internals script mutants and their baseline-copy row (lite-utils' own suite owns
 * them). The resolver / wrapper / run.sh fail-closed rows live in test/lite-utils.test.js.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liteUtilsScript, liteUtilsNodeSkip } from './tools/lite-utils.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOOKUP = liteUtilsScript(ROOT, 'inlining-budget-diff.sh');
// lite-utils 1.4.1 inlining-budget-diff.sh, 1887 lines. Bump with the exact devDependency.
const SHA256 = '085e4f6b589f52f9b574083695207a1931989554cd2f2c98310f1a31b004957a';
const LINES = 1887;
const CHECKS = 113;   // every `ok   ` line of the 1.4.1 --self-test; moves with the devDependency only
const skip = (process.platform === 'win32' ? 'bash script: POSIX hosts only' : false) || liteUtilsNodeSkip();

// the script's spawn env: no GIT_* (the script refuses them in its ref / file modes) and no NODE_OPTIONS
const ENV = {};
for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_') && k !== 'NODE_OPTIONS') ENV[k] = v;

function script() {
    assert.ok(LOOKUP.ok, 'lite-utils lookup failed: ' + LOOKUP.why);
    return LOOKUP.path;
}
function sha256(buf) { return createHash('sha256').update(buf).digest('hex'); }
function pinned(buf) { return sha256(buf) === SHA256; }

function selfTest(path) {
    return new Promise((resolve, reject) => {
        const child = spawn('bash', [path, '--self-test'], { env: ENV });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => child.kill('SIGKILL'), 300000);   // hang guard only, not a budget
        timer.unref();
        child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
        child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
        child.on('error', (err) => { clearTimeout(timer); reject(err); });
        child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    });
}
function okCount(out) { return (out.match(/^ok {3}/gm) || []).length; }

test(`inlining-budget-diff.sh: lite-utils 1.4.1 bytes match the sha256 pin (${LINES} lines)`, () => {
    const buf = readFileSync(script());
    assert.equal(sha256(buf), SHA256, 'bump SHA256 with the exact devDependency');
    assert.equal(buf.toString('latin1').split('\n').length - 1, LINES);
});

test('inlining-budget-diff.sh: the sha256 pin has teeth (a flipped byte, an appended "\\n" both miss it)', () => {
    const buf = readFileSync(script());
    assert.ok(pinned(buf), 'control: the unmodified bytes match');
    const flipped = Buffer.from(buf);
    flipped[flipped.length >> 1] ^= 0x01;
    assert.ok(!pinned(flipped), 'a flipped byte must miss the pin');
    assert.ok(!pinned(Buffer.concat([buf, Buffer.from('\n')])), 'an appended "\\n" must miss the pin');
});

test(`inlining-budget-diff.sh --self-test: exit 0, ${CHECKS} ok lines, no FAIL`, { skip }, async () => {
    const r = await selfTest(script());
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(r.stdout.trimEnd().split('\n').pop(), `self-test: ${CHECKS} check(s) ok`, r.stdout);
    assert.doesNotMatch(r.stdout, /^FAIL/m);
    assert.equal(okCount(r.stdout), CHECKS);
});
