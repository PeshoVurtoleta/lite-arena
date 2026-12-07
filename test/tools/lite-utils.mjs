// lite-utils.mjs -- locate a script of the exact-pinned devDependency @zakkster/lite-utils (M-73) for
// arena's repo-only V8 tooling: test/tools/lite-utils-run.mjs (npm run inline-budget-diff / bytecode-budget /
// deopt-diff, M-74; shape-diff / code-size-diff / import-audit, M-80; bench/inline/run.sh and
// bench/f2/inline-indexed/run.sh, bench/deopt/run.sh, bench/code-size/run.sh and bench/shape/run.sh through its
// --path) and the tool tests test/inlining-budget-diff.test.js / test/bytecode-budget.test.js /
// test/lite-utils.test.js / test/lite-utils-new-tools.test.js (pin 1.4.1, M-79).
// Test tooling only: not shipped.
// The resolver logic below is LiteRingBuffer's test/tools/lite-utils.mjs, verbatim.
//
//   import { LITE_UTILS_VERSION, liteUtilsScript } from './lite-utils.mjs';
//   const s = liteUtilsScript(ROOT, 'inlining-budget-diff.sh');
//   if (!s.ok) die(s.why);              // the caller fails closed (exit 2)
//   spawn('bash', [s.path, ...]);
//
// The package is read at <root>/node_modules/@zakkster/lite-utils ONLY: no module resolution and
// no walk-up, so a suite-level hoisted copy never satisfies it. Its package.json must name
// @zakkster/lite-utils at EXACTLY LITE_UTILS_VERSION, and the script must be a file in that dir.
// An npm-link symlink is followed (the sha256 pins in the two tool tests catch its bytes).
// The callers do not check sha256 themselves: they print `lite-utils <version> <file> sha256/8 X`
// as provenance and the tests pin the bytes (one pin site per script).
//
// liteUtilsScript(root, file) never throws and never coerces: root must be an absolute path string
// and file a string (anything else is refused, never resolved against the cwd). It returns
// { ok: true, path } or { ok: false, why }, where why is one of:
//   lite-utils missing: DIR             (or: lite-utils missing: root R is not an absolute path)
//   lite-utils package.json unreadable: P
//   lite-utils package.json names X, want @zakkster/lite-utils
//   lite-utils version V at DIR, want exactly 1.4.1
//   lite-utils script missing: P       (or: lite-utils script missing: file is a T)
// lite-utils 1.4.1 declares engines node >= 22 (this package's engines says >= 18): the
// tooling is dev-only and runs on the maintainer's Node. The rows that spawn a real lite-utils
// script skip with a named reason on an unsupported node (M-78):
//   liteUtilsNodeSkip(version = process.version)    false on node >= 22, else
//     'lite-utils 1.4.1 needs node >= 22 (engines), running <version>'
//   importAuditNodeSkip(version = process.version)  false on node 24 / 26 / 27, else
//     'import-audit runs on node 24 / 26 / 27 only, running <version>'
// Both are pure (no I/O) and fail closed: a version that is not 'vMAJOR.MINOR.PATCH' is a skip
// string, never false. Use as node:test's skip option (a string skips, false runs).
//
// MIT (c) Zahary Shinikchiev <shinikchiev@yahoo.com>
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export const LITE_UTILS_VERSION = '1.4.1';
export const LITE_UTILS_NAME = '@zakkster/lite-utils';

// <root>/node_modules/@zakkster/lite-utils (no resolution, no walk-up). root: a path string.
export function liteUtilsDir(root) {
    return join(root, 'node_modules', '@zakkster', 'lite-utils');
}

function kind(p) {
    try {
        const st = statSync(p);
        return st.isDirectory() ? 'dir' : st.isFile() ? 'file' : 'other';
    } catch {
        return 'none';
    }
}
function shown(v) { return typeof v === 'string' ? v : String(JSON.stringify(v)); }

// 'vMAJOR.MINOR.PATCH...' -> MAJOR; anything else -> -1 (fails every support check below).
function nodeMajor(version) {
    const m = typeof version === 'string' ? /^v(\d+)\.\d+\.\d+/.exec(version) : null;
    return m === null ? -1 : Number(m[1]);
}

// false = run; a string = skip with that reason (M-78). Pure: no I/O.
export function liteUtilsNodeSkip(version = process.version) {
    if (nodeMajor(version) >= 22) return false;
    return 'lite-utils ' + LITE_UTILS_VERSION + ' needs node >= 22 (engines), running ' + shown(version);
}

// false = run; a string = skip with that reason (M-78). Pure: no I/O.
export function importAuditNodeSkip(version = process.version) {
    const major = nodeMajor(version);
    if (major === 24 || major === 26 || major === 27) return false;
    return 'import-audit runs on node 24 / 26 / 27 only, running ' + shown(version);
}

export function liteUtilsScript(root, file) {
    if (typeof root !== 'string' || !isAbsolute(root)) return { ok: false, why: 'lite-utils missing: root ' + (typeof root === 'string' ? JSON.stringify(root) : typeof root) + ' is not an absolute path' };
    if (typeof file !== 'string') return { ok: false, why: 'lite-utils script missing: file is a ' + typeof file };
    let dir = '';
    try {
        dir = liteUtilsDir(root);
        if (kind(dir) !== 'dir') return { ok: false, why: 'lite-utils missing: ' + dir };
        const pj = join(dir, 'package.json');
        let meta;
        try {
            meta = JSON.parse(readFileSync(pj, 'utf8'));
        } catch {
            return { ok: false, why: 'lite-utils package.json unreadable: ' + pj };
        }
        if (meta === null || typeof meta !== 'object' || Array.isArray(meta)) {
            return { ok: false, why: 'lite-utils package.json unreadable: ' + pj };
        }
        if (meta.name !== LITE_UTILS_NAME) {
            return { ok: false, why: 'lite-utils package.json names ' + shown(meta.name) + ', want ' + LITE_UTILS_NAME };
        }
        if (meta.version !== LITE_UTILS_VERSION) {
            return { ok: false, why: 'lite-utils version ' + shown(meta.version) + ' at ' + dir + ', want exactly ' + LITE_UTILS_VERSION };
        }
        // a bare file name only: never a path that leaves the package dir
        const name = file;
        const p = join(dir, name);
        if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(name) || kind(p) !== 'file') {
            return { ok: false, why: 'lite-utils script missing: ' + p };
        }
        return { ok: true, path: p };
    } catch {
        // root and file are strings here; nothing in this branch can throw
        return { ok: false, why: 'lite-utils missing: ' + (dir === '' ? root : dir) };
    }
}
