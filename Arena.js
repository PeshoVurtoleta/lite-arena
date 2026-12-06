/**
 * @zakkster/lite-arena -- Zero-GC Entity-Component-System (ECS)
 *
 * Architecture:
 *   - Generational Handles: 32-bit integers (20 bits index, 12 bits generation).
 *     Prevents the ABA problem (modifying a recycled entity slot via a stale handle).
 *     The 12-bit counter issues 4095 live generations per slot. When a slot has
 *     issued its last generation it is RETIRED on despawn -- never recycled -- so
 *     a stale handle can never alias as valid. This is fail-closed: instead of
 *     silently reusing a wrapped generation, the slot is permanently withdrawn
 *     (see `retiredCount` and decisions/0001-generational-rollover.md). Retirement
 *     is a cold-path event; `isAlive()` and the hot loop are unaffected.
 *     A FREE slot stores `gen | FREE` (bit 13, kept apart from the retirement
 *     poison bit 12), so no handle -- synthesized or stale -- matches a slot that
 *     is not live (see decisions/0009-free-slot-flag.md). spawn() strips FREE,
 *     despawn() and clear() set it; `isAlive()` is unchanged.
 *   - SoA Sparse Sets: Component data is strictly parallel typed arrays.
 *   - Swap-and-Pop: O(1) component removal keeps dense arrays contiguous
 *     without shifting.
 *   - Zero-GC: All buffers and free-lists are allocated once at construction.
 *     They grow only via an explicit, between-frames `reserve()` call -- never
 *     implicitly, so `spawn()` can never reallocate and invalidate hoisted refs.
 *   - Optional checked mode (`new Arena(n, { checked: true })`): development-only
 *     assertions -- a stale `join()` plan, a misused `idx()`, a flag mask
 *     that is not a 32-bit integer (setFlags / clearFlags / hasFlags; a supplied
 *     undefined excluded mask too) and an entity handle that is not an int32 (a
 *     `>>> 0` copy) throw instead of failing silently. OFF and zero-cost in
 *     production; the hot paths (join()'s reused scratch, the prototype `idx()`
 *     and the prototype flag methods) are byte-for-byte identical whether or not
 *     it is on.
 *
 * @module @zakkster/lite-arena
 * @author Zahary Shinikchiev
 * @license MIT
 */

const INDEX_MASK = 0xFFFFF; // 20 bits -> Max 1,048,575 entities
const GEN_MASK = 0xFFF;     // 4095 live generations (1..4095; 0 never alive; 4096 = retired poison)
// Free-slot flag: bit 13 (0x2000), one above the retirement poison GEN_MASK + 1.
// Every slot on the free list stores `gen | FREE`; a live slot never carries it
// and a retired slot never carries it. isAlive() compares the stored value to a
// 12-bit generation, so a FREE-flagged slot rejects every handle. Kept with
// (GEN_MASK | FREE) < 2^30 so a stored generation is always a Smi.
const FREE = (GEN_MASK + 1) << 1;

// The nine numeric TypedArray constructors -- the ONLY legal component field
// types. Building a Set once, at module load, so schema validation is a cold
// O(keys) membership test with no per-registration allocation. BigInt64Array /
// BigUint64Array are deliberately excluded: component data is numeric SoA read
// and written as Number, and a BigInt view throws on a Number store.
const TYPED_ARRAY_CTORS = new Set([
    Int8Array, Uint8Array, Uint8ClampedArray,
    Int16Array, Uint16Array,
    Int32Array, Uint32Array,
    Float32Array, Float64Array,
]);

// Human-readable description of a rejected schema value, for the thrown message.
function describeSchemaValue(v) {
    if (v === null) return 'null';
    if (typeof v === 'function') return v.name || 'an anonymous function';
    return typeof v; // 'string', 'number', 'object', 'undefined', 'symbol', ...
}

/**
 * Validate a component schema at registration (a COLD path -- runs once per
 * component at startup, so cost is irrelevant). Fail closed: a schema that lies
 * about its field types is rejected here rather than silently producing a
 * polymorphic Array or a boxed Number that quietly voids the zero-GC guarantee.
 *
 * @param {Object<string, Function>} schema
 * @throws {Error} A library error naming the offending key / what was passed.
 */
function validateSchema(schema) {
    if (schema === null || typeof schema !== 'object') {
        throw new Error(
            `lite-arena: component schema must be an object, got ${describeSchemaValue(schema)}`);
    }
    // A `__proto__` entry in a schema literal sets the object's PROTOTYPE and
    // silently drops the field (Object.keys never sees it). Detect that footgun
    // and throw, instead of handing back a component missing a field. A plain
    // `{}` has Object.prototype; Object.create(null) schemas are allowed too.
    const proto = Object.getPrototypeOf(schema);
    if (proto !== Object.prototype && proto !== null) {
        throw new Error(
            'lite-arena: component schema has a non-default prototype -- a `__proto__` ' +
            'key in the schema literal sets the prototype and silently drops that field; ' +
            'use a plain string key instead');
    }
    // Component field names are strings. Symbol keys are never iterated into
    // `data`, so reject them loudly rather than dropping them.
    if (Object.getOwnPropertySymbols(schema).length > 0) {
        throw new Error('lite-arena: component schema keys must be strings; symbol keys are not allowed');
    }
    const keys = Object.keys(schema); // own, enumerable, string-keyed only
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const ctor = schema[key];
        if (!TYPED_ARRAY_CTORS.has(ctor)) {
            throw new Error(
                `lite-arena: component field "${key}" must be one of the 9 numeric TypedArray ` +
                'constructors (Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, ' +
                `Int32Array, Uint32Array, Float32Array, Float64Array), got ${describeSchemaValue(ctor)}`);
        }
    }
    // An empty schema is intentionally legal: registerTag() is registerComponent({}).
}

// M-23: intrinsic byteLength getters, captured once at module load, for the
// brand check in validateBufferTypeAndSize (cold). SAB's is null where the
// runtime has no SharedArrayBuffer.
const AB_BYTELEN = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get;
const SAB_BYTELEN = typeof SharedArrayBuffer === 'function'
    ? Object.getOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength').get
    : null;

/**
 * Shared per-field buffer check (type + exact byte size), used by BOTH
 * `validateBuffers` (registration, S5) and `SparseSet.rebind` (re-adopt after a
 * transfer round-trip, S6). Throws a library error naming the field and, for a
 * size mismatch, both byte lengths. Deliberately does NOT check presence --
 * that policy differs between callers: registration demands every field, rebind
 * accepts a partial map -- so each caller handles presence itself before calling.
 *
 * @param {string} key
 * @param {ArrayBufferLike} buf
 * @param {Function} ctor - the field's TypedArray constructor (BYTES_PER_ELEMENT + name)
 * @param {number} capacity - each buffer must span exactly capacity * BYTES_PER_ELEMENT
 * @param {boolean} hasSAB - whether SharedArrayBuffer exists in this runtime
 * @throws {Error} On a wrong-typed or wrong-sized buffer.
 *
 * M-23: the type test is a BRAND check, not `instanceof`: the intrinsic
 * `byteLength` getter (hoisted below) throws on anything without the internal
 * buffer slot, so a prototype fake (`Object.create(ArrayBuffer.prototype)`) is
 * rejected and a cross-realm buffer (vm context, iframe) is accepted. The size
 * check uses the length the getter returned, never `buf.byteLength`, which a
 * fake could shadow. Cold path (registration / rebind) only.
 */
function validateBufferTypeAndSize(key, buf, ctor, capacity, hasSAB) {
    let byteLength = -1;
    try { byteLength = AB_BYTELEN.call(buf); } catch { /* not an ArrayBuffer */ }
    if (byteLength < 0 && hasSAB && SAB_BYTELEN !== null) {
        try { byteLength = SAB_BYTELEN.call(buf); } catch { /* not a SharedArrayBuffer */ }
    }
    if (byteLength < 0) {
        throw new Error(
            `lite-arena: the buffer for component field "${key}" must be an ArrayBuffer or ` +
            `SharedArrayBuffer, got ${describeSchemaValue(buf)}`);
    }
    const bytesPerElement = ctor.BYTES_PER_ELEMENT;
    const expected = capacity * bytesPerElement;
    if (byteLength !== expected) {
        throw new Error(
            `lite-arena: the buffer for component field "${key}" has the wrong byteLength: ` +
            `expected ${expected} (capacity ${capacity} * ${bytesPerElement} bytes/element for ` +
            `${ctor.name}), got ${byteLength}. The arena never resizes a caller-supplied ` +
            'buffer, so it must span exactly the arena capacity.');
    }
}

/**
 * Validate a caller-supplied `buffers` map at registration (a COLD path). Fail
 * closed in BOTH directions before a single view is built: every declared schema
 * field must have a correctly-typed, correctly-sized backing buffer, and every
 * supplied buffer must map to a declared field. A partially shared component --
 * some fields sharing caller memory, others silently own-allocated -- is the
 * worst of both worlds and impossible to debug, so a missing/null buffer for a
 * declared key is an ERROR here, never a quiet fall back to own-allocation.
 *
 * Accepts both `ArrayBuffer` and `SharedArrayBuffer`: the feature is "the caller
 * owns the memory"; sharing across a Worker is one reason to want that, and the
 * path is far easier to test with a plain ArrayBuffer.
 *
 * O-3 / M-61: each field's buffer is read from the map exactly ONCE and returned in
 * `bufs[]` (aligned with `keys`); the constructor builds its views from that array,
 * never from `buffers[key]`, so a getter cannot hand back a different value after
 * validation.
 *
 * @param {Object<string, Function>} schema - already validated by validateSchema.
 * @param {string[]} keys - `Object.keys(schema)`, the constructor's own key list.
 * @param {Object<string, ArrayBufferLike>} buffers
 * @param {number} capacity - arena capacity; each buffer must span exactly it.
 * @returns {ArrayBufferLike[]} the validated buffers, `bufs[i]` for `keys[i]`.
 * @throws {Error} A library error naming the offending key and both byte lengths.
 */
function validateBuffers(schema, keys, buffers, capacity) {
    if (buffers === null || typeof buffers !== 'object') {
        throw new Error(
            'lite-arena: the buffers option must be an object mapping each schema field to an ' +
            `ArrayBuffer or SharedArrayBuffer, got ${describeSchemaValue(buffers)}`);
    }
    const hasSAB = typeof SharedArrayBuffer === 'function';
    // Forward: every declared field needs a valid, exactly-sized buffer.
    const bufs = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        // OWN key only: an inherited buffer (a polluted prototype) counts as missing.
        const buf = Object.hasOwn(buffers, key) ? buffers[key] : undefined;
        if (buf === undefined || buf === null) {
            throw new Error(
                `lite-arena: the buffers option is missing a buffer for component field "${key}". ` +
                'Every declared field must get its own buffer -- a partially caller-backed component ' +
                '(some fields shared, some own-allocated) is impossible to debug. Supply a buffer for ' +
                'every field, or omit the buffers option entirely to own-allocate all of them. ' +
                'See decisions/0006-caller-supplied-buffers.md');
        }
        validateBufferTypeAndSize(key, buf, schema[key], capacity, hasSAB);
        // F-4 / M-61: two fields over one buffer would write through each other.
        // Identity compare against every earlier field (a SharedArrayBuffer is
        // compared by object, so two wrappers of one memory are not caught).
        for (let j = 0; j < i; j++) {
            if (bufs[j] === buf) {
                throw new Error(
                    `lite-arena: the buffer for component field "${key}" is already used by field ` +
                    `"${keys[j]}" -- each field needs its own buffer. ` +
                    'See decisions/0006-caller-supplied-buffers.md');
            }
        }
        bufs[i] = buf;
    }
    // Reverse: no buffer may target a field the schema does not declare -- a
    // buffer with no home is a typo or a stale key, and dropping it silently is
    // exactly how the payload the caller thinks is shared ends up own-allocated.
    const bufKeys = Object.keys(buffers);
    for (let i = 0; i < bufKeys.length; i++) {
        const key = bufKeys[i];
        if (!Object.prototype.hasOwnProperty.call(schema, key)) {
            throw new Error(
                `lite-arena: the buffers option supplies a buffer for "${key}", which is not a field ` +
                'in the component schema. Every buffer must map to a declared schema field (both ' +
                'directions are checked). Remove it or add the field. ' +
                'See decisions/0006-caller-supplied-buffers.md');
        }
    }
    return bufs;
}

/**
 * Checked-mode replacement for `SparseSet.prototype.idx` (AR-11). Installed as an
 * OWN property by the SparseSet constructor ONLY when the owning arena was built
 * with `{ checked: true }`, so the production `idx()` fast path is byte-for-byte
 * untouched and stays monomorphic for every unchecked set. Refuses to hand back
 * an index for an entity that is dead or does not hold this component -- the exact
 * precondition the unchecked `idx()` trusts the caller to have already met.
 *
 * @this {SparseSet}
 * @param {number} entity
 * @returns {number}
 */
function checkedIdx(entity) {
    if (!this.has(entity)) {
        throw new Error(
            'lite-arena: idx() in checked mode was called on an entity that is dead or does ' +
            'not hold this component. idx() is an UNCHECKED fast path -- guard it with has(), ' +
            'or iterate dense[0..count). (checked mode; OFF and zero-cost in production.)');
    }
    return this.sparse[entity & INDEX_MASK];
}

/**
 * M-16/M-18: CHECKED-mode flag-mask guard. A typo'd mask (`F.tpyo` reads
 * undefined, and `undefined | 0` is 0; `F.hot + F.tpyo` is NaN, which also acts
 * as 0) fails open in production; in checked mode it throws. Rejects non-numbers,
 * NaN, fractions, +-Infinity and any value outside both the int32 and the uint32
 * range; accepts every int32 and every uint32 (so 0x80000000, the 32nd flag
 * written unsigned, passes).
 * Cold: called only from the checked* wrappers below, which the Arena constructor
 * installs as OWN properties ONLY when `checked: true` (the AR-11 pattern), so the
 * prototype setFlags / clearFlags / hasFlags / joinN stay byte-identical and
 * monomorphic.
 * Validates first, then delegates: dead-handle and before-registerFlags behaviour
 * is exactly the production one.
 */
function checkMask(method, which, mask) {
    if (typeof mask !== 'number' || ((mask | 0) !== mask && (mask >>> 0) !== mask)) {
        throw new Error(
            `lite-arena: ${method}() ${which} mask must be a 32-bit integer, got ${
                typeof mask === 'number' ? String(mask) : describeSchemaValue(mask)} ` +
            '(a misspelled flag name reads undefined). (checked mode; OFF and zero-cost in production.)');
    }
}

/**
 * M-57: CHECKED-mode entity-handle error. A handle is the int32 spawn() returned; a
 * `>>> 0` / Uint32Array copy of a negative handle (generation >= 2048) passes the
 * production isAlive (it masks) but never matches a set's Int32Array `dense`, so
 * has / remove / despawn would fail open on it. Cold: called only from checkedIsAlive
 * once `(v | 0) !== v` is known; always throws. `v` is described like checkMask's.
 * @param {*} v - the rejected handle.
 * @throws {Error} Always.
 */
function checkHandle(v) {
    throw new Error(
        `lite-arena: an entity handle must be the int32 spawn() returned, got ${
            typeof v === 'number' ? String(v) : describeSchemaValue(v)} ` +
        '(a `>>> 0` / Uint32Array copy is unsigned: canonicalize with `h | 0`, or store handles in an ' +
        'Int32Array). (checked mode; OFF and zero-cost in production.)');
}

/**
 * @this {Arena} M-57: the checked isAlive, installed as an OWN property of a checked
 * arena only. Every entity method reaches isAlive through a property lookup
 * (`this.isAlive` / `this.arena.isAlive`), so despawn, ixDespawn, the flag methods
 * and the SparseSet add / has / remove / idx all reject a non-int32 handle (undefined,
 * NaN, a fraction, a `>>> 0` copy, a string) here, before any state write. An int32
 * goes to the prototype isAlive (production-exact; a subclass override is honoured).
 */
function checkedIsAlive(entity) {
    if ((entity | 0) !== entity) checkHandle(entity);
    return Object.getPrototypeOf(this).isAlive.call(this, entity);
}

/**
 * COLD: the options-bag door shared by registerFlags() / registerFlagsHi() (M-9 /
 * M-17 / M-40), registerComponent() (M-56) and the Arena constructor (M-86). The
 * caller has already ruled out undefined / null (an omitted bag). Throws unless `options` is an object (not an
 * array) whose every OWN key -- Symbol and non-enumerable keys too (Reflect.ownKeys)
 * -- is `allowed`, and whose prototype is Object.prototype or null (a PLAIN object).
 * Reads no option VALUE: each caller reads its one allowed key itself, once.
 * `method` names the caller in every message, so the flag methods' wording is
 * unchanged.
 * @param {string} method - 'registerFlags', 'registerFlagsHi', 'registerComponent' or 'Arena'.
 * @param {string} allowed - the one allowed own key ('indexed', 'buffers' or 'checked').
 * @param {*} options - the caller's options argument (not undefined / null).
 * @throws {Error} On a non-object, an array, any other own key, or a non-plain prototype.
 */
function checkOptionsBag(method, allowed, options) {
    let k;
    if (typeof options !== 'object' || Array.isArray(options)) {
        k = describeSchemaValue(options);
    } else {
        const keys = Reflect.ownKeys(options);
        for (let i = 0; i < keys.length; i++) {
            if (keys[i] !== allowed) { k = keys[i]; break; }
        }
    }
    if (k !== undefined) throw new Error(`lite-arena: ${method} options accept only "${allowed}"; got ${String(k)}`);
    const proto = Object.getPrototypeOf(options);
    if (proto !== Object.prototype && proto !== null) {
        const c = Object.getOwnPropertyDescriptor(proto, 'constructor');
        throw new Error(`lite-arena: ${method} options must be a plain object (prototype ` +
            `Object.prototype or null), got ${c && typeof c.value === 'function' && c.value.name
                ? (c.value.name === 'Object' ? 'an Object from another realm' : 'a ' + c.value.name)
                : 'an object with a custom prototype'}`);
    }
}

/**
 * COLD: the validation shared by registerFlags() and registerFlagsHi() (M-7 / M-8 /
 * M-9 / M-17). Throws before the caller allocates anything; returns the NOT yet
 * frozen null-prototype map name i -> `1 << i`. `method` names the caller in every
 * error message, so registerFlags()'s wording is unchanged. M-40: `indexed` is the
 * only allowed options key (any other own key, Symbol / non-enumerable too, throws
 * R1; checkOptionsBag); its VALUE is validated afterwards by ixMaskOf().
 * @param {string} method - 'registerFlags' or 'registerFlagsHi'.
 * @param {string[]} [names]
 * @param {Object} [options]
 * @returns {Object<string, number>}
 */
function flagMap(method, names, options) {
    if (options != null) checkOptionsBag(method, 'indexed', options);
    const list = names === undefined ? [] : names;
    if (!Array.isArray(list) || list.length > 32) {
        throw new Error(`lite-arena: ${method} names must be an array of <= 32 strings, got ${
            Array.isArray(list) ? list.length + ' names' : describeSchemaValue(list)}`);
    }
    const map = Object.create(null);
    for (let i = 0; i < list.length; i++) {
        const name = list[i];
        if (typeof name !== 'string' || name.length === 0 || name in map) {
            throw new Error(`lite-arena: ${method} name #${i} (${typeof name === 'string'
                ? JSON.stringify(name) : describeSchemaValue(name)}) is empty, not a string, or a duplicate`);
        }
        map[name] = 1 << i;
    }
    return map;
}

/**
 * COLD (F2, M-37): the indexed mask of registerFlags(Hi)(names, { indexed: [...] }).
 * Runs after flagMap() and before anything is allocated. Reads `indexed` ONLY as an
 * OWN key (an inherited Object.prototype.indexed is ignored); absent -> 0 (nothing
 * indexed, nothing installed). Each entry must be one of the names, once.
 * @param {string} method - 'registerFlags' or 'registerFlagsHi'.
 * @param {Object<string, number>} map - flagMap()'s name -> bit map.
 * @param {Object} [options]
 * @returns {number} int32 mask of the indexed bits (bit 31 negative).
 */
function ixMaskOf(method, map, options) {
    if (options == null || !Object.hasOwn(options, 'indexed')) return 0;
    const v = options.indexed;
    if (!Array.isArray(v)) {
        throw new Error(
            `lite-arena: ${method} options.indexed must be an array of flag names, got ${describeSchemaValue(v)}`);
    }
    let mask = 0;
    for (let j = 0; j < v.length; j++) {
        const x = v[j];
        const bit = typeof x === 'string' && x in map ? map[x] : 0;
        if (bit === 0 || (mask & bit) !== 0) {
            throw new Error(`lite-arena: ${method} options.indexed #${j} (${typeof x === 'string'
                ? JSON.stringify(x) : describeSchemaValue(x)}) is not one of the names, or a duplicate`);
        }
        mask |= bit;
    }
    return mask;
}

/** @this {Arena} */
function checkedSetFlags(entity, mask) {
    checkMask('setFlags', 'the', mask);
    return Object.getPrototypeOf(this).setFlags.call(this, entity, mask);
}

/** @this {Arena} */
function checkedClearFlags(entity, mask) {
    checkMask('clearFlags', 'the', mask);
    return Object.getPrototypeOf(this).clearFlags.call(this, entity, mask);
}

/**
 * @this {Arena} `excluded` may be OMITTED; a SUPPLIED one (arguments.length, M-25 -> M-60), a supplied
 * undefined included, must be a 32-bit integer like every other mask.
 */
function checkedHasFlags(entity, required, excluded) {
    checkMask('hasFlags', 'the required', required);
    if (arguments.length > 2) checkMask('hasFlags', 'the excluded', excluded);
    return Object.getPrototypeOf(this).hasFlags.call(this, entity, required, excluded);
}

/** @this {Arena} The Hi-word twin of checkedSetFlags (M-26). */
function checkedSetFlagsHi(entity, mask) {
    checkMask('setFlagsHi', 'the', mask);
    return Object.getPrototypeOf(this).setFlagsHi.call(this, entity, mask);
}

/** @this {Arena} The Hi-word twin of checkedClearFlags (M-26). */
function checkedClearFlagsHi(entity, mask) {
    checkMask('clearFlagsHi', 'the', mask);
    return Object.getPrototypeOf(this).clearFlagsHi.call(this, entity, mask);
}

/** @this {Arena} The Hi-word twin of checkedHasFlags (M-26); `excluded` may be omitted, not supplied undefined (M-60). */
function checkedHasFlagsHi(entity, required, excluded) {
    checkMask('hasFlagsHi', 'the required', required);
    if (arguments.length > 2) checkMask('hasFlagsHi', 'the excluded', excluded);
    return Object.getPrototypeOf(this).hasFlagsHi.call(this, entity, required, excluded);
}

/**
 * CHECKED-mode joinN set validation (S7 / M-13 / M-22). Throws when a required or
 * excluded set is not registered with `arena` (foreign SparseSet), when a set is
 * both required and excluded, or when `reqMask & excMask` != 0 or `reqMaskHi &
 * excMaskHi` != 0 (M-13 per word; a bit shared ACROSS the two words is fine;
 * masks already normalised `| 0`). Read-only: writes no arena state, so a throw here leaves the
 * join scratch, the epoch and every earlier plan untouched. Cold: called from
 * checkedJoinN (before the prototype joinN) and, as a guard, from the
 * CheckedJoinNPlan constructor. Each call validates what ITS reads of `required`
 * / `excluded` return; checked mode assumes plain arrays, so a getter or Proxy
 * whose contents change between reads is not covered.
 */
function checkJoinNSets(arena, required, excluded, reqMask, excMask, reqMaskHi, excMaskHi) {
    const reg = arena.components;
    const rn = reg.length;
    for (let i = 0; i < required.length; i++) {
        const s = required[i];
        let k = 0;
        while (k < rn && reg[k] !== s) k++;
        if (k === rn) {
            throw new Error(
                'lite-arena: joinN() required set #' + i + ' is not registered with this ' +
                'arena (foreign SparseSet). (checked mode.)');
        }
    }
    if (excluded != null) {
        for (let i = 0; i < excluded.length; i++) {
            const s = excluded[i];
            let k = 0;
            while (k < rn && reg[k] !== s) k++;
            if (k === rn) {
                throw new Error(
                    'lite-arena: joinN() excluded set #' + i + ' is not registered with this ' +
                    'arena (foreign SparseSet). (checked mode.)');
            }
        }
        // Contradiction: a set that is both required and excluded can never match.
        // Production yields the empty set naturally; checked mode names the bug.
        for (let i = 0; i < required.length; i++) {
            for (let j = 0; j < excluded.length; j++) {
                if (required[i] === excluded[j]) {
                    throw new Error(
                        'lite-arena: joinN() set appears in both required and excluded -- the ' +
                        'match is always empty. Remove it from one list. (checked mode.)');
                }
            }
        }
    }
    // Same contradiction for flag bits (M-13): a bit both required and excluded
    // can never match. Production returns a plan that matches nothing.
    if ((reqMask & excMask) !== 0) {
        throw new Error(
            'lite-arena: joinN() reqMask and excMask share bit(s) ' + (reqMask & excMask) +
            ' -- the match is always empty. Remove them from one mask. (checked mode.)');
    }
    // The Hi word (M-26): the same rule within that word only.
    if ((reqMaskHi & excMaskHi) !== 0) {
        throw new Error(
            'lite-arena: joinN() reqMaskHi and excMaskHi share bit(s) ' + (reqMaskHi & excMaskHi) +
            ' -- the match is always empty. Remove them from one mask. (checked mode.)');
    }
}

/**
 * @this {Arena} Checked joinN (M-20 / M-25 / M-22). Installed as an OWN property in
 * checked mode only, so the prototype joinN stays byte-identical (zero production
 * cost). Every check below runs BEFORE the prototype call, i.e. before any scratch
 * write or epoch bump, so a throw leaves every earlier checked plan live and its
 * others / excl untouched. Order: (1) null / empty `required` -> the prototype's
 * required-set error (M-11; masks are not inspected); (2) each mask argument that
 * is PRESENT (arguments.length, so a supplied `undefined` -- a misspelled flag --
 * throws, M-25) must be a 32-bit integer; an omitted mask is 0; (3) a non-zero
 * mask with no flag row -> the prototype's no-flags error (M-10); (4) foreign set,
 * set in both lists, shared mask bits (checkJoinNSets). The Hi masks (args 5-6,
 * M-26) follow the same rules: 'the required Hi' / 'the excluded Hi' in (2), the
 * Hi no-flags error in (3) (checkJoinNSets runs only when NEITHER word's no-flags
 * error will fire), per-word shared bits in (4).
 */
function checkedJoinN(required, excluded, reqMask, excMask, reqMaskHi, excMaskHi) {
    if (required != null && required.length !== 0) {
        const argc = arguments.length;
        if (argc > 2) checkMask('joinN', 'the required', reqMask);
        if (argc > 3) checkMask('joinN', 'the excluded', excMask);
        if (argc > 4) checkMask('joinN', 'the required Hi', reqMaskHi);
        if (argc > 5) checkMask('joinN', 'the excluded Hi', excMaskHi);
        const rm = reqMask | 0, xm = excMask | 0, rh = reqMaskHi | 0, xh = excMaskHi | 0;
        if (((rm | xm) === 0 || this.flags !== null) && ((rh | xh) === 0 || this.flagsHi !== null)) {
            checkJoinNSets(this, required, excluded, rm, xm, rh, xh);
        }
    }
    return Object.getPrototypeOf(this).joinN.call(
        this, required, excluded, reqMask, excMask, reqMaskHi, excMaskHi);
}

// ---- F2 indexed flags (M-35 .. M-42) -----------------------------------------
// Per indexed bit b of a word: a column _ixW[b] (Int32Array, bit (i & 31) of word
// i >>> 5 mirrors bit b of row[i]), a 2-level summary _ixS1[b] / _ixS2[b] (a
// summary bit is set iff its child word != 0) and a live count _ixCnt[b]. The
// helpers below take only small non-negative ints (slots, word indices); their -1
// result is a Smi. 0xFFFFF in the hot bodies is INDEX_MASK written as a literal (no
// context load / hole check, see spawn()); keep them equal.

/** HOT: set bit i in column w and its summaries (caller: a real 0 -> 1 row transition). */
function ixSet(w, s1, s2, i) {
    const k = i >>> 5;
    const v = w[k];
    w[k] = v | (1 << (i & 31));
    if (v === 0) {
        const k1 = k >>> 5;
        s1[k1] |= 1 << (k & 31);
        s2[k1 >>> 5] |= 1 << (k1 & 31);
    }
}

/** HOT: clear bit i in column w and its summaries (caller: a real 1 -> 0 row transition). */
function ixUnset(w, s1, s2, i) {
    const k = i >>> 5;
    const v = w[k] & ~(1 << (i & 31));
    w[k] = v;
    if (v === 0) {
        const k1 = k >>> 5;
        const u = s1[k1] & ~(1 << (k & 31));
        s1[k1] = u;
        if (u === 0) s2[k1 >>> 5] &= ~(1 << (k1 & 31));
    }
}

/** HOT: index of the first non-zero word of column w at or after word sw, or -1. */
function ixWordFrom(w, s1, s2, sw) {
    let k1 = sw >>> 5;
    if (k1 >= s1.length) return -1;
    let m = s1[k1] & (-1 << (sw & 31));
    if (m === 0) {
        const j = k1 + 1;
        let k2 = j >>> 5;
        const n2 = s2.length;
        if (k2 >= n2) return -1;
        let m2 = s2[k2] & (-1 << (j & 31));
        while (m2 === 0) {
            if (++k2 >= n2) return -1;
            m2 = s2[k2];
        }
        k1 = (k2 << 5) | (31 - Math.clz32(m2 & -m2));
        m = s1[k1];
    }
    return (k1 << 5) | (31 - Math.clz32(m & -m));
}

/**
 * @this {Arena} HOT own setFlags of an arena with an indexed word-0 flag (M-36).
 * Same contract as the prototype setFlags (M-33: convert first); the column changes
 * only on a real 0 -> 1 transition of an indexed bit.
 */
function ixSetFlags(entity, mask) {
    const m = mask | 0;
    if (!this.isAlive(entity)) return false;
    const s = entity & 0xFFFFF;
    const row = this.flags;
    const old = row[s];
    row[s] = old | m;
    let nw = m & ~old & this._ixMask;
    while (nw !== 0) {
        const b = 31 - Math.clz32(nw);
        nw ^= 1 << b;
        ixSet(this._ixW[b], this._ixS1[b], this._ixS2[b], s);
        this._ixCnt[b]++;
    }
    return true;
}

/** @this {Arena} HOT own clearFlags (M-36): the column changes only on a real 1 -> 0 transition. */
function ixClearFlags(entity, mask) {
    const m = mask | 0;
    if (!this.isAlive(entity)) return false;
    const s = entity & 0xFFFFF;
    const row = this.flags;
    const old = row[s];
    row[s] = old & ~m;
    let gone = m & old & this._ixMask;
    while (gone !== 0) {
        const b = 31 - Math.clz32(gone);
        gone ^= 1 << b;
        ixUnset(this._ixW[b], this._ixS1[b], this._ixS2[b], s);
        this._ixCnt[b]--;
    }
    return true;
}

/** @this {Arena} HOT own setFlagsHi (M-36): the Hi-word twin of ixSetFlags. */
function ixSetFlagsHi(entity, mask) {
    const m = mask | 0;
    if (!this.isAlive(entity)) return false;
    const s = entity & 0xFFFFF;
    const row = this.flagsHi;
    const old = row[s];
    row[s] = old | m;
    let nw = m & ~old & this._ixMaskHi;
    while (nw !== 0) {
        const b = 31 - Math.clz32(nw);
        nw ^= 1 << b;
        ixSet(this._ixWHi[b], this._ixS1Hi[b], this._ixS2Hi[b], s);
        this._ixCntHi[b]++;
    }
    return true;
}

/** @this {Arena} HOT own clearFlagsHi (M-36): the Hi-word twin of ixClearFlags. */
function ixClearFlagsHi(entity, mask) {
    const m = mask | 0;
    if (!this.isAlive(entity)) return false;
    const s = entity & 0xFFFFF;
    const row = this.flagsHi;
    const old = row[s];
    row[s] = old & ~m;
    let gone = m & old & this._ixMaskHi;
    while (gone !== 0) {
        const b = 31 - Math.clz32(gone);
        gone ^= 1 << b;
        ixUnset(this._ixWHi[b], this._ixS1Hi[b], this._ixS2Hi[b], s);
        this._ixCntHi[b]--;
    }
    return true;
}

/**
 * @this {Arena} HOT own despawn of an indexed arena (M-36 / M-42): drops a live
 * entity's indexed bits from the columns (word 0, then the Hi word when it has an
 * indexed flag), then runs Arena.prototype.despawn, which zeroes the rows. A
 * subclass despawn override is shadowed on an indexed arena (M-42).
 */
function ixDespawn(entity) {
    if (!this.isAlive(entity)) return false;
    const s = entity & 0xFFFFF;
    let g = this.flags[s] & this._ixMask;
    while (g !== 0) {
        const b = 31 - Math.clz32(g);
        g ^= 1 << b;
        ixUnset(this._ixW[b], this._ixS1[b], this._ixS2[b], s);
        this._ixCnt[b]--;
    }
    if (this._ixMaskHi !== 0) {
        g = this.flagsHi[s] & this._ixMaskHi;
        while (g !== 0) {
            const b = 31 - Math.clz32(g);
            g ^= 1 << b;
            ixUnset(this._ixWHi[b], this._ixS1Hi[b], this._ixS2Hi[b], s);
            this._ixCntHi[b]--;
        }
    }
    return Arena.prototype.despawn.call(this, entity);
}

// Checked + indexed (M-36): the M-18 check, then the INSTALLED ix body -- never the
// prototype (that would write the row and skip the column). Cold wrappers.
/** @this {Arena} */
function checkedIxSetFlags(entity, mask) {
    checkMask('setFlags', 'the', mask);
    return ixSetFlags.call(this, entity, mask);
}

/** @this {Arena} */
function checkedIxClearFlags(entity, mask) {
    checkMask('clearFlags', 'the', mask);
    return ixClearFlags.call(this, entity, mask);
}

/** @this {Arena} */
function checkedIxSetFlagsHi(entity, mask) {
    checkMask('setFlagsHi', 'the', mask);
    return ixSetFlagsHi.call(this, entity, mask);
}

/** @this {Arena} */
function checkedIxClearFlagsHi(entity, mask) {
    checkMask('clearFlagsHi', 'the', mask);
    return ixClearFlagsHi.call(this, entity, mask);
}

// Checked query wrappers (S3, M-41): installed in the checked block of every checked
// arena; the M-18 check on `flag`, then the prototype method (which validates the bit).
/** @this {Arena} */
function checkedFlagCount(flag) {
    checkMask('flagCount', 'the flag', flag);
    return Object.getPrototypeOf(this).flagCount.call(this, flag);
}

/** @this {Arena} */
function checkedFirstFlagged(flag) {
    checkMask('firstFlagged', 'the flag', flag);
    return Object.getPrototypeOf(this).firstFlagged.call(this, flag);
}

/** @this {Arena} M-41: M-18 + E-BIT on `flag`, M-18 on `prev` (production trusts both). */
function checkedNextFlagged(flag, prev) {
    checkMask('nextFlagged', 'the flag', flag);
    const f = flag | 0, mask = this._ixMask;
    if (f !== 1 << (31 - Math.clz32(f)) || (f & mask) === 0) throw ixFlagError('nextFlagged', flag, mask, '');
    checkMask('nextFlagged', 'the prev', prev);
    return Object.getPrototypeOf(this).nextFlagged.call(this, flag, prev);
}

/** @this {Arena} */
function checkedClearFlagAll(flag) {
    checkMask('clearFlagAll', 'the flag', flag);
    return Object.getPrototypeOf(this).clearFlagAll.call(this, flag);
}

/** @this {Arena} */
function checkedFlagCountHi(flag) {
    checkMask('flagCountHi', 'the flag', flag);
    return Object.getPrototypeOf(this).flagCountHi.call(this, flag);
}

/** @this {Arena} */
function checkedFirstFlaggedHi(flag) {
    checkMask('firstFlaggedHi', 'the flag', flag);
    return Object.getPrototypeOf(this).firstFlaggedHi.call(this, flag);
}

/** @this {Arena} M-41 for the Hi word. */
function checkedNextFlaggedHi(flag, prev) {
    checkMask('nextFlaggedHi', 'the flag', flag);
    const f = flag | 0, mask = this._ixMaskHi;
    if (f !== 1 << (31 - Math.clz32(f)) || (f & mask) === 0) throw ixFlagError('nextFlaggedHi', flag, mask, 'Hi');
    checkMask('nextFlaggedHi', 'the prev', prev);
    return Object.getPrototypeOf(this).nextFlaggedHi.call(this, flag, prev);
}

/** @this {Arena} */
function checkedClearFlagAllHi(flag) {
    checkMask('clearFlagAllHi', 'the flag', flag);
    return Object.getPrototypeOf(this).clearFlagAllHi.call(this, flag);
}

/**
 * COLD, once per word: installs the indexed write path as OWN methods (M-36; never
 * `delete`). Checked arenas get the checkedIx* wrappers (M-18 check, then the ix body).
 * @param {Arena} a
 * @param {boolean} hi - the Hi word (setFlagsHi / clearFlagsHi) or word 0.
 */
function ixInstall(a, hi) {
    const c = a._checked;
    if (hi) {
        a.setFlagsHi = c ? checkedIxSetFlagsHi : ixSetFlagsHi;
        a.clearFlagsHi = c ? checkedIxClearFlagsHi : ixClearFlagsHi;
    } else {
        a.setFlags = c ? checkedIxSetFlags : ixSetFlags;
        a.clearFlags = c ? checkedIxClearFlags : ixClearFlags;
    }
    a.despawn = ixDespawn;
}

/**
 * COLD: allocates the columns of every bit in `mask` for `cap` slots:
 * [W[32], S1[32], S2[32], count Int32Array(32)] (null for an unindexed bit).
 */
function ixColumns(mask, cap) {
    const nw = (cap + 31) >>> 5, n1 = (nw + 31) >>> 5, n2 = (n1 + 31) >>> 5;
    const w = [], s1 = [], s2 = [];
    for (let b = 0; b < 32; b++) {
        const on = (mask & (1 << b)) !== 0;
        w.push(on ? new Int32Array(nw) : null);
        s1.push(on ? new Int32Array(n1) : null);
        s2.push(on ? new Int32Array(n2) : null);
    }
    return [w, s1, s2, new Int32Array(32)];
}

/**
 * COLD: the Error of a bad `flag` argument. E-ROW when the word has no indexed flag
 * (mask 0), else E-BIT (S7, verbatim).
 * @param {string} m - the method name. @param {*} flag - as passed.
 * @param {number} mask - the word's indexed mask. @param {string} hi - '' or 'Hi'.
 * @returns {Error}
 */
function ixFlagError(m, flag, mask, hi) {
    if (mask === 0) {
        return new Error(`lite-arena: ${m}() needs registerFlags${hi}() with { indexed: [...] } first`);
    }
    return new Error(`lite-arena: ${m}() needs exactly one indexed flag bit (indexed mask 0x${
        (mask >>> 0).toString(16).padStart(8, '0')}), got ${
        typeof flag === 'number' ? String(flag) : describeSchemaValue(flag)}`);
}

/**
 * clearFlagAll body: walks column w, clears bit b in each flagged row, zeroes the
 * DATA words; the summaries are zeroed only AFTER the walk (the walk reads them, F-9a).
 */
function ixClearAll(row, w, s1, s2, b) {
    const keep = ~(1 << b);
    let k = ixWordFrom(w, s1, s2, 0);
    while (k >= 0) {
        let v = w[k];
        const base = k << 5;
        while (v !== 0) {
            const j = 31 - Math.clz32(v);
            v ^= 1 << j;
            row[base | j] &= keep;
        }
        w[k] = 0;
        k = ixWordFrom(w, s1, s2, k + 1);
    }
    s1.fill(0);
    s2.fill(0);
}

/** COLD (reserve): grows every column of `mask` to `cap` slots in place (copy W, rebuild S1 / S2; counts kept). */
function ixGrow(ws, s1s, s2s, mask, cap) {
    const c = ixColumns(mask, cap);
    for (let b = 0; b < 32; b++) {
        if ((mask & (1 << b)) === 0) continue;
        const w = c[0][b], s1 = c[1][b], s2 = c[2][b];
        w.set(ws[b]);
        for (let k = 0; k < w.length; k++) if (w[k] !== 0) s1[k >>> 5] |= 1 << (k & 31);
        for (let k = 0; k < s1.length; k++) if (s1[k] !== 0) s2[k >>> 5] |= 1 << (k & 31);
        ws[b] = w;
        s1s[b] = s1;
        s2s[b] = s2;
    }
}

/** COLD (clear): zeroes every column, summary and count of `mask` (no-op for mask 0). */
function ixReset(ws, s1s, s2s, cnt, mask) {
    if (mask === 0) return;
    for (let b = 0; b < 32; b++) {
        if ((mask & (1 << b)) === 0) continue;
        ws[b].fill(0);
        s1s[b].fill(0);
        s2s[b].fill(0);
    }
    cnt.fill(0);
}

export class Arena {
    /**
     * Allocates the memory pools for the ECS universe. Call once at setup.
     * @param {number} maxEntities - Hard cap on living entities. Must be an
     *   integer in the range [1, 1048575]. Values outside this range throw.
     * @param {{ checked?: boolean }} [options] - Optional. `checked: true` turns
     *   on development-mode assertions that are OFF and zero-cost in production:
     *   `join()` returns a plan that throws if read after a later `join()`
     *   superseded it, `idx()` throws on an entity that is dead or lacks the
     *   component, and `setFlags()` / `clearFlags()` / `hasFlags()` (and their
     *   Hi twins, M-26) throw unless every mask is a 32-bit integer (M-16/M-18; any int32 or uint32,
     *   so 0x80000000 passes; an omitted `hasFlags` excluded mask is fine, a supplied undefined throws,
     *   M-60), and every entity method throws on a handle that is not an int32 (M-57: `isAlive` is checked).
     *   Leave it off in shipping builds -- the production hot paths (join()'s
     *   reused scratch, the prototype `idx()` and the prototype flag methods)
     *   are byte-for-byte unaffected by this flag.
     *   M-86: `options` is undefined, null or a PLAIN object (prototype Object.prototype
     *   or null) whose only own key -- Symbol and non-enumerable keys count -- is
     *   `checked`; `{}` is unchecked. M-87: an own `checked` is read once and must be
     *   exactly true or false (an own undefined = unchecked); an inherited one is ignored.
     *   Validated after `maxEntities` and before anything is allocated.
     * @throws {Error} If `maxEntities` is not an integer in [1, 1048575] (checked first).
     * @throws {Error} M-86: `options` is not undefined / null / a plain object, or has an
     *   own key other than `checked` (`Arena options accept only "checked"; got <key>`).
     * @throws {Error} M-87: an own `options.checked` other than true / false / undefined
     *   (`Arena options.checked must be true or false, got <type>`).
     */
    constructor(maxEntities, options) {
        if (!Number.isInteger(maxEntities) || maxEntities < 1 || maxEntities > INDEX_MASK) {
            throw new Error(`lite-arena: maxEntities must be an integer in [1, ${INDEX_MASK}], got ${maxEntities}`);
        }

        // M-86 / M-87 / M-88: the options door, validated BEFORE any allocation or
        // state write (a maxEntities error above wins). A PLAIN object whose only own
        // key is `checked` (shared door; checkOptionsBag); `checked` is read ONCE, own
        // key only (an inherited Object.prototype.checked must not turn checks on),
        // and must be exactly true or false (an own undefined = unchecked).
        let checked = false;
        if (options != null) {
            checkOptionsBag('Arena', 'checked', options);
            if (Object.hasOwn(options, 'checked')) {
                const v = options.checked;
                if (v === true) checked = true;
                else if (v !== false && v !== undefined) {
                    throw new Error('lite-arena: Arena options.checked must be true or false, got ' +
                        describeSchemaValue(v));
                }
            }
        }

        this.capacity = maxEntities | 0;
        this.activeCount = 0 | 0;

        // Slots withdrawn by generation exhaustion (fail-closed rollover guard).
        // Bumped only in the despawn cold path; never read on any hot path.
        this.retiredCount = 0 | 0;

        // Generational anti-stale tracking. Every slot starts FREE at generation
        // 1, stored as `1 | FREE`: the FREE flag makes isAlive reject every
        // handle into a never-spawned slot -- the synthesized `0`, any gen-0
        // handle, and the gen-1 handle spawn() will hand out first. spawn()
        // strips FREE; despawn() bumps the generation and sets FREE again.
        // Retires at GEN_MASK, never wraps (see despawn()).
        this.generations = new Uint32Array(maxEntities).fill(1 | FREE);

        // O(1) internal implicit free-list. Each slot stores the next free index.
        this.freeList = new Uint32Array(maxEntities);
        for (let i = 0; i < maxEntities - 1; i++) {
            this.freeList[i] = (i + 1) | 0;
        }
        // Sentinel value indicating OOM (no more free slots).
        this.freeList[maxEntities - 1] = INDEX_MASK;
        this.freeHead = 0 | 0;

        /** @type {SparseSet[]} Components registered to this arena. */
        this.components = [];

        // Reused scratch for join(). Allocated ONCE here so join() -- a cold
        // per-system planner -- hands back references without allocating on any
        // call. Mutated in place and returned; see join() for the reuse contract.
        this._joinResult = { driver: null, other: null, count: 0 };

        // Reused scratch for joinN() (S7). Same zero-alloc contract as join():
        // the result object and its two backing arrays are allocated ONCE and
        // reused across calls. `_joinNOthers` / `_joinNExcl` are GROWN ONCE to
        // their high-water mark the first time a larger join appears, then never
        // reallocated -- callers read `othersCount` / `exclCount`, never `.length`,
        // so any stale tail beyond the live count is unobservable. See joinN().
        // `driverFlag` / `driverFlagCount` (S6, M-38) are the indexed-flag driver
        // hint: written by pickFlagDriver only on an arena with an indexed word-0
        // flag; every other arena keeps the constructed 0 / -1.
        this._joinNOthers = [];
        this._joinNExcl = [];
        this._joinNResult = {
            driver: null, count: 0,
            others: this._joinNOthers, othersCount: 0,
            excl: this._joinNExcl, exclCount: 0,
            reqMask: 0, excMask: 0, flags: null,
            reqMaskHi: 0, excMaskHi: 0, flagsHi: null,
            driverFlag: 0, driverFlagCount: -1,
        };

        // Optional development-mode assertions (AR-09 / AR-11). OFF by default and
        // never consulted on any production hot path. When on: join() hands back a
        // staleness-checked plan, every SparseSet gets a validating idx(), and the
        // arena gets validating setFlags/clearFlags/hasFlags (M-16), a joinN that
        // rejects a supplied non-32-bit-integer mask (M-20) and an isAlive that rejects
        // a non-int32 handle (M-57), all below.
        this._checked = checked;

        // Monotonic version stamp for join() plans, bumped on every checked join()
        // so a plan read after a subsequent join() throws instead of silently
        // reporting the newer join's driver/other/count. Unused when not checked.
        this._joinEpoch = 0 | 0;

        // Per-slot flag row (Int32Array, slot-indexed), null until registerFlags().
        // flagsHi: the second word (bits 32..63, M-26), null until registerFlagsHi().
        // indexMask: hot loops hoist `const m = arena.indexMask`, read `row[e & m]`.
        this.flags = null;
        this.flagsHi = null;
        this.indexMask = INDEX_MASK;

        // F2 indexed flags (M-35 .. M-39): the indexed mask of each word and, per
        // indexed bit, column / summaries / count (see ixSet). Every arena carries
        // these 10 fields (one shape); all stay 0 / null until registerFlags(Hi) is
        // given { indexed: [...] } naming a flag of that word. Private.
        this._ixMask = 0;
        this._ixW = null;
        this._ixS1 = null;
        this._ixS2 = null;
        this._ixCnt = null;
        this._ixMaskHi = 0;
        this._ixWHi = null;
        this._ixS1Hi = null;
        this._ixS2Hi = null;
        this._ixCntHi = null;

        // M-16 / M-20: checked mode only -- validating flag methods and joinN (mask
        // check) as OWN properties, so a production Arena keeps its exact instance
        // shape and prototype methods. The Hi word (M-26) mirrors them.
        if (this._checked) {
            this.setFlags = checkedSetFlags;
            this.clearFlags = checkedClearFlags;
            this.hasFlags = checkedHasFlags;
            this.setFlagsHi = checkedSetFlagsHi;
            this.clearFlagsHi = checkedClearFlagsHi;
            this.hasFlagsHi = checkedHasFlagsHi;
            this.isAlive = checkedIsAlive;  // M-57: a non-int32 handle throws (checkHandle)
            this.joinN = checkedJoinN;  // M-20 / M-22: validates masks + sets, then delegates
            // F2 queries (S3 / M-41): the M-18 check on `flag` (nextFlagged also E-BIT, and
            // M-18 on `prev`), then the prototype method.
            this.flagCount = checkedFlagCount;
            this.firstFlagged = checkedFirstFlagged;
            this.nextFlagged = checkedNextFlagged;
            this.clearFlagAll = checkedClearFlagAll;
            this.flagCountHi = checkedFlagCountHi;
            this.firstFlaggedHi = checkedFirstFlaggedHi;
            this.nextFlaggedHi = checkedNextFlaggedHi;
            this.clearFlagAllHi = checkedClearFlagAllHi;
        }
    }

    /**
     * O(1) entity allocation. Pops from the free list.
     * @returns {number} A 32-bit integer entity handle. The handle encodes
     *   both the slot index (low 20 bits) and the generation (high 12 bits).
     *   Always pass the handle as-is to other API methods; do not decompose it.
     * @throws {Error} If the arena is full.
     */
    spawn() {
        if (this.freeHead === INDEX_MASK) throw this._exhausted();

        const index = this.freeHead;
        this.freeHead = this.freeList[index];

        // A free slot always stores `gen | FREE`: XOR strips the flag and the
        // stripped generation is stored back, so the slot is live from here on.
        // If that invariant ever broke, XOR would SET FREE instead and the handle
        // would be dead on arrival (fail closed) -- never a gen-0 slot. `& GEN_MASK`
        // is rejected for that reason: on a slot without FREE it is a silent no-op
        // and on a poisoned one it stores 0. One `this.generations` load.
        // 0x2000 is FREE written as a literal: a module-const read here costs a
        // context load plus a TDZ hole check (+2 B of never-firing guard) in
        // this hot body. Keep it equal to FREE.
        const gens = this.generations;
        const gen = gens[index] ^ 0x2000;
        gens[index] = gen;
        this.activeCount = (this.activeCount + 1) | 0;

        // Note: bitwise OR treats operands as signed 32-bit, so a generation of
        // 2048 or more sets the sign bit and the handle is NEGATIVE. That is fine
        // -- but only because `dense` is an Int32Array (same signedness), so a
        // stored handle round-trips through `dense[i] === entity`. Returning
        // `(...) >>> 0` here would push high handles above 2^31, out of the SMI
        // range and into heap-boxed doubles -- an allocation on the spawn path.
        // The signed handle is correct; the container carries the signedness.
        return (gen << 20) | index;
    }

    /**
     * COLD: builds the Error thrown by `spawn()` when no slot is free. Split out
     * so spawn()'s already-cold exhaustion branch carries only `throw
     * this._exhausted()` and its allocation path stays byte-for-byte unchanged.
     *
     * Names the CAUSE. A genuinely full arena and a retirement-shrunk arena both
     * leave `freeHead` at the sentinel, but they are different problems: the first
     * wants more capacity, the second is churning a single slot to generation
     * exhaustion -- and there `activeCount` can be 0 while spawn() throws, which
     * without this message reads as a phantom leak. Both counts are reported
     * inline so the reader is not sent hunting for a leak a retired arena
     * does not have.
     * @returns {Error}
     */
    _exhausted() {
        if (this.retiredCount > 0) {
            return new Error(
                `lite-arena: out of memory -- no free slot. capacity=${this.capacity}, ` +
                `activeCount=${this.activeCount}, retiredCount=${this.retiredCount}. ` +
                `${this.retiredCount} slot(s) were permanently retired by generation ` +
                'exhaustion (fail-closed rollover; see retiredCount and ' +
                'decisions/0001-generational-rollover.md), so this arena holds at most ' +
                'capacity - retiredCount concurrent entities. Stop churning a single slot, ' +
                'or raise capacity with reserve().');
        }
        return new Error(
            `lite-arena: out of memory -- no free slot. capacity=${this.capacity}, ` +
            `activeCount=${this.activeCount}, retiredCount=0. The arena is full; despawn ` +
            'entities or raise capacity with reserve().');
    }

    /**
     * COLD: builds the Error thrown by `joinN()` when a non-zero flag mask is
     * passed to an arena that never called `registerFlags()` (M-10). Split out
     * like `_exhausted()` so joinN carries only `throw this._noFlags(rm, xm)`.
     * @param {number} rm - The normalised reqMask.
     * @param {number} xm - The normalised excMask.
     * @returns {Error}
     */
    _noFlags(rm, xm) {
        return new Error(
            `lite-arena: joinN() got reqMask=${rm}, excMask=${xm}, but this arena has no flag ` +
            'row (arena.flags is null). Call registerFlags() before passing a non-zero reqMask ' +
            'or excMask, or pass 0 / omit both masks.');
    }

    /**
     * COLD: builds the Error thrown by `joinN()` when a non-zero Hi flag mask is
     * passed to an arena that never called `registerFlagsHi()` (M-10 for the Hi
     * word, M-26 / M-27). The twin of `_noFlags()`.
     * @param {number} rh - The normalised reqMaskHi.
     * @param {number} xh - The normalised excMaskHi.
     * @returns {Error}
     */
    _noFlagsHi(rh, xh) {
        return new Error(
            `lite-arena: joinN() got reqMaskHi=${rh}, excMaskHi=${xh}, but this arena has no Hi flag ` +
            'row (arena.flagsHi is null). Call registerFlagsHi() before passing a non-zero reqMaskHi ' +
            'or excMaskHi, or pass 0 / omit both Hi masks.');
    }

    /**
     * Verifies if a handle points to a living entity.
     * Production: safe to call on any number; never throws (a Symbol / BigInt is the engine's
     * TypeError in both modes). Checked mode: throws unless `entity` is an int32 (M-57; a
     * `>>> 0` / Uint32Array copy is rejected).
     * @param {number} entity - The 32-bit handle.
     * @returns {boolean}
     */
    isAlive(entity) {
        const index = entity & INDEX_MASK;
        // Use >>> to prevent sign-extension from high generations.
        const gen = (entity >>> 20) & GEN_MASK;
        return this.generations[index] === gen;
    }

    /**
     * O(registered components) despawn. Removes the entity from all components, invalidates
     * its generation, and returns the slot to the free list.
     * Canonicalizes a live handle to its int32 form (`entity | 0`) after the isAlive check, so a
     * `>>> 0` / Uint32Array copy of a negative handle (generation >= 2048) is also removed from every
     * component, whose `dense` stores the int32 (M-57 / M-68). Checked mode rejects that copy instead.
     * @param {number} entity
     * @returns {boolean} True if successfully despawned, false if already dead
     *   (a free-slot handle is dead: FREE makes isAlive reject it).
     */
    despawn(entity) {
        if (!this.isAlive(entity)) return false;
        entity |= 0;   // M-68: AFTER the guard (canonicalizing first would let checked despawn accept a >>> 0 copy)

        const index = entity & INDEX_MASK;

        // 1. Remove from all registered component sets (O(1) swap-and-pop each).
        for (let i = 0; i < this.components.length; i++) {
            this.components[i].remove(entity);
        }

        this.activeCount = (this.activeCount - 1) | 0;

        // Zero the flag words before either exit: free and retired rows stay 0. The
        // Hi row exists only after the word-0 row (M-27), so its check nests inside.
        if (this.flags !== null) {
            this.flags[index] = 0;
            if (this.flagsHi !== null) this.flagsHi[index] = 0;
        }

        // 2. Advance the generation to invalidate stale handles in closures.
        //    A slot issues live generations 1..GEN_MASK. If this despawn returns
        //    the last one (GEN_MASK), the next bump would wrap and re-issue a
        //    previously-handed-out generation -- reopening the ABA hole. Fail
        //    closed instead: RETIRE the slot. Poison its generation to
        //    GEN_MASK + 1 (one bit above the 12-bit handle range, so isAlive
        //    rejects every handle, synthesized gen-0 included) and do NOT relink
        //    it into the free list, so spawn can never reuse it. Cold path only:
        //    isAlive() and idx() are untouched.
        if (this.generations[index] === GEN_MASK) {
            this.generations[index] = GEN_MASK + 1;
            this.retiredCount = (this.retiredCount + 1) | 0;
            return true;
        }

        // A relinked slot is FREE: set the flag with the bump, so no handle
        // matches it until spawn() strips the flag again. 0x2000 is FREE as a
        // literal (no hole check in this body; see spawn()). Keep it equal.
        this.generations[index] = (this.generations[index] + 1) | 0x2000;

        // 3. Return slot to the head of the free list.
        this.freeList[index] = this.freeHead;
        this.freeHead = index;

        return true;
    }

    /**
     * O(1) count of further entities that can be spawned right now:
     * `capacity - activeCount - retiredCount`. Equivalently the length of the
     * free list -- every slot is in exactly one of three states (live, free, or
     * retired), so `activeCount + retiredCount + remainingCapacity() === capacity`
     * holds at all times.
     *
     * Distinct from spare ADDRESS space: retirement (fail-closed rollover)
     * permanently withdraws slots, so a long-running arena's remainingCapacity()
     * can fall below `capacity - activeCount`. A `0` here with a low `activeCount`
     * and a non-zero `retiredCount` means slots have retired, NOT that the arena
     * is full -- the same distinction `spawn()`'s exhaustion throw now names.
     *
     * @returns {number} Slots available for `spawn()`; never negative.
     */
    remainingCapacity() {
        return (this.capacity - this.activeCount - this.retiredCount) | 0;
    }

    /**
     * Mounts a new SoA component definition to the arena.
     * Each key of the schema becomes a parallel TypedArray of length `capacity`.
     *
     * By default the arena allocates each field's backing array itself. Pass
     * `{ buffers }` to have each `data[key]` instead VIEW a buffer the caller
     * owns -- an `ArrayBuffer` or a `SharedArrayBuffer` -- so a component's
     * payload can live in memory shared with a Worker. When `buffers` is given it
     * must supply one correctly-sized buffer for EVERY schema field and no
     * others (validated fail-closed in both directions), each read from the map
     * once, and no buffer may back two fields; when omitted, the path
     * is byte-identical to own-allocation. The arena never frees, grows, or
     * reassigns a caller-supplied buffer -- see decisions/0006 and note that
     * `reserve()` refuses to grow an arena that has any caller-backed component.
     *
     * The tick loop is unaffected either way: `data.x` is the same
     * `Float32Array` whether it views an own buffer or a caller's.
     *
     * @param {Object<string, Function>} schema - e.g. `{ x: Float32Array, y: Float32Array }`.
     * @param {{ buffers?: Object<string, ArrayBufferLike> }} [options] - Optional.
     *   `buffers` maps each schema field to a caller-owned ArrayBuffer /
     *   SharedArrayBuffer of exactly `capacity * BYTES_PER_ELEMENT` bytes.
     *   M-56: when given (not undefined / null), `options` must be a PLAIN object
     *   whose only own key is `buffers` (Symbol / non-enumerable keys count);
     *   `{}` and `{ buffers: undefined }` own-allocate.
     * @returns {SparseSet}
     * @throws {Error} Non-plain options, an options key other than `buffers`, an
     *   invalid schema, or an invalid / aliased `buffers` map.
     */
    registerComponent(schema, options) {
        // M-56: a PLAIN options object whose only own key is `buffers` (shared
        // door with registerFlags; checkOptionsBag). `buffers` is read ONCE here.
        let buffers;
        if (options != null) {
            checkOptionsBag('registerComponent', 'buffers', options);
            // OWN key only (like ixMaskOf's `indexed`): an inherited
            // Object.prototype.buffers must not make a set caller-backed.
            if (Object.hasOwn(options, 'buffers')) buffers = options.buffers;
        }
        // M-62: the SparseSet constructor registers itself in this.components.
        return new SparseSet(this.capacity, schema, this, buffers);
    }

    /**
     * Registers a zero-size TAG component: a SparseSet that tracks membership
     * only, with no payload arrays. Exactly `registerComponent({})` -- `data`
     * is an empty object -- given a name so the intent reads at the call site.
     *
     * Use `add(e)` to tag, `has(e)` to test, `remove(e)` to untag, and iterate
     * `dense[0..count)` to walk every tagged entity. Like any component, tags
     * are cleared automatically on `despawn(e)`.
     *
     * @returns {SparseSet} A membership-only set (`data === {}`).
     */
    registerTag() {
        return this.registerComponent({});
    }

    /**
     * COLD, once: allocates `arena.flags` (Int32Array, one word per SLOT, all 0)
     * and returns a frozen null-prototype map name i -> `1 << i` (#32 ->
     * -2147483648). Validates before allocating (a throw allocates no row; on a re-entry the
     * inner call's row stands). No names / [] -> frozen {}. reserve() REPLACES arena.flags: re-read it.
     * F2 (M-37): `{ indexed: [names] }` INDEXES those flags -- flagCount / firstFlagged /
     * nextFlagged / clearFlagAll read a per-flag column kept in step by setFlags / clearFlags /
     * despawn, which become OWN methods of this arena (M-36; a subclass override of them is
     * shadowed, M-42). Write indexed bits only through the API: a direct `flags[i]` write on an
     * indexed bit desyncs the column (UNSUPPORTED, M-39). No `indexed` / [] installs nothing.
     * @param {string[]} [names] - <= 32 distinct non-empty strings.
     * @param {{ indexed?: string[] }} [options] - A plain object (prototype Object.prototype or
     *   null) whose only allowed own key is `indexed` (M-40): any other own key (Symbol /
     *   non-enumerable too) throws. `indexed` is read only as an own key: distinct names from `names`.
     * @returns {Readonly<Object<string, number>>}
     * @throws {Error} On a second call (or if a names getter or an options Proxy trap re-entered it),
     *   or on invalid names / options. A throw leaves arena.flags null and allocates no column.
     */
    registerFlags(names, options) {
        if (this.flags !== null) throw new Error('lite-arena: registerFlags() was already called on this arena');
        const map = flagMap('registerFlags', names, options);
        const ix = ixMaskOf('registerFlags', map, options);
        if (this.flags !== null) throw new Error('lite-arena: registerFlags() was already called on this arena');
        const row = new Int32Array(this.capacity);
        const cols = ix !== 0 ? ixColumns(ix, this.capacity) : null;
        this.flags = row;
        if (cols !== null) {
            this._ixW = cols[0];
            this._ixS1 = cols[1];
            this._ixS2 = cols[2];
            this._ixCnt = cols[3];
            this._ixMask = ix;
            ixInstall(this, false);
        }
        return Object.freeze(map);
    }

    /**
     * COLD, once: the SECOND flag word (M-26) -- bits 32..63 as their own 32-name
     * map. Allocates `arena.flagsHi` (Int32Array, one word per SLOT, all 0) and
     * returns a frozen null-prototype map name i -> `1 << i` (#32 -> -2147483648),
     * read and written with setFlagsHi / clearFlagsHi / hasFlagsHi and joinN()'s
     * reqMaskHi / excMaskHi. Needs registerFlags() first (M-27; registerFlags([])
     * for a Hi-only arena). The two maps are independent: a name may appear in
     * both. Same validation as registerFlags(), before allocating (a throw allocates no row;
     * on a re-entry the inner call's row stands). reserve() REPLACES arena.flagsHi: re-read it.
     * F2: `{ indexed: [names] }` indexes Hi flags exactly as registerFlags() does for word 0
     * (flagCountHi / firstFlaggedHi / nextFlaggedHi / clearFlagAllHi; own setFlagsHi /
     * clearFlagsHi / despawn).
     * @param {string[]} [names] - <= 32 distinct non-empty strings.
     * @param {{ indexed?: string[] }} [options] - A plain object (prototype Object.prototype or
     *   null) whose only allowed own key is `indexed` (M-40): any other own key (Symbol /
     *   non-enumerable too) throws.
     * @returns {Readonly<Object<string, number>>}
     * @throws {Error} On a second call (or if a names getter or an options Proxy trap re-entered it),
     *   before registerFlags(), or on invalid names / options. A throw leaves arena.flagsHi null.
     */
    registerFlagsHi(names, options) {
        if (this.flagsHi !== null) throw new Error('lite-arena: registerFlagsHi() was already called on this arena');
        if (this.flags === null) {
            throw new Error('lite-arena: registerFlagsHi() needs registerFlags() first ' +
                '(call registerFlags([]) for a Hi-only arena)');
        }
        const map = flagMap('registerFlagsHi', names, options);
        const ix = ixMaskOf('registerFlagsHi', map, options);
        if (this.flagsHi !== null) throw new Error('lite-arena: registerFlagsHi() was already called on this arena');
        const row = new Int32Array(this.capacity);
        const cols = ix !== 0 ? ixColumns(ix, this.capacity) : null;
        this.flagsHi = row;
        if (cols !== null) {
            this._ixWHi = cols[0];
            this._ixS1Hi = cols[1];
            this._ixS2Hi = cols[2];
            this._ixCntHi = cols[3];
            this._ixMaskHi = ix;
            ixInstall(this, true);
        }
        return Object.freeze(map);
    }

    /**
     * O(1): converts `mask | 0` first, then: false (no write) if dead, else ORs it into e's flag word. Needs
     * registerFlags().
     */
    setFlags(entity, mask) {
        const m = mask | 0;
        if (!this.isAlive(entity)) return false;
        this.flags[entity & INDEX_MASK] |= m;
        return true;
    }

    /**
     * O(1): converts `mask | 0` first, then: false (no write) if dead, else clears it in e's flag word. Needs
     * registerFlags().
     */
    clearFlags(entity, mask) {
        const m = mask | 0;
        if (!this.isAlive(entity)) return false;
        this.flags[entity & INDEX_MASK] &= ~m;
        return true;
    }

    /**
     * O(1): converts `required | 0` and `excluded | 0` first (each once), then: false if dead, else every
     * `required` bit set and no `excluded` bit (omitted -> 0). Needs registerFlags(). Checked mode throws
     * on a non-32-bit-integer mask, a SUPPLIED undefined `excluded` included (M-60).
     */
    hasFlags(entity, required, excluded) {
        const r = required | 0, x = excluded | 0;
        if (!this.isAlive(entity)) return false;
        const w = this.flags[entity & INDEX_MASK];
        return (w & r) === r && (w & x) === 0;
    }

    /**
     * O(1): converts `mask | 0` first, then: false (no write) if dead, else ORs it into e's Hi flag word.
     * Needs registerFlagsHi().
     */
    setFlagsHi(entity, mask) {
        const m = mask | 0;
        if (!this.isAlive(entity)) return false;
        this.flagsHi[entity & INDEX_MASK] |= m;
        return true;
    }

    /**
     * O(1): converts `mask | 0` first, then: false (no write) if dead, else clears it in e's Hi flag word.
     * Needs registerFlagsHi().
     */
    clearFlagsHi(entity, mask) {
        const m = mask | 0;
        if (!this.isAlive(entity)) return false;
        this.flagsHi[entity & INDEX_MASK] &= ~m;
        return true;
    }

    /**
     * O(1): converts `required | 0` and `excluded | 0` first (each once), then: false if dead, else every
     * `required` Hi bit set and no `excluded` Hi bit (omitted -> 0). Needs registerFlagsHi(). Checked mode
     * throws on a non-32-bit-integer mask, a SUPPLIED undefined `excluded` included (M-60).
     */
    hasFlagsHi(entity, required, excluded) {
        const r = required | 0, x = excluded | 0;
        if (!this.isAlive(entity)) return false;
        const w = this.flagsHi[entity & INDEX_MASK];
        return (w & r) === r && (w & x) === 0;
    }

    /**
     * F2, O(1): the number of live entities carrying the INDEXED word-0 flag `flag`
     * (a one-bit mask from registerFlags(names, { indexed })). Converts `flag | 0`
     * first; throws unless it is exactly one indexed bit (M-39), or when no word-0
     * flag is indexed.
     * @param {number} flag
     * @returns {number}
     */
    flagCount(flag) {
        const f = flag | 0, b = 31 - Math.clz32(f);
        if (f !== 1 << b || (f & this._ixMask) === 0) throw ixFlagError('flagCount', flag, this._ixMask, '');
        return this._ixCnt[b];
    }

    /**
     * F2: the handle of the lowest-slot live entity carrying the indexed flag, or -1.
     * Validates `flag` like flagCount(). Loop:
     * `for (let e = a.firstFlagged(F.x); e !== -1; e = a.nextFlagged(F.x, e))`.
     * @param {number} flag
     * @returns {number} entity handle or -1.
     */
    firstFlagged(flag) {
        const f = flag | 0, b = 31 - Math.clz32(f);
        if (f !== 1 << b || (f & this._ixMask) === 0) throw ixFlagError('firstFlagged', flag, this._ixMask, '');
        const w = this._ixW[b];
        let k = 0, v = w[0];
        if (v === 0) {
            k = ixWordFrom(w, this._ixS1[b], this._ixS2[b], 1);
            if (k < 0) return -1;
            v = w[k];
        }
        const i = (k << 5) | (31 - Math.clz32(v & -v));
        return (this.generations[i] << 20) | i;
    }

    /**
     * F2, HOT: the handle of the next live entity with the indexed flag in a slot
     * above `prev`'s SLOT, or -1. Continues from the slot and ignores prev's
     * generation (M-39): despawning or un-flagging `prev` inside the loop is fine; a
     * flag set mid-loop on a higher slot is visited, on a lower slot not. Production
     * TRUSTS `flag` (the one its loop gave firstFlagged); checked mode validates it.
     * @param {number} flag
     * @param {number} prev - the previous handle.
     * @returns {number} entity handle or -1.
     */
    nextFlagged(flag, prev) {
        const s = (prev & 0xFFFFF) + 1;
        if (s >= this.capacity) return -1;
        const b = 31 - Math.clz32(flag);
        const w = this._ixW[b];
        let k = s >>> 5;
        let v = w[k] & (-1 << (s & 31));
        if (v === 0) {
            k = ixWordFrom(w, this._ixS1[b], this._ixS2[b], k + 1);
            if (k < 0) return -1;
            v = w[k];
        }
        const i = (k << 5) | (31 - Math.clz32(v & -v));
        return (this.generations[i] << 20) | i;
    }

    /**
     * F2, O(flagged): clears the indexed flag on every entity carrying it (rows and
     * column); flagCount(flag) is 0 afterwards. Validates `flag` like flagCount().
     * @param {number} flag
     */
    clearFlagAll(flag) {
        const f = flag | 0, b = 31 - Math.clz32(f);
        if (f !== 1 << b || (f & this._ixMask) === 0) throw ixFlagError('clearFlagAll', flag, this._ixMask, '');
        ixClearAll(this.flags, this._ixW[b], this._ixS1[b], this._ixS2[b], b);
        this._ixCnt[b] = 0;
    }

    /** F2: the Hi-word twin of flagCount() (registerFlagsHi(names, { indexed })). */
    flagCountHi(flag) {
        const f = flag | 0, b = 31 - Math.clz32(f);
        if (f !== 1 << b || (f & this._ixMaskHi) === 0) throw ixFlagError('flagCountHi', flag, this._ixMaskHi, 'Hi');
        return this._ixCntHi[b];
    }

    /** F2: the Hi-word twin of firstFlagged(). */
    firstFlaggedHi(flag) {
        const f = flag | 0, b = 31 - Math.clz32(f);
        if (f !== 1 << b || (f & this._ixMaskHi) === 0) {
            throw ixFlagError('firstFlaggedHi', flag, this._ixMaskHi, 'Hi');
        }
        const w = this._ixWHi[b];
        let k = 0, v = w[0];
        if (v === 0) {
            k = ixWordFrom(w, this._ixS1Hi[b], this._ixS2Hi[b], 1);
            if (k < 0) return -1;
            v = w[k];
        }
        const i = (k << 5) | (31 - Math.clz32(v & -v));
        return (this.generations[i] << 20) | i;
    }

    /** F2, HOT: the Hi-word twin of nextFlagged() (same M-39 contract). */
    nextFlaggedHi(flag, prev) {
        const s = (prev & 0xFFFFF) + 1;
        if (s >= this.capacity) return -1;
        const b = 31 - Math.clz32(flag);
        const w = this._ixWHi[b];
        let k = s >>> 5;
        let v = w[k] & (-1 << (s & 31));
        if (v === 0) {
            k = ixWordFrom(w, this._ixS1Hi[b], this._ixS2Hi[b], k + 1);
            if (k < 0) return -1;
            v = w[k];
        }
        const i = (k << 5) | (31 - Math.clz32(v & -v));
        return (this.generations[i] << 20) | i;
    }

    /** F2: the Hi-word twin of clearFlagAll(). */
    clearFlagAllHi(flag) {
        const f = flag | 0, b = 31 - Math.clz32(f);
        if (f !== 1 << b || (f & this._ixMaskHi) === 0) {
            throw ixFlagError('clearFlagAllHi', flag, this._ixMaskHi, 'Hi');
        }
        ixClearAll(this.flagsHi, this._ixWHi[b], this._ixS1Hi[b], this._ixS2Hi[b], b);
        this._ixCntHi[b] = 0;
    }

    /**
     * Cold-path planner for a two-component join ("entities with A AND B").
     * Reads both counts and hands back the component with the SMALLER count as
     * the `driver`, so the caller iterates the rarer set and `has()`-checks the
     * other -- the cheapest way to intersect two sparse sets.
     *
     * This is NOT a query API and it does NOT iterate: it returns references so
     * the caller writes the tight loop themselves. It allocates nothing -- the
     * returned object is a scratch reused across calls, owned by the arena.
     * Read `driver` / `other` / `count` (or start your loop) BEFORE the next
     * `join()` call on this arena; do not retain the object across calls.
     *
     * @param {SparseSet} a
     * @param {SparseSet} b
     * @returns {{ driver: SparseSet, other: SparseSet, count: number }}
     *   `driver` is whichever of `a`/`b` has the smaller `count` (ties favour
     *   `a`); `other` is the remaining component; `count` is `driver.count`.
     *
     * @example
     *   // Iterate the rarer of Poisoned / Position, once per system (cold):
     *   const j = arena.join(Poisoned, Position);
     *   const drv = j.driver, oth = j.other, n = j.count;   // hoist, then loop
     *   for (let i = 0; i < n; i++) {
     *       const e = drv.dense[i];
     *       if (!oth.has(e)) continue;
     *       // ... e has BOTH components ...
     *   }
     */
    join(a, b) {
        const r = this._joinResult;
        if (a.count <= b.count) {
            r.driver = a; r.other = b; r.count = a.count;
        } else {
            r.driver = b; r.other = a; r.count = b.count;
        }
        // Production: hand back the reused scratch, zero allocation (Phase C proves
        // it -- the branch below is predicted-false and never runs). Checked mode:
        // stamp a fresh, staleness-guarded plan (AR-09) so a read after the next
        // join() throws instead of silently returning the newer plan's fields.
        if (this._checked) {
            this._joinEpoch = (this._joinEpoch + 1) | 0;
            return new CheckedJoinPlan(this, this._joinEpoch, r.driver, r.other, r.count);
        }
        return r;
    }

    /**
     * Cold-path planner for a k-way join with exclusions (S7): "entities with
     * every set in `required` AND none in `excluded`" -- e.g. "Renderable AND
     * Position AND Visible, but NOT Culled". The k-input generalization of
     * `join(a, b)`: it reads every count, hands back the SMALLEST `required` set
     * as the `driver` (so you iterate the globally rarest set), the remaining
     * required sets to `has()`-check, and the excluded sets to `!has()`-check.
     * `join(a, b)` is untouched and remains the fast two-set path.
     *
     * Like `join`, this does NOT iterate and allocates NOTHING on a call: the
     * returned object and its `others` / `excl` arrays are arena-owned scratch,
     * reused across calls. The two arrays grow ONCE to their high-water mark the
     * first time a larger join appears, then never reallocate -- so steady state
     * is zero-alloc. Read the fields (or run the loop) BEFORE the next
     * `join` / `joinN` on this arena; do not retain the object across calls.
     * Loop to `othersCount` / `exclCount`, NEVER `others.length` -- the arrays
     * may carry a stale tail from a larger prior call.
     *
     * Fail-closed: `required` null or empty throws (no driver, no honest result;
     * null is not zero). `excluded` null is the empty list. A set that appears in
     * both `required` and `excluded` is a contradiction whose only honest answer
     * is the empty set -- production yields it naturally (every driver element is
     * excluded, so every `!has` fails), checked mode throws to flag the bug.
     * A foreign set (not registered with this arena) is trusted in production
     * exactly as `join` trusts its inputs; checked mode validates and throws.
     *
     * Flag masks (M-4, optional): `reqMask` / `excMask` are normalised `| 0`
     * (omitted -> 0) and carried on the plan with a `flags` reference to
     * `arena.flags`, so the caller's loop does ONE row read per candidate. The
     * driver is still the smallest required SET; masks never change the plan's
     * sets. A non-zero mask on an arena without `registerFlags()` throws before
     * any state write (M-10); `required` empty still throws the required-set
     * error first (M-11). `reqMask & excMask` != 0 matches nothing in production
     * and throws in checked mode (M-13). Checked mode also throws when a SUPPLIED
     * mask is not a 32-bit integer (NaN, a fraction, a string, >= 2^32, or
     * `undefined` -- a misspelled flag name; M-20 / M-25) -- before any state
     * write. Only an OMITTED mask (fewer arguments) is 0 there; production
     * normalises with `| 0`, so a misspelled flag fails open (reads 0) in production.
     * `p.flags` is the row at plan time:
     * `reserve()` replaces `arena.flags`, so take a NEW plan after growing.
     * NOMINAL: a mask outside [-2^30, 2^30 - 1] (bit 30 != bit 31) may be a heap
     * number on pointer-compressed engines, so the plan field may hold one
     * there; hoist it into a local once per system, as below.
     * Hi word (M-26, optional): `reqMaskHi` / `excMaskHi` do the same against
     * `arena.flagsHi` (registerFlagsHi()) and ride on the plan as `reqMaskHi` /
     * `excMaskHi` / `flagsHi`; a non-zero Hi mask with no Hi row throws before
     * any state write (the word-0 no-flags error fires first when both apply).
     * Checked mode validates them like the word-0 masks ('the required Hi' /
     * 'the excluded Hi'; a Hi-only call pads args 3-4 with 0, 0 -- M-27).
     * Indexed flags (S6, M-38): driverFlag / driverFlagCount = the MASK and live
     * count of the rarest indexed required word-0 flag whose count is < count
     * (lowest bit wins a tie), else 0 / -1.
     *
     * @param {SparseSet[]} required  Non-empty; entities must be in ALL of these.
     * @param {SparseSet[]} [excluded]  Entities must be in NONE of these.
     * @param {number} [reqMask=0]  Every bit must be set in the entity's flag word.
     * @param {number} [excMask=0]  No bit may be set in the entity's flag word.
     * @param {number} [reqMaskHi=0]  Every bit must be set in the entity's Hi flag word.
     * @param {number} [excMaskHi=0]  No bit may be set in the entity's Hi flag word.
     * @returns {{ driver: SparseSet, count: number,
     *             others: SparseSet[], othersCount: number,
     *             excl: SparseSet[], exclCount: number,
     *             reqMask: number, excMask: number, flags: Int32Array|null,
     *             reqMaskHi: number, excMaskHi: number, flagsHi: Int32Array|null,
     *             driverFlag: number, driverFlagCount: number }}
     *
     * @example
     *   const REQ = [Renderable, Position, Visible], EXC = [Culled];  // hoist once
     *   const p = arena.joinN(REQ, EXC);
     *   const drv = p.driver, n = p.count;
     *   const oth = p.others, no = p.othersCount;
     *   const ex = p.excl, nx = p.exclCount;
     *   for (let i = 0; i < n; i++) {
     *       const e = drv.dense[i];
     *       let ok = true;
     *       for (let k = 0; k < no; k++) if (!oth[k].has(e)) { ok = false; break; }
     *       if (ok) for (let k = 0; k < nx; k++) if (ex[k].has(e)) { ok = false; break; }
     *       if (!ok) continue;
     *       // ... e has every required set and no excluded set ...
     *   }
     *
     * @example
     *   // Masked: same loop plus ONE flag-row read (F = arena.registerFlags([...])),
     *   // tested FIRST -- one array read rejects before any has() call.
     *   const p = arena.joinN(REQ, EXC, F.visible, F.culled);
     *   const row = p.flags, m = arena.indexMask, rm = p.reqMask, xm = p.excMask;
     *   // ... drv / n / oth / no / ex / nx hoisted as above ...
     *   for (let i = 0; i < n; i++) {
     *       const e = drv.dense[i];
     *       const w = row[e & m];
     *       if ((w & rm) !== rm || (w & xm) !== 0) continue;
     *       // ... then the others / excl has() checks as above ...
     *       // ... e has every required set, no excluded set, every reqMask bit
     *       //     and no excMask bit ...
     *   }
     */
    joinN(required, excluded, reqMask, excMask, reqMaskHi, excMaskHi) {
        // Fail closed: no required set means no driver and no honest result. An
        // empty match must be requested explicitly, never inferred from nothing.
        if (required == null || required.length === 0) {
            throw new Error(
                'lite-arena: joinN() needs at least one required set; got ' +
                (required == null ? 'null/undefined' : 'an empty array') +
                '. There is no driver and no honest result for zero required sets.');
        }

        // Flag masks (M-4): normalised `| 0` (omitted -> 0). A non-zero mask with no
        // flag row fails closed BEFORE any scratch write or epoch bump (M-10).
        // The Hi masks (M-26) likewise; the word-0 error keeps precedence. An int32
        // OR is falsy only when 0, so `(rm | xm) &&` tests "non-zero" in fewer
        // bytes than `!== 0` (M-28: joinN stays <= 460 B, TurboFan-inlinable).
        const rm = reqMask | 0, xm = excMask | 0, rh = reqMaskHi | 0, xh = excMaskHi | 0;
        if ((rm | xm) && this.flags === null) throw this._noFlags(rm, xm);
        if ((rh | xh) && this.flagsHi === null) throw this._noFlagsHi(rh, xh);

        // Pick the global-min-count driver among the required sets. Ties favour
        // the earlier set, matching join()'s "ties favour a".
        const rn = required.length;
        let driver = required[0];
        let best = driver.count;
        for (let i = 1; i < rn; i++) {
            const c = required[i].count;
            if (c < best) { best = c; driver = required[i]; }
        }

        // Fill the reused `others` scratch with every required set EXCEPT the one
        // chosen as driver. Skip the driver exactly once (a set may legitimately
        // be repeated in `required`; only the single driver instance is removed).
        const others = this._joinNOthers;
        let oc = 0, skipped = false;
        for (let i = 0; i < rn; i++) {
            const s = required[i];
            if (!skipped && s === driver) { skipped = true; continue; }
            others[oc++] = s;
        }

        // Fill the reused `excl` scratch. `excluded` null is the empty list.
        const excl = this._joinNExcl;
        let xc = 0;
        if (excluded != null) {
            const xn = excluded.length;
            for (let i = 0; i < xn; i++) excl[xc++] = excluded[i];
        }

        const r = this._joinNResult;
        r.driver = driver;
        r.count = driver.count;
        r.othersCount = oc;
        r.exclCount = xc;
        r.reqMask = rm;
        r.excMask = xm;
        r.flags = this.flags;
        r.reqMaskHi = rh;
        r.excMaskHi = xh;
        r.flagsHi = this.flagsHi;
        if (this._ixMask) pickFlagDriver(this, r);

        // Production: hand back the reused scratch, zero allocation. Checked mode:
        // stamp a fresh, staleness-guarded plan (AR-09) that also validates every
        // set is registered here and that no set is both required and excluded.
        // The stamp is a cold module function that reads the scratch just written
        // (M-28, measured at F1: inline, the construction cost joinN 69 B -- 489 -> 420
        // on node v26.8.2; joinN is 435 B since F2's hint call).
        if (this._checked) return stampCheckedJoinNPlan(this, required, excluded);
        return r;
    }

    /**
     * Explicit, opt-in capacity growth. The ONLY way the universe ever grows.
     *
     * There is deliberately no auto-grow: `spawn()` at capacity throws and never
     * calls this. Growth reallocates every backing array (arena-level and every
     * component's `dense` + each `data.*`), so it MUST be caller-initiated and
     * MUST happen between frames -- never inside a hot loop. Live contents are
     * copied, so every handle, every membership, and every dense index survives.
     *
     * LOUD CAVEAT -- STALE HOISTED REFERENCES: after `reserve()` returns true,
     * every typed-array reference you previously hoisted (`const x = comp.data.x`,
     * or a saved `arena.generations` / `comp.dense`) points at the OLD, discarded
     * buffer. Re-read `comp.data.x` (etc.) after reserving. This is by design and
     * is exactly why growth is not implicit: an auto-grow would invalidate those
     * references mid-frame with no call site to blame.
     *
     * Cold path only: reserve() changes no method body (`spawn` / `despawn` /
     * `isAlive` / `idx` read the replaced buffers through `this`), and nothing on
     * any hot path ever reaches this method.
     *
     * S5 -- caller-backed components (option A, exclusive): `reserve()` throws if
     * ANY registered component views caller-supplied buffers. Growth reallocates
     * every `data.*`, which the arena cannot do to a buffer it does not own, and
     * there is no synchronous way to tell a Worker its view just detached. The
     * smallest honest contract is to forbid the combination; S6 revisits it once
     * a shared epoch exists to signal a re-hoist. See decisions/0006.
     *
     * M-59: the no-op is decided first. `newCapacity <= capacity` returns false on
     * EVERY arena -- caller-backed, rebound or detached included -- and only a
     * real growth request reaches the caller-backed / detached refusals.
     *
     * @param {number} newCapacity - Target capacity. Must be an integer
     *   <= 1048575 (the 20-bit handle-index ceiling).
     * @returns {boolean} `true` if the arena grew; `false` (a no-op) if
     *   `newCapacity <= capacity`.
     * @throws {Error} If `newCapacity` is not an integer or exceeds 1048575, or
     *   (only when `newCapacity > capacity`) any registered component is
     *   caller-backed or has a detached field.
     */
    reserve(newCapacity) {
        if (!Number.isInteger(newCapacity) || newCapacity > INDEX_MASK) {
            throw new Error(`lite-arena: reserve capacity must be an integer <= ${INDEX_MASK}, got ${newCapacity}`);
        }
        // Grow-only. Shrinking would strand live entities in dropped slots, so a
        // request for the same-or-smaller capacity is a defined no-op -- checked
        // BEFORE the caller-backed / detached scans below (M-59), so a no-op
        // returns false on every arena instead of throwing.
        if (newCapacity <= this.capacity) return false;
        // S5 option A: refuse to grow an arena with any caller-backed component --
        // the arena never resizes a buffer it does not own. Cold scan; names the
        // first offending component (registration index + its fields) so the
        // caller knows which registerComponent(schema, { buffers }) call to fix.
        for (let i = 0; i < this.components.length; i++) {
            if (this.components[i]._callerBacked) {
                const fields = Object.keys(this.components[i].data).join(', ');
                throw new Error(
                    `lite-arena: reserve() cannot grow this arena because component #${i} ` +
                    `(fields: ${fields || '<tag>'}) is backed by caller-supplied buffers, which the ` +
                    'arena never resizes or reassigns. Size caller-backed buffers for the maximum ' +
                    'capacity you need up front, or register the component with own-allocation if it ' +
                    'must grow. See decisions/0006-caller-supplied-buffers.md');
            }
            // S6: refuse a component with any DETACHED field -- its backing buffer
            // was transferred to a Worker and not yet rebound, so `_grow`'s
            // `newArr.set(detachedArr)` would silently copy zero bytes. An
            // own-allocated set that was transferred out is not `_callerBacked`,
            // so this is a separate, truthful check (a detached view is
            // byteLength 0). Fail closed. See decisions/0007-transferable-roundtrip.md.
            const data = this.components[i].data;
            const dkeys = Object.keys(data);
            for (let k = 0; k < dkeys.length; k++) {
                if (data[dkeys[k]].byteLength === 0) {
                    throw new Error(
                        `lite-arena: reserve() cannot grow this arena because component #${i} has a detached ` +
                        `field "${dkeys[k]}" -- its backing buffer was transferred to a Worker and not yet ` +
                        'rebound. Rebind the returned buffer (comp.rebind({ ... })) before calling reserve(). ' +
                        'See decisions/0007-transferable-roundtrip.md');
                }
            }
        }

        const oldCapacity = this.capacity;

        // Generations: copy live/free/retired state verbatim; initialize the new
        // slots to `1 | FREE` (same as the constructor) so no handle into the
        // new region -- gen 0 or gen 1 -- is accepted by isAlive before spawn().
        const newGenerations = new Uint32Array(newCapacity);
        newGenerations.set(this.generations);
        newGenerations.fill(1 | FREE, oldCapacity);
        this.generations = newGenerations;

        // Free list: copy the existing chain intact, then push the fresh slots
        // [oldCapacity, newCapacity) onto the head so spawn() hands them out
        // first. The tail of the new chain points at the old freeHead -- which
        // is INDEX_MASK when the arena was full, correctly terminating the list.
        const newFreeList = new Uint32Array(newCapacity);
        newFreeList.set(this.freeList);
        for (let i = oldCapacity; i < newCapacity - 1; i++) {
            newFreeList[i] = (i + 1) | 0;
        }
        newFreeList[newCapacity - 1] = this.freeHead;
        this.freeList = newFreeList;
        this.freeHead = oldCapacity | 0;

        // Grow every registered component in lockstep. Copies live contents;
        // stale [count, capacity) tails are copied too but never read.
        for (let i = 0; i < this.components.length; i++) {
            this.components[i]._grow(newCapacity);
        }

        // Flag row: copy, new slots 0. Replaces arena.flags (re-read after growing).
        if (this.flags !== null) {
            const newFlags = new Int32Array(newCapacity);
            newFlags.set(this.flags);
            this.flags = newFlags;
            // The joinN scratch must not retain the old row (a plan read after
            // reserve() is invalid anyway; this only drops the reference).
            this._joinNResult.flags = this.flags;
        }
        // Hi flag row (M-26): same copy; replaces arena.flagsHi (re-read after growing).
        if (this.flagsHi !== null) {
            const newFlagsHi = new Int32Array(newCapacity);
            newFlagsHi.set(this.flagsHi);
            this.flagsHi = newFlagsHi;
            this._joinNResult.flagsHi = this.flagsHi;
        }
        // F2 indexed columns (S5): copy each column, rebuild its summaries; counts kept.
        if (this._ixMask !== 0) ixGrow(this._ixW, this._ixS1, this._ixS2, this._ixMask, newCapacity);
        if (this._ixMaskHi !== 0) ixGrow(this._ixWHi, this._ixS1Hi, this._ixS2Hi, this._ixMaskHi, newCapacity);

        this.capacity = newCapacity | 0;
        return true;
    }

    /**
     * Resets the arena to empty WITHOUT reallocating -- rebuilds the free list,
     * advances every generation, revives every retired slot, and drops every
     * registered component's `count` to 0. O(capacity); a cold, between-frames
     * operation, never a per-frame call. Allocates nothing: it only overwrites
     * buffers that already exist.
     *
     * HANDLE POLICY (decided; see decisions/0004): every entity handle minted
     * before `clear()` is INVALID afterward. clear() advances each slot's
     * generation, so `isAlive()` rejects every pre-clear handle -- the honest
     * contract of a reset. Retired slots are REVIVED by the same step (their
     * poison generation maps back into the live range), so the arena regains its
     * full capacity and `retiredCount` returns to 0. Do not retain or test any
     * pre-clear handle across a clear().
     */
    clear() {
        const cap = this.capacity;
        const gens = this.generations;
        const free = this.freeList;

        // Advance every generation to a fresh value in [1, GEN_MASK] and mark it
        // FREE (every slot is on the free list after a clear). FREE is stripped
        // first, so a free slot advances exactly like a live one. The map
        // g -> ((g & ~FREE) % GEN_MASK) + 1 does three jobs at once: it bumps a
        // live or free slot (so its outstanding handle no longer matches
        // isAlive), it wraps GEN_MASK -> 1, and it revives a retired slot (poison
        // GEN_MASK+1 -> 2) back into a spawnable generation. The generation is
        // never 0 and never GEN_MASK+1 (retired), and always differs from the
        // slot's pre-clear generation -- so every slot ends free and reusable,
        // and every pre-clear handle is rejected.
        for (let i = 0; i < cap; i++) {
            gens[i] = (((gens[i] & ~FREE) % GEN_MASK) + 1) | FREE;
        }

        // Rebuild the implicit free list across the whole capacity -- revived slots
        // included -- exactly as the constructor laid it out.
        for (let i = 0; i < cap - 1; i++) free[i] = (i + 1) | 0;
        free[cap - 1] = INDEX_MASK;
        this.freeHead = 0 | 0;

        // Empty every component without touching a buffer: the tail at
        // [count, capacity) is undefined by the SparseSet contract, so dropping
        // count to 0 is a complete logical reset with zero allocation.
        for (let i = 0; i < this.components.length; i++) {
            this.components[i].count = 0 | 0;
        }

        if (this.flags !== null) this.flags.fill(0);
        if (this.flagsHi !== null) this.flagsHi.fill(0);
        // F2 (S5): every indexed column, summary and count -> 0, in step with the rows.
        if ((this._ixMask | this._ixMaskHi) !== 0) {
            ixReset(this._ixW, this._ixS1, this._ixS2, this._ixCnt, this._ixMask);
            ixReset(this._ixWHi, this._ixS1Hi, this._ixS2Hi, this._ixCntHi, this._ixMaskHi);
        }

        this.activeCount = 0 | 0;
        this.retiredCount = 0 | 0;
    }
}

/**
 * COLD PATH (E1): re-point `set._cols` at the current `set.data` views after
 * `_grow` or `rebind` replaced one or more of them. Overwrites the existing
 * slots in place (same length, same key order as the constructor built them;
 * `data` never gains or loses a key), so the array keeps its elements kind and
 * never grows. A module function, not a prototype method, so the public method
 * surface is unchanged.
 *
 * @param {SparseSet} set
 */
function syncCols(set) {
    const keys = Object.keys(set.data);
    const cols = set._cols;
    for (let i = 0; i < keys.length; i++) cols[i] = set.data[keys[i]];
}

export class SparseSet {
    /**
     * Construct a sparse-set-backed component pool. Prefer
     * `arena.registerComponent(schema)` over calling this directly; the two are
     * equivalent except that registerComponent() also validates its options bag.
     * M-62: either way the set registers itself in `arena.components` (its last
     * step, after every throw), so reserve() grows it and despawn() / clear()
     * clean it. A construction that throws registers nothing.
     *
     * @param {number} maxEntities
     * @param {Object<string, Function>} schema
     * @param {Arena} arena
     * @param {Object<string, ArrayBufferLike>} [buffers] - Optional caller-owned
     *   backing buffers, one per schema field (see `Arena.registerComponent`).
     *   When supplied, each `data[key]` views `buffers[key]` instead of a freshly
     *   allocated array; validated fail-closed in both directions, each key read
     *   once, no buffer shared by two fields.
     */
    constructor(maxEntities, schema, arena, buffers) {
        // AR-10: a SparseSet whose capacity does not match its arena's is a trap
        // -- writes past `sparse.length` are silently discarded. Fail closed:
        // require a real arena and an exactly-matching capacity.
        // `arena.registerComponent()` always passes `arena.capacity`, so this
        // only ever fires on hand-rolled construction. (A direct set is
        // registered too, M-62: see the last statement of this constructor.)
        if (!(arena instanceof Arena)) {
            throw new Error('lite-arena: SparseSet requires the owning Arena; use arena.registerComponent(schema)');
        }
        if (maxEntities !== arena.capacity) {
            throw new Error(
                `lite-arena: SparseSet capacity (${maxEntities}) must equal the arena capacity ` +
                `(${arena.capacity}); use arena.registerComponent(schema)`);
        }
        // AR-03 / AR-04: reject a lying schema before allocating anything.
        validateSchema(schema);

        // S5: if the caller supplied backing buffers, validate them fail-closed
        // (both directions, exact sizes) BEFORE building any view. Only `data.*`
        // payload can be caller-backed; `sparse` and `dense` remain private
        // own-buffer arrays -- sharing the read path (count/dense) is S6.
        //
        // OMITTED (undefined) means own-allocate. Any OTHER provided value --
        // including null -- goes through validation and fails closed: a caller
        // who wrote `{ buffers: someVar }` with `someVar` accidentally null wants
        // a loud error, not a silent private allocation they think is shared.
        const callerBacked = buffers !== undefined;
        const keys = Object.keys(schema);
        // O-3 / M-61: one read per field; the views below are built from bufs[i].
        const bufs = callerBacked ? validateBuffers(schema, keys, buffers, maxEntities) : null;

        this.arena = arena;
        this.count = 0 | 0;

        // Maps global entity index -> local dense array index.
        // Stale slots may contain garbage; always validate via `has()`.
        this.sparse = new Uint32Array(maxEntities);

        // Contiguous array of living entity handles. Indices [0, count) are valid.
        // MUST be Int32Array, not Uint32Array: a handle is `(gen << 20) | index`,
        // a SIGNED 32-bit int that goes NEGATIVE once a slot reaches generation
        // 2048 (the sign bit lands in the generation field). `dense` stores whole
        // handles and `has()`/`add()` compare `dense[i] === entity` -- so the
        // stored form and the compared form must share signedness. A Uint32Array
        // stored the unsigned bit pattern and every such comparison went silently
        // false for gen >= 2048, corrupting has/add/remove and the despawn cascade.
        this.dense = new Int32Array(maxEntities);

        // AR-04: null-prototype bag. A schema key of `toString` / `constructor`
        // lands in a clean own slot instead of colliding with an inherited
        // Object.prototype member. `data` is built only from own, enumerable,
        // string keys, already validated by validateSchema() above. Nothing on a
        // hot path enumerates it: remove() swaps through `_cols` (below).
        /** @type {Object<string, ArrayBufferView>} Parallel SoA payload arrays. */
        this.data = Object.create(null);

        // E1: the same column views as a dense array, in `data` key order (a tag
        // set has none). remove()'s swap walks this by index: a `for...in` over
        // the dictionary-mode null-prototype `data` has no enum cache and
        // allocated on a swapping remove until tier-up. Every write to a `data` slot
        // (`_grow`, `rebind`) is followed by syncCols(), which rewrites these
        // slots in place. Assigned right after `data`, so arena / count / sparse /
        // dense / data keep their in-object offsets.
        /** @type {ArrayBufferView[]} */
        this._cols = [];
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            const TypedArrayConstructor = schema[key];
            // Own-allocation is byte-identical to 1.6.1. The caller-backed branch
            // builds a length-bounded view [0, maxEntities) over the supplied
            // buffer -- validateBuffers already proved it spans exactly that.
            this.data[key] = callerBacked
                ? new TypedArrayConstructor(bufs[i], 0, maxEntities)
                : new TypedArrayConstructor(maxEntities);
            this._cols.push(this.data[key]);
        }

        // S5: mark caller-backed sets so reserve() can refuse to grow them (it
        // cannot resize a buffer it does not own; see decisions/0006). The flag is
        // an OWN property set ONLY on the caller path, so an own-allocated set --
        // the production default -- never carries it (its shape is the 1.6.1
        // field set plus `_cols`).
        if (callerBacked) this._callerBacked = true;

        // AR-11: in checked mode only, shadow the prototype idx() with a validating
        // one, installed as an OWN property so the production idx() fast path is
        // never touched and stays monomorphic for every unchecked set. See checkedIdx.
        if (arena._checked) {
            this.idx = checkedIdx;
        }

        // M-62: register LAST, after every throw above, so a failed construction
        // leaves arena.components untouched and a direct `new SparseSet(...)` is
        // grown by reserve(), cleared by despawn() / clear() like any other set.
        arena.components.push(this);
    }

    /**
     * O(1) membership check. Returns false for dead handles. Production trusts the
     * handle (a `>>> 0` copy of a negative handle reads false); checked mode throws
     * on a non-int32 handle (M-57, the arena's checked isAlive).
     * @param {number} entity
     * @returns {boolean}
     */
    has(entity) {
        if (!this.arena.isAlive(entity)) return false;
        const index = entity & INDEX_MASK;
        const denseIdx = this.sparse[index];
        return denseIdx < this.count && this.dense[denseIdx] === entity;
    }

    /**
     * O(1) attachment. If the entity is dead, returns -1. If the entity
     * already has this component, returns the existing dense index.
     * Pass the int32 handle spawn() returned: production trusts it (a `>>> 0`
     * copy of a negative handle is never found by has(), so a repeat add appends
     * again); checked mode throws on a non-int32 handle (M-57).
     * @param {number} entity
     * @returns {number} The integer index to read/write into `this.data` arrays,
     *   or -1 if the entity is dead.
     */
    add(entity) {
        if (!this.arena.isAlive(entity)) return -1;

        const index = entity & INDEX_MASK;
        const currentDense = this.sparse[index];

        // Inline duplicate check. The full-handle comparison (including generation)
        // correctly rejects stale slot entries left over from previous swap-and-pops.
        if (currentDense < this.count && this.dense[currentDense] === entity) {
            return currentDense; // Already added.
        }

        const denseIdx = this.count;
        this.sparse[index] = denseIdx;
        this.dense[denseIdx] = entity;
        this.count = (denseIdx + 1) | 0;

        return denseIdx;
    }

    /**
     * O(1) Swap-and-Pop removal. Keeps the dense arrays perfectly contiguous
     * without O(N) shifts.
     *
     * Note: Does NOT zero out the slot at `count` after popping. Stale data
     * at indices >= count is undefined; iterate only [0, count).
     *
     * @param {number} entity
     * @returns {boolean} True if removed, false if not found (checked mode throws on a
     *   non-int32 handle, M-57; see has()).
     */
    remove(entity) {
        if (!this.has(entity)) return false;

        const index = entity & INDEX_MASK;
        const denseIdx = this.sparse[index];
        const lastDenseIdx = (this.count - 1) | 0;

        // If it's not the very last element, move the last element into this slot.
        if (denseIdx !== lastDenseIdx) {
            const lastEntity = this.dense[lastDenseIdx];
            const lastIndex = lastEntity & INDEX_MASK;

            this.dense[denseIdx] = lastEntity;
            this.sparse[lastIndex] = denseIdx;

            // Swap all parallel SoA data arrays (indexed walk, no for-in).
            const cols = this._cols;
            for (let i = 0; i < cols.length; i++) {
                const arr = cols[i];
                arr[denseIdx] = arr[lastDenseIdx];
            }
        }

        this.count = lastDenseIdx;
        return true;
    }

    /**
     * ULTRA-FAST PATH: Returns the dense-array index for an entity.
     *
     * Skips both the alive check and the membership check. Only safe to call
     * inside tight loops where you have *already* validated via `has()` or you
     * are iterating `dense[0..count)` (which is guaranteed valid).
     *
     * @param {number} entity
     * @returns {number}
     */
    idx(entity) {
        return this.sparse[entity & INDEX_MASK];
    }

    /**
     * INTERNAL, COLD PATH: reallocate this set's backing arrays to a larger
     * capacity, copying every existing element. Driven only by `Arena.reserve()`
     * (which grows all components in lockstep); never call it directly, and never
     * from a hot loop. `count` and every dense index are preserved, so live
     * membership and SoA payloads survive unchanged -- only the buffers move.
     *
     * @param {number} newCapacity - Strictly greater than the current length.
     */
    _grow(newCapacity) {
        const newSparse = new Uint32Array(newCapacity);
        newSparse.set(this.sparse);
        this.sparse = newSparse;

        // Int32Array, matching the constructor: `dense` holds signed handles.
        const newDense = new Int32Array(newCapacity);
        newDense.set(this.dense);
        this.dense = newDense;

        // Reallocate each parallel SoA array to the SAME typed-array type.
        for (const key in this.data) {
            const old = this.data[key];
            const grown = new old.constructor(newCapacity);
            grown.set(old);
            this.data[key] = grown;
        }
        syncCols(this);
    }

    /**
     * COLD PATH: collect the backing `ArrayBuffer`(s) for the given fields,
     * ready to spread into a `postMessage(msg, transferList)` transfer list.
     * This is the SEND half of a transferable round-trip (S6): hand a field's
     * buffer to a Worker, let it transform the payload in place, and get it back
     * via `rebind()`.
     *
     * It does NOT detach anything itself -- transferring the returned buffer is
     * what detaches the sender's view; `isDetached()` reads the truth afterward.
     * Sugar over `comp.data[key].buffer`, but it validates the field names and
     * returns them in a transfer-ready array. See
     * decisions/0007-transferable-roundtrip.md.
     *
     * @param {string[]} [keys] - fields to collect; omit for every field.
     * @returns {ArrayBufferLike[]} the backing buffers, in `keys` order.
     * @throws {Error} If `keys` is not an array, or names a field not in the schema.
     */
    detach(keys) {
        const fields = keys === undefined ? Object.keys(this.data) : keys;
        if (!Array.isArray(fields)) {
            throw new Error(
                'lite-arena: detach() expects an array of field names (or no argument for all fields), ' +
                `got ${describeSchemaValue(keys)}`);
        }
        const out = [];
        for (let i = 0; i < fields.length; i++) {
            const key = fields[i];
            if (!Object.prototype.hasOwnProperty.call(this.data, key)) {
                throw new Error(
                    `lite-arena: detach() was asked for field "${key}", which is not a field in this ` +
                    'component schema. See decisions/0007-transferable-roundtrip.md');
            }
            out.push(this.data[key].buffer);
        }
        return out;
    }

    /**
     * COLD PATH: is this field's backing buffer currently detached -- transferred
     * away and not yet rebound? TRUTHFUL, not bookkept: transferring a buffer
     * detaches its view to zero length, so this reads `byteLength === 0` directly
     * (a live field spans `capacity * BYTES_PER_ELEMENT > 0`). No flag to fall
     * out of sync.
     *
     * Use it as a ONCE-PER-FRAME system guard -- iterating a detached field is a
     * caller bug -- never per element. Raw `data[key][i]` reads cannot be
     * intercepted without taxing the hot path, so this cheap guard is the
     * sanctioned fail-closed check. See decisions/0007-transferable-roundtrip.md.
     *
     * @param {string} key
     * @returns {boolean}
     * @throws {Error} If `key` is not a field in the schema.
     */
    isDetached(key) {
        if (!Object.prototype.hasOwnProperty.call(this.data, key)) {
            throw new Error(
                `lite-arena: isDetached() was asked about field "${key}", which is not a field in this ` +
                'component schema. See decisions/0007-transferable-roundtrip.md');
        }
        return this.data[key].byteLength === 0;
    }

    /**
     * COLD PATH: re-point one or more `data[key]` views at caller-supplied
     * buffers -- typically the ones a Worker just transferred back. This is the
     * RETURN half of a transferable round-trip (S6): `detach()` -> transfer ->
     * Worker transforms -> transfer back -> `rebind()`.
     *
     * `buffers` is a PARTIAL map `{ [field]: ArrayBufferLike }`: only the
     * supplied fields are re-pointed; every other field is left exactly as it was
     * (rebind just the field(s) that came home). Fail-closed like registration --
     * an unknown schema key, a wrong-typed buffer, or one that does not span
     * exactly `capacity * BYTES_PER_ELEMENT` throws, naming the field, and
     * NOTHING is re-pointed until every supplied buffer has passed (no
     * half-applied state). A garbage buffer returned by a Worker throws instead
     * of silently corrupting the component.
     *
     * After a successful rebind the set is marked caller-backed, so `reserve()`
     * refuses to grow it -- the arena never resizes a buffer it does not own.
     * See decisions/0007-transferable-roundtrip.md.
     *
     * @param {Object<string, ArrayBufferLike>} buffers - partial field -> buffer map.
     * @throws {Error} Non-object/empty map, unknown key, wrong type, or wrong size.
     */
    rebind(buffers) {
        if (buffers === null || typeof buffers !== 'object') {
            throw new Error(
                'lite-arena: rebind() requires an object mapping one or more component fields to an ' +
                `ArrayBuffer or SharedArrayBuffer, got ${describeSchemaValue(buffers)}`);
        }
        const keys = Object.keys(buffers);
        if (keys.length === 0) {
            throw new Error(
                'lite-arena: rebind() was given an empty buffers map -- nothing to rebind. Supply the ' +
                'field(s) whose buffers a Worker transferred back, e.g. rebind({ x: returnedBuffer }).');
        }
        const hasSAB = typeof SharedArrayBuffer === 'function';
        const capacity = this.arena.capacity;
        // Validate EVERY supplied buffer, then build EVERY view, before
        // re-pointing anything, so a bad buffer (or a view constructor that
        // throws) in a multi-field rebind leaves the component untouched. Each
        // buffer is read from the map exactly ONCE: a getter cannot hand back a
        // different value after validation.
        const bufs = new Array(keys.length);
        const dataKeys = Object.keys(this.data);
        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (!Object.prototype.hasOwnProperty.call(this.data, key)) {
                throw new Error(
                    `lite-arena: rebind() was given a buffer for "${key}", which is not a field in this ` +
                    'component schema. Every buffer must map to a declared field. ' +
                    'See decisions/0007-transferable-roundtrip.md');
            }
            const buf = buffers[key];
            bufs[i] = buf;
            // The field's TypedArray constructor survives detachment on the view
            // itself, so there is no need to retain the schema separately.
            validateBufferTypeAndSize(key, buf, this.data[key].constructor, capacity, hasSAB);
            // F-4 / M-61: no buffer may back two fields -- neither another
            // supplied field nor a field this call leaves in place (its CURRENT
            // buffer). `keys` is the captured key list; the map is not re-read.
            let other;
            for (let j = 0; j < i; j++) {
                if (bufs[j] === buf) { other = keys[j]; break; }
            }
            if (other === undefined) {
                for (let j = 0; j < dataKeys.length; j++) {
                    const dk = dataKeys[j];
                    if (keys.indexOf(dk) < 0 && this.data[dk].buffer === buf) { other = dk; break; }
                }
            }
            if (other !== undefined) {
                throw new Error(
                    `lite-arena: rebind() was given a buffer for "${key}" that is already used by field ` +
                    `"${other}" -- each field needs its own buffer. ` +
                    'See decisions/0007-transferable-roundtrip.md');
            }
        }
        // All valid: build a fresh length-bounded view per supplied field. A
        // throw here still leaves data and _cols untouched.
        const views = new Array(keys.length);
        for (let i = 0; i < keys.length; i++) {
            views[i] = new (this.data[keys[i]].constructor)(bufs[i], 0, capacity);
        }
        // Every view built: re-point the fields, then resync the column cache.
        for (let i = 0; i < keys.length; i++) {
            this.data[keys[i]] = views[i];
        }
        syncCols(this);
        this._callerBacked = true;
    }
}

/**
 * Checked-mode wrapper for a `join()` plan (AR-09). Only ever constructed when
 * the arena was created with `{ checked: true }`; production `join()` returns the
 * plain reused scratch and never allocates one of these. It snapshots the plan
 * and validates on every field read that no later `join()` has superseded it --
 * the reused-scratch contract ("consume before the next join()") made loud
 * instead of silently handing back the newer join's driver/other/count.
 *
 * Structurally a `{ driver, other, count }`, so it is a drop-in for the
 * production scratch at every call site.
 */
class CheckedJoinPlan {
    constructor(arena, epoch, driver, other, count) {
        this._arena = arena;
        this._epoch = epoch;
        this._driver = driver;
        this._other = other;
        this._count = count;
    }

    _live() {
        if (this._arena._joinEpoch !== this._epoch) {
            throw new Error(
                'lite-arena: stale join() plan read. A later join() on this arena superseded ' +
                'it -- the plan is a single-use scratch; read driver/other/count (or run your ' +
                'loop) before calling join() again. (checked mode.)');
        }
    }

    get driver() { this._live(); return this._driver; }
    get other()  { this._live(); return this._other; }
    get count()  { this._live(); return this._count; }
}

/**
 * COLD: the indexed-flag driver hint of joinN() (S6; M-38 / M-44). joinN() calls it
 * only when `a._ixMask !== 0`, so `a._ixCnt` is allocated (A4); a Hi-only indexed
 * arena never reaches it and keeps the constructed 0 / -1. Reads `r.reqMask`,
 * `r.count` (the driver's count) and `a._ixCnt`; over the indexed required word-0
 * bits `r.reqMask & a._ixMask` it picks the rarest bit b with `a._ixCnt[b] <
 * r.count` (STRICT; the lowest bit wins a tie) and ALWAYS writes `r.driverFlag`
 * (the MASK `1 << b`, so bit 31 is -2147483648) and `r.driverFlagCount`
 * (`a._ixCnt[b]`); no qualifying bit writes 0 / -1. r.count, r.driver and every
 * other field are unchanged. It reads r.reqMask itself so no bit-31 int32 crosses
 * a call V8 may not inline as an argument (M-44). Ints only, zero allocation.
 * @param {Arena} a
 * @param {object} r - `a._joinNResult`, just written by joinN()
 */
function pickFlagDriver(a, r) {
    const cnt = a._ixCnt, n = r.count;
    let m = r.reqMask & a._ixMask;
    let flag = 0, best = -1;
    // High-to-low walk (the ixSetFlags idiom); `<=` lets a lower bit win a tie.
    while (m !== 0) {
        const b = 31 - Math.clz32(m);
        m ^= 1 << b;
        const c = cnt[b];
        if (c < n && (best === -1 || c <= best)) { flag = 1 << b; best = c; }
    }
    r.driverFlag = flag;
    r.driverFlagCount = best;
}

/**
 * COLD, checked mode only: the tail of the prototype joinN() when `arena._checked`.
 * Bumps the shared epoch, then wraps the scratch joinN() has JUST written
 * (`arena._joinNResult`: driver, count, others / excl and their counts, both
 * words' masks and rows, the driver-flag hint) in a fresh CheckedJoinNPlan. Same
 * values and order as an inline construction; kept out of joinN() only for its
 * bytecode budget (M-28).
 * @param {Arena} arena
 * @param {SparseSet[]} required
 * @param {SparseSet[]|null|undefined} excluded
 * @returns {CheckedJoinNPlan}
 */
function stampCheckedJoinNPlan(arena, required, excluded) {
    const r = arena._joinNResult;
    arena._joinEpoch = (arena._joinEpoch + 1) | 0;
    return new CheckedJoinNPlan(
        arena, arena._joinEpoch, required, excluded, r.driver, r.count, r.others, r.othersCount,
        r.excl, r.exclCount, r.reqMask, r.excMask, r.flags, r.reqMaskHi, r.excMaskHi, r.flagsHi,
        r.driverFlag, r.driverFlagCount);
}

/**
 * Checked-mode wrapper for a `joinN()` plan (S7 / AR-09). Only ever constructed
 * when the arena was created with `{ checked: true }`; production `joinN()`
 * returns the plain reused scratch and never allocates one of these. Beyond the
 * shared-epoch staleness guard (a later `join` OR `joinN` supersedes it), checked
 * joinN rejects the mistakes production trusts the caller not to make: a set not
 * registered with this arena (foreign set), a set that is both required and
 * excluded, and `(reqMask & excMask) !== 0` (M-13) -- see checkJoinNSets, run by
 * checkedJoinN before any state write (M-22) and re-run here as a guard.
 *
 * Structurally a `{ driver, count, others, othersCount, excl, exclCount,
 * reqMask, excMask, flags, reqMaskHi, excMaskHi, flagsHi, driverFlag, driverFlagCount }`,
 * so it is a drop-in for the production scratch at every call site (M-43).
 */
class CheckedJoinNPlan {
    constructor(arena, epoch, required, excluded, driver, count, others, othersCount, excl, exclCount,
        reqMask, excMask, flags, reqMaskHi, excMaskHi, flagsHi, driverFlag, driverFlagCount) {
        // Fail-closed guard for a call that bypassed checkedJoinN (e.g.
        // `Arena.prototype.joinN.call(checkedArena, ...)`): the prototype has already
        // bumped the epoch, so a throw here stales every earlier plan (their reads
        // throw) instead of leaving one aliasing the overwritten others / excl
        // scratch. Through checkedJoinN with plain arrays it re-reads the same
        // sets and passes. It validates only what ITS reads return, not what
        // the prototype joinN's own reads (driver pick, others / excl fill)
        // returned: a list whose contents change between reads (a getter or
        // Proxy) can make a foreign set the driver, or put one into others /
        // excl, with no throw.
        // Checked mode assumes plain arrays; that case is not covered.
        checkJoinNSets(arena, required, excluded, reqMask, excMask, reqMaskHi, excMaskHi);

        this._arena = arena;
        this._epoch = epoch;
        this._driver = driver;
        this._count = count;
        this._others = others;
        this._othersCount = othersCount;
        this._excl = excl;
        this._exclCount = exclCount;
        this._reqMask = reqMask;
        this._excMask = excMask;
        this._flags = flags;
        this._reqMaskHi = reqMaskHi;
        this._excMaskHi = excMaskHi;
        this._flagsHi = flagsHi;
        this._driverFlag = driverFlag;
        this._driverFlagCount = driverFlagCount;
    }

    _live() {
        if (this._arena._joinEpoch !== this._epoch) {
            throw new Error(
                'lite-arena: stale joinN() plan read. A later join()/joinN() on this arena ' +
                'superseded it -- the plan is a single-use scratch; read its fields (or run your ' +
                'loop) before calling join()/joinN() again. (checked mode.)');
        }
    }

    get driver()      { this._live(); return this._driver; }
    get count()       { this._live(); return this._count; }
    get others()      { this._live(); return this._others; }
    get othersCount() { this._live(); return this._othersCount; }
    get excl()        { this._live(); return this._excl; }
    get exclCount()   { this._live(); return this._exclCount; }
    get reqMask()     { this._live(); return this._reqMask; }
    get excMask()     { this._live(); return this._excMask; }
    get flags()       { this._live(); return this._flags; }
    get reqMaskHi()   { this._live(); return this._reqMaskHi; }
    get excMaskHi()   { this._live(); return this._excMaskHi; }
    get flagsHi()     { this._live(); return this._flagsHi; }
    get driverFlag()      { this._live(); return this._driverFlag; }
    get driverFlagCount() { this._live(); return this._driverFlagCount; }
}
