# @zakkster/lite-arena

[![npm version](https://img.shields.io/npm/v/@zakkster/lite-arena.svg?style=for-the-badge&color=latest)](https://www.npmjs.com/package/@zakkster/lite-arena)
[![sponsor](https://img.shields.io/badge/sponsor-PeshoVurtoleta-ea4aaa.svg?logo=github)](https://github.com/sponsors/PeshoVurtoleta)
![Zero-GC](https://img.shields.io/badge/Zero--GC-Engine-00C853?style=for-the-badge&logo=leaf&logoColor=white)
[![npm bundle size](https://img.shields.io/bundlephobia/minzip/@zakkster/lite-arena?style=for-the-badge)](https://bundlephobia.com/result?p=@zakkster/lite-arena)
[![npm downloads](https://img.shields.io/npm/dm/@zakkster/lite-arena?style=for-the-badge&color=blue)](https://www.npmjs.com/package/@zakkster/lite-arena)
[![npm total downloads](https://img.shields.io/npm/dt/@zakkster/lite-arena?style=for-the-badge&color=blue)](https://www.npmjs.com/package/@zakkster/lite-arena)
![TypeScript](https://img.shields.io/badge/TypeScript-Types-informational?style=for-the-badge)
![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen?style=for-the-badge)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](https://opensource.org/licenses/MIT)

**Pre-allocated, zero-GC Entity-Component-System for 60 fps simulations, particle systems, and bullet-hell hot loops.**

One allocation per component, for the lifetime of the universe. No `new Map`, no `splice`, no `delete obj.field` deopts. Generational handles close the ABA problem through despawn and rollover (not across `clear()`; see [Edge cases](#edge-cases--guarantees)). Swap-and-pop keeps your iteration loop dense and cache-friendly.

```js
import { Arena } from '@zakkster/lite-arena';

const arena = new Arena(10_000);

const Pos = arena.registerComponent({ x: Float32Array, y: Float32Array });
const Vel = arena.registerComponent({ vx: Float32Array, vy: Float32Array });

// Spawn a few thousand particles up-front.
for (let i = 0; i < 5_000; i++) {
  const e = arena.spawn();
  Pos.add(e); Vel.add(e);
  const k = Pos.idx(e);
  Pos.data.x[k] = Math.random() * 800;
  Pos.data.y[k] = Math.random() * 600;
  Vel.data.vx[k] = (Math.random() - 0.5) * 100;
  Vel.data.vy[k] = (Math.random() - 0.5) * 100;
}

// Hot loop — zero allocations, monomorphic typed-array reads.
function tick(dt) {
  const n = Pos.count;
  const px = Pos.data.x, py = Pos.data.y;
  const vx = Vel.data.vx, vy = Vel.data.vy;
  for (let i = 0; i < n; i++) {
    px[i] += vx[i] * dt;
    py[i] += vy[i] * dt;
  }
}
```

---

## Contents

- [Why](#why) · [Install](#install) · [Quick start](#quick-start)
- [How it works](#how-it-works)
- [Case study: a 50,000-particle simulation](#case-study-a-50000-particle-simulation)
- [API reference](#api-reference) (incl. [Entity flags](#entity-flags))
- [Benchmarks](#benchmarks)
- [Testing (for clients & QA)](#testing-for-clients--qa)
- [Running the demo](#running-the-demo)
- [Browser & engine compatibility](#browser--engine-compatibility)
- [Edge cases & guarantees](#edge-cases--guarantees)
- [FAQ](#faq) · [License](#license)

---

## Why

Game-loop JavaScript has a distinctive failure mode: **per-entity object graphs**. It looks like this, and it's what every engine starts as:

```js
// The code you write first, and regret around 5,000 entities in.
class Particle {
  constructor() {
    this.x = 0; this.y = 0;
    this.vx = 0; this.vy = 0;
    this.alive = true;
  }
}
const particles = [];

function tick(dt) {
  for (const p of particles) {
    if (!p.alive) continue;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
  }
  // Remove dead ones:
  for (let i = particles.length - 1; i >= 0; i--) {
    if (!particles[i].alive) particles.splice(i, 1);
  }
}
```

Three failure modes are baked in:

1. **Object property reads are polymorphic.** As soon as `particles` mixes shapes (subclasses, dynamically added fields), the JIT can't inline `p.x` and falls back to a megamorphic cache lookup. Roughly 4-10× slowdown vs. typed-array reads (illustrative, NOMINAL; not measured in this repo).
2. **Every `splice` is O(n).** Removing 30 % of a 10k particle array per frame = 1.5M shifts per second (illustrative, NOMINAL).
3. **Every dead particle becomes garbage.** Major-GC pauses show up as periodic 30 ms hitches (illustrative, NOMINAL) in a 16.67 ms frame budget (arithmetic: 1000 / 60).

```mermaid
flowchart LR
    subgraph N["Naive class-based path"]
        direction TB
        N1["new Particle per spawn<br/>allocates object + properties"]
        N2["Array#push / splice<br/>polymorphic shape access"]
        N3["GC pressure<br/>~MB/s of garbage"]
        N4["ICs degrade<br/>polymorphic deopts"]
        N1 --> N2 --> N3 --> N4 -.-> N1
    end
    subgraph A["lite-arena path"]
        direction TB
        A0["Pre-allocate at startup<br/>one TypedArray per field"]
        A1["spawn -> O(1) free-list pop"]
        A2["Iterate data.x[0..count)<br/>monomorphic TypedArray reads"]
        A3["Despawn -> O(registered components)<br/>swap-and-pop, dense stays contiguous"]
        A0 --> A1 --> A2 --> A3 -.->|no garbage| A1
    end
```

`@zakkster/lite-arena` owns the pre-allocated memory and gives you a tight loop where every component access is a `Float32Array[i]`. Nothing fancy. That's the point.

### What this is *not*

- **Not a game engine.** No renderer, no physics, no scene graph.
- **Not a query language.** No `arena.query(Position, Velocity).each(...)`. Iterate `dense[0..count)` directly — JIT inlines it perfectly.
- **Not magic.** A hand-rolled struct-of-arrays with no bookkeeping matched it on iteration and was 10.8x faster on spawn/despawn churn (REPORTED, v1.6.1 run; see [benchmarks](#benchmarks)). This library trades that for **multi-component composition, generational handles, automatic cascade-delete, and dense iteration** in a single file.

---

## Install

```bash
npm i @zakkster/lite-arena
```

ESM-only. No dependencies. Ships TypeScript definitions alongside the source.

```js
import { Arena } from '@zakkster/lite-arena';
```

You can also drop `./Arena.js` into your project directly — it's one file.

---

## Quick start

```js
import { Arena } from '@zakkster/lite-arena';

// 1. Pre-allocate the universe.
const arena = new Arena(20_000);

// 2. Declare components as SoA schemas. Each key becomes a parallel TypedArray.
const Position = arena.registerComponent({ x: Float32Array, y: Float32Array });
const Health   = arena.registerComponent({ hp: Uint16Array, maxHp: Uint16Array });
const Sprite   = arena.registerComponent({ tileId: Uint16Array });

// 3. Spawn entities and attach components.
function spawnEnemy(x, y) {
  const e = arena.spawn();
  Position.add(e);
  Health.add(e);
  Sprite.add(e);

  const pi = Position.idx(e);
  const hi = Health.idx(e);
  const si = Sprite.idx(e);

  Position.data.x[pi] = x;   Position.data.y[pi] = y;
  Health.data.hp[hi]  = 100; Health.data.maxHp[hi] = 100;
  Sprite.data.tileId[si] = 17;

  return e;
}

// 4. Systems iterate dense[0..count) — no querying, no callbacks.
function physicsSystem(dt) {
  const n = Position.count;
  const x = Position.data.x;
  const y = Position.data.y;
  for (let i = 0; i < n; i++) {
    x[i] += 1.5 * dt;
    y[i] += 0.0 * dt;
  }
}

// 5. Despawn is O(registered components) and cascades to every component automatically.
function killEntity(e) {
  arena.despawn(e); // removes from Position, Health, Sprite in one call.
}
```

---

## How it works

### Memory layout

```mermaid
flowchart TB
    subgraph A["Arena — one allocation set per component"]
        direction LR
        G["generations<br/>Uint32Array(capacity)<br/>handle staleness check"]
        F["freeList<br/>Uint32Array(capacity)<br/>implicit linked free list"]
    end
    subgraph C["Component (Position)"]
        direction LR
        S["sparse[entIdx] -> denseIdx<br/>O(1) lookup"]
        D["dense[0..count)<br/>packed live handles"]
        DA["data.x : Float32Array<br/>data.y : Float32Array<br/>parallel SoA"]
        S --> D
        D --- DA
    end
    A -.-> C
```

Three guarantees fall out of this layout:

- **`dense[0..count)` is always contiguous.** Iteration is a tight `for` loop over typed-array reads — exactly what V8/JSC/SpiderMonkey love.
- **Removal is O(1).** Swap-and-pop moves the last live entry into the gap; both the dense array and every parallel data array stay packed.
- **Stale handles are caught.** Each despawn bumps a 12-bit generation counter; an old handle's gen no longer matches its slot's gen.

### The canonical hot loop

```mermaid
sequenceDiagram
    participant App
    participant Arena
    participant Comp as Component (SparseSet)

    Note over App,Comp: Setup (once)
    App->>Arena: new Arena(maxEntities)
    App->>Arena: arena.registerComponent(schema)
    Arena-->>App: SparseSet { data, dense, count, ... }

    loop Spawn phase
        App->>Arena: e = arena.spawn()
        App->>Comp: comp.add(e)
        App->>App: hoist k = comp.idx(e)<br/>comp.data.field[k] = value
    end

    loop Every frame
        Note over App: const n = comp.count<br/>const x = comp.data.x  ← hoist
        loop for i in 0..n
            App->>App: x[i] += vx[i] * dt
        end
        App->>Arena: arena.despawn(deadEntity)
        Note over Comp: O(1) swap-and-pop in<br/>every registered component
    end
```

### Why hoist `comp.data.x` to a local?

Same reason you'd hoist any `this.field` in a hot loop — the JIT optimises typed-array indexed access far better than property chains. The figures in this table are illustrative (NOMINAL) estimates, not a reported or gated measurement:

| Pattern | 10k entities × 200 frames | Notes |
|---|---|---|
| `Position.data.x[i]` in body | ~12 ms | one-property chain per access; usually fine |
| `const x = Position.data.x` hoisted | ~8 ms | **recommended for inner loops** |

They are illustrative and were not measured across engines. Hoist whenever the loop is the bottleneck.

---

## Case study: a 50,000-particle simulation

We rendered a 50,000-particle gravity-well simulation three ways, identical math, identical canvas output. The chart and table below are illustrative (NOMINAL) figures, not a gated or re-measured result:

```mermaid
%%{init: {"theme":"dark"}}%%
xychart-beta
    title "ms/frame at 50k particles, identical sim (illustrative) — lower is better"
    x-axis ["lite-arena", "Manual SoA", "Map<id,Obj>", "Array<Object>"]
    y-axis "ms" 0 --> 50
    bar [2.1, 2.3, 9.8, 7.1]
```

The same illustrative (NOMINAL) figures as a table:

| Strategy | ms/frame | Heap delta / 60 frames | Comment |
|---|---:|---:|---|
| **lite-arena** | **2.1 ms** | **~0** | iterate `data.x[0..count)` directly |
| Manual SoA (no ECS) | 2.3 ms | ~0 | tied for fastest, but no multi-component composition |
| `Map<id, Particle>` | 9.8 ms | hundreds of KB | hash lookup + polymorphic property reads |
| `Array<Particle>` + splice | 7.1 ms | tens of MB | splice O(n), GC stutter |

A 60 fps frame is **16.67 ms** (arithmetic: 1000 / 60). lite-arena uses ~13 %; the array-of-objects approach burns ~42 % *before* any game logic runs (arithmetic on the illustrative figures above: 2.1 / 16.67 and 7.1 / 16.67).

*Illustrative (NOMINAL) figures from a laptop-class run of the bundled 50k-particle demo (a full canvas simulation, not `npm run bench`); the reproducible micro-benchmarks in [Benchmarks](#benchmarks) below are stamped with their machine and version.*

### When it matters

All figures in this table are NOMINAL, illustrative estimates, not measurements.

| Scenario | Entities | Without lite-arena | With lite-arena |
|---|---:|---|---|
| Menu UI | ~50 | irrelevant | irrelevant |
| Platformer | ~500 | fine | fine |
| **Twitch overlay particles** | **~5,000** | **GC stutter every few seconds** | **~0.5 ms/frame, no GC (torture-gated)** |
| Bullet hell | ~20,000 | drops to 30 fps | ~1 ms/frame |
| Boid flock / cellular automaton | ~100,000 | off the budget | ~5 ms/frame |

Rule of thumb (an illustrative heuristic, not a measurement): once your per-frame entity count passes ~2,000 with multiple components per entity, the allocation profile of your bookkeeping matters more than the math.

---

## API reference

### `new Arena(maxEntities, options?)`

| Arg | Type | Description |
|---|---|---|
| `maxEntities` | `number` | Integer in `[1, 1_048_575]`. Hard cap on living entities; sizes all backing TypedArrays. |
| `options` | `{ checked?: boolean }` | Optional. `checked: true` enables development-mode assertions — see [Checked mode](#checked-mode-development-only). **Off** by default and byte-for-byte zero-cost on the production hot paths. |

Throws (DETERMINISTIC, gated by `test/ctor-options.test.js`):
- `maxEntities` out of range or non-integer (checked first; this error wins over an options error);
- an own key other than `checked` (Symbol / non-enumerable too; a typo such as `checkd`, or `onRetire`): `lite-arena: Arena options accept only "checked"; got <key>`; a non-object other than `undefined` / `null`, an array or a function (e.g. `false` from `DEV && {...}`): the same message with `got <type>` (a function reports its name); an object whose prototype is neither `Object.prototype` nor `null` (keys are checked first): `lite-arena: Arena options must be a plain object ...`;
- an own `checked` that is not exactly `true` or `false` (own `undefined` = unchecked; an inherited one is ignored): `lite-arena: Arena options.checked must be true or false, got <type>`.
- the bag is validated before anything is allocated, and an own `checked` is read exactly once, an absent one never (A4b / A4c / A5b of `test/ctor-options.test.js`).

### `Arena` instance members

| Member | Type | Description |
|---|---|---|
| `capacity` | `number` | As passed. |
| `activeCount` | `number` | Current number of living entities. Read-only. |
| `retiredCount` | `number` | Slots retired by generation exhaustion until `clear()` revives them (fail-closed rollover). A budget, not a rarity: `capacity x 4095` despawns at the default split, first retirement at about `4095 x entity lifetime`; see [Generational rollover](#edge-cases--guarantees). Read-only. |
| `flags` | `Int32Array \| null` | Per-slot flag words (length = capacity), `null` until `registerFlags()`. `reserve()` replaces it: re-read after growing. See [Entity flags](#entity-flags). Read-only. |
| `flagsHi` | `Int32Array \| null` | The second flag word (bits 32..63, M-26): per-slot, `null` until `registerFlagsHi()`. `reserve()` replaces it: re-read after growing. Read-only. |
| `indexMask` | `number` | Mask from a handle to its slot index (0xFFFFF today). Hoist it; do not hard-code 0xFFFFF. Read-only. |

### `Arena` methods

| Method | Returns | Description |
|---|---|---|
| `spawn()` | `Entity` | O(1) allocation. Throws when no slot is free; the message names the cause — full vs. retirement-exhausted — and reports `capacity` / `activeCount` / `retiredCount` inline. |
| `isAlive(e)` | `boolean` | O(1). Production: safe on any number and never throws on one (a Symbol / BigInt is the engine's `TypeError`). [Checked mode](#checked-mode-development-only) throws unless `e` is an int32 (a `>>> 0` / Uint32Array copy is rejected, M-57). |
| `despawn(e)` | `boolean` | O(registered components). Removes from every component; returns false if already dead or if `e` names a free slot (nothing changes). Production canonicalizes a live handle (`e \| 0`, after the alive check), so a `>>> 0` / Uint32Array copy of a generation >= 2048 handle is still removed from every component; checked mode throws on that copy (M-57 / M-68). On an arena with [indexed flags](#indexed-flags-1120) it also drops the entity from the indexed columns (an own method there, M-42: a subclass `despawn` override is not called). |
| `remainingCapacity()` | `number` | O(1). Slots still spawnable right now: `capacity - activeCount - retiredCount`. Equals the free-list length, so `activeCount + retiredCount + remainingCapacity() === capacity` always holds. Falls below `capacity - activeCount` once slots retire. |
| `registerComponent(schema, options?)` | `SparseSet` | Mounts a new SoA component. Schema: `{ key: TypedArrayConstructor }`. `options` is optional: `undefined`, `null`, `{}` and `{ buffers: undefined }` own-allocate; anything else given must be a plain object whose only own key is `buffers` (`5`, `'x'`, `true`, `[]` and other keys throw, M-56). **Validated at registration** (a cold path): every field type must be one of the nine numeric TypedArray constructors, or it throws a library error naming the offending key (see [Schema validation](#schema-validation)). |
| `registerTag()` | `SparseSet` | Zero-size tag component (membership only). `registerComponent({})` with intent. `data` is an empty null-prototype object. |
| `join(a, b)` | `{ driver, other, count }` | Cold-path join planner. Returns a **reused** scratch with the smaller-count set as `driver`; allocates nothing. Not an iterator — you write the loop. In [checked mode](#checked-mode-development-only) it returns a plan that throws if read after the next `join()`. |
| `joinN(required, excluded?, reqMask?, excMask?, reqMaskHi?, excMaskHi?)` | `{ driver, count, driverFlag, driverFlagCount, others, othersCount, excl, exclCount, reqMask, excMask, flags, reqMaskHi, excMaskHi, flagsHi }` | Cold-path **k-way + exclusion** planner: "in every `required` set AND in none of `excluded`". The k-input sibling of `join` (which is untouched). Picks the rarest `required` set as `driver` (ties favour the first); `others`/`excl` are **grow-once reused** scratch arrays -- loop to `othersCount`/`exclCount`, never `.length`. Zero-alloc steady-state. Fail-closed: empty/null `required` throws; a set in both lists is empty (throws in checked mode). Optional **flag masks** (1.10.0): `reqMask` bits must all be set and `excMask` bits all clear in the entity's flag word; the plan carries both (normalised `\| 0`) plus `flags` (`arena.flags`, `null` without `registerFlags()`; `reserve()` refreshes the production plan's `flags`, a hoisted row keeps the old one). Optional **Hi masks** (1.11.0, args 5-6): the same test against the second word `arena.flagsHi`; the plan also carries `reqMaskHi` / `excMaskHi` / `flagsHi`. The extra cost is O(1) per call (not zero); with both Hi masks 0 the loop reads no Hi row. **Driver hint (1.12.0):** on an arena with an indexed word-0 flag the plan also carries `driverFlag` (the mask of the rarest indexed required flag that is rarer than the driver set, else `0`) and `driverFlagCount` (that flag's `flagCount`, else `-1`); a non-indexed arena keeps `0` / `-1`. See [Indexed flags](#indexed-flags-1120) and [Entity flags](#entity-flags). |
| `registerFlags(names?, options?)` | frozen `{ name: bit }` | Cold, once: allocates `arena.flags` and returns name i -> `1 << i`. `options` accepts one key, `indexed` (1.12.0): an array of flag names to [index](#indexed-flags-1120). Throws on a second call, > 32 names (per word), a duplicate / empty / non-string name, a bad `indexed` array, or any other options key. See [Entity flags](#entity-flags). |
| `setFlags(e, mask)` / `clearFlags(e, mask)` | `boolean` | O(1). Set / clear bits in the entity's flag word; `false` (nothing written) if `e` is dead. |
| `hasFlags(e, required, excluded?)` | `boolean` | O(1). Alive, every `required` bit set, no `excluded` bit set. `excluded` omitted = 0; checked mode throws on a SUPPLIED `undefined` (M-60). |
| `registerFlagsHi(names?, options?)` | frozen `{ name: bit }` | Cold, once (1.11.0, M-26): allocates `arena.flagsHi`, the second 32-name word (64 flags total). Needs `registerFlags()` first (`registerFlags([])` for a Hi-only arena). Same validation and the same `{ indexed: [...] }` option as `registerFlags` (1.12.0); a name may appear in both maps. |
| `setFlagsHi(e, mask)` / `clearFlagsHi(e, mask)` | `boolean` | O(1). Set / clear bits in the entity's Hi flag word; `false` (nothing written) if `e` is dead. |
| `hasFlagsHi(e, required, excluded?)` | `boolean` | O(1). Alive, every `required` Hi bit set, no `excluded` Hi bit set. `excluded` omitted = 0; checked mode throws on a SUPPLIED `undefined` (M-60). |
| `flagCount(flag)` / `flagCountHi(flag)` | `number` | (1.12.0) O(1). Live entities carrying the INDEXED flag. Throws unless `flag` is exactly one indexed bit of that word. See [Indexed flags](#indexed-flags-1120). |
| `firstFlagged(flag)` / `firstFlaggedHi(flag)` | `Entity` | (1.12.0) The handle of the lowest-slot live entity carrying the indexed flag, or `-1`. Same `flag` validation as `flagCount`. |
| `nextFlagged(flag, prev)` / `nextFlaggedHi(flag, prev)` | `Entity` | (1.12.0) The next flagged handle above `prev`'s slot, or `-1`. Hot: production trusts `flag` and `prev` (pass only a handle `firstFlagged` / `nextFlagged` returned). Checked mode validates both. |
| `clearFlagAll(flag)` / `clearFlagAllHi(flag)` | `void` | (1.12.0) O(flagged). Clears the indexed flag on every entity carrying it; `flagCount(flag)` is `0` afterwards. Same `flag` validation as `flagCount`. |
| `reserve(newCap)` | `boolean` | **Explicit, between-frames capacity growth** -- the only way the arena grows. Reallocates every backing buffer (all handles/data preserved); `false` no-op if `newCap <= capacity` (on EVERY arena, caller-backed, rebound and detached included, M-59; only a real growth request reaches those refusals). Invalidates hoisted refs -- re-read `data.x`, `arena.flags` and `arena.flagsHi` after. Indexed columns are grown and their counts kept. |
| `clear()` | `void` | Resets the arena to empty **without reallocating** -- rebuilds the free list, bumps every generation, revives every retired slot, zeroes each component's `count` (and every indexed column and `flagCount`). O(capacity), allocates nothing. **Retain no handle minted before `clear()`** (nor one persisted from another run, into a fresh arena): `isAlive()` rejects each slot's most recent pre-clear handle, but `clear()` re-issues generations (a retired slot -> 2, 4095 -> 1, every other `g` -> `g + 1`), so an older handle can be live again after its slot's next spawn (ADR 0004 section 3). |

### `SparseSet<T>` instance members

A set built directly with `new SparseSet(cap, schema, arena)` registers itself with the arena (M-62) like `registerComponent`: it is reserved, despawned and cleared with the rest. The arena keeps every direct set for its lifetime (there is no unregister), and each one adds a pass to `despawn`'s component loop.

| Member | Type | Description |
|---|---|---|
| `count` | `number` | Number of entities possessing this component. Read-only. |
| `dense` | `Int32Array` | Packed live handles in `[0, count)`. **Signed** (`Int32Array`, not `Uint32Array`): a handle goes negative once its slot reaches generation 2048, and `dense` stores whole handles, so the container must share that signedness. Read a handle out of `dense[i]` and pass it straight back to the API. Production `add` / `has` / `remove` TRUST the handle: a `>>> 0` copy of a generation >= 2048 handle reads `has` false and `add` appends a duplicate (so `count` can pass capacity); store handles in an `Int32Array` or canonicalize with `h \| 0`. Only `despawn` canonicalizes; checked mode throws (M-57). |
| `data` | `{ [K]: TypedArray }` | Parallel SoA payload arrays. A null-prototype bag (`Object.create(null)`), so `toString` / `constructor` are usable field names. |

### `SparseSet<T>` methods

| Method | Returns | Description |
|---|---|---|
| `has(e)` | `boolean` | O(1). True iff alive AND attached. |
| `add(e)` | `number` | Returns the dense index, or `-1` if dead. Idempotent on re-add. |
| `remove(e)` | `boolean` | O(1) swap-and-pop. Allocates nothing while the whole app's components use <= 4 distinct TypedArray kinds (V8 polymorphic limit at the shared swap site); above that each Float32/Float64 column boxes 16 B per swapping remove. |
| `idx(e)` | `number` | **Unsafe fast-path.** Returns the dense index without checks. Use only when you know `has(e) === true`. |

### Entity flags

A per-slot bit row for cheap boolean state ("hot", "dirty", "frozen") without one `SparseSet` per flag. Opt in once; each entity gets one Int32 word, up to 32 named bits. A second word (`registerFlagsHi`, 1.11.0) extends that to 64 flags in two independent 32-name maps; an arena that never registers it allocates no Hi row (0 B per slot; despawn() adds one nested null check).

```js
const arena = new Arena(10_000);
const F = arena.registerFlags(['hot', 'dirty', 'frozen']);   // frozen { hot: 1, dirty: 2, frozen: 4 }

const e = arena.spawn();
arena.setFlags(e, F.hot | F.dirty);        // true (false if e is dead)
arena.clearFlags(e, F.dirty);              // true
arena.hasFlags(e, F.hot);                  // true
arena.hasFlags(e, F.hot, F.frozen);        // true: hot set, frozen not set

// Hot loop: hoist the row and the mask, read row[e & m]. Do not hard-code 0xFFFFF.
const row = arena.flags, m = arena.indexMask;   // reserve() replaces the row: re-read it after growing
const dense = Pos.dense;
for (let i = 0, n = Pos.count; i < n; i++) {
    const h = dense[i];
    if ((row[h & m] & F.hot) !== 0) { /* ... */ }
}
```

- `registerFlags(names?)` is called once. Name `i` maps to `1 << i`; the 32nd name is `-2147483648` (the Int32 sign bit). `registerFlags()` and `registerFlags([])` allocate the row and return a frozen `{}`. It throws on a second call, more than 32 names, a duplicate, empty or non-string name, a non-plain options object, or an options key other than `indexed`. `'__proto__'` is allowed as a name. `{ indexed: [...] }` (1.12.0) is covered in [Indexed flags](#indexed-flags-1120).
- Masks are normalised with `| 0`, so `0x80000000` works. `hasFlags(e, 0)` on a live entity is `true`; `setFlags(e, 0)` is a no-op returning `true`.
- The mask is converted (`mask | 0`; `hasFlags`: required and excluded, each once) BEFORE the alive check. A mask whose `valueOf()` despawns the entity can no longer write a freed slot, and `hasFlags` cannot return `true` for an entity its own mask despawned. A dead handle: `setFlags` / `clearFlags` return `false` and write nothing; `hasFlags` returns `false` (a number, `undefined` or plain-object mask; the object's `valueOf` runs once). A BigInt or Symbol mask throws a `TypeError`, live or dead (a dead handle used to return `false`). Checked mode is unchanged (it rejects non-number masks first). The same holds for the `Hi` twins.
- `registerFlags()` / `registerFlagsHi()` re-check "already called" after reading `names` / `options`: a `names` getter or an options Proxy trap that re-enters the method makes the OUTER call throw the "already called" error (the inner call's map and row stand).
- `despawn()` zeroes the slot's word and `clear()` zeroes every word, so a respawned slot starts with no flags.
- Calling the flag methods before `registerFlags()` on a live handle throws a native `TypeError` (the row is `null`): a documented precondition. An object mask's `valueOf` runs once, then the `TypeError`.
- **Production fails open on a typo.** `F.tpyo` is `undefined`, `undefined | 0` is `0`, so `setFlags(e, F.tpyo)` is a silent no-op that returns `true` and `hasFlags(e, F.tpyo)` is `true`. Use [checked mode](#checked-mode-development-only) in development: it throws on a mask that is not a 32-bit integer (it does not reject unregistered bits). The same holds for the optional `joinN` masks, with one difference: a `joinN` mask may be OMITTED (= 0), but a supplied `undefined` (a misspelled `F.tpyo`) throws in checked mode, exactly like `setFlags`; the same holds for a supplied `undefined` `excluded` of `hasFlags` / `hasFlagsHi` (omitted is fine, M-60); in production a misspelled `joinN` mask is a plain `| 0`, reads 0 and fails open (it matches as if no mask were given) (M-20 / M-25).
- Bits 30 and 31 are outside the 31-bit Smi range on pointer-compressed engines (e.g. Chrome), so such a value held in a JS variable may be a heap number; inside the Int32Array it is a plain int32. Nominal: Node cannot observe it. The same NOMINAL note applies to Hi bits 30-31.
- **Second word (1.11.0, M-26 / M-27).** `registerFlagsHi(names?)` allocates `arena.flagsHi` (bits 32..63; Hi name `i` maps to `1 << i`, the 32nd is `-2147483648`) and returns its own frozen map. It needs `registerFlags()` first (it throws otherwise; `registerFlags([])` gives a Hi-only arena) and has the same validation, 32-name cap and once-only rule, per word. The two maps are independent: a name may appear in both. `setFlagsHi` / `clearFlagsHi` / `hasFlagsHi` mirror the word-0 methods; `despawn()` and `clear()` zero the Hi word too. Before `registerFlagsHi()` a live-handle Hi call throws a native `TypeError` (null row), as for word 0.

```js
// registerFlags([...]) above comes first (registerFlags([]) for a Hi-only arena)
const H = arena.registerFlagsHi(['boss', 'elite']);          // bits 32..63: { boss: 1, elite: 2 }
arena.setFlagsHi(e, H.boss);
arena.hasFlagsHi(e, H.boss, H.elite);                        // true
```

`joinN` takes flag masks since 1.10.0 (masked-loop example in the `joinN` section below). Rationale and alternatives: [decisions/0010-flags.md](decisions/0010-flags.md); indexed flags: [decisions/0011-indexed-flags.md](decisions/0011-indexed-flags.md).

### Indexed flags (1.12.0)

Scanning `arena.flags` for a RARE flag costs O(capacity) per pass. Name the flag at registration and the arena keeps a per-flag bit column plus two summary levels and a live count, in step with every write, so you can count it in O(1) and walk only the flagged entities. Opt in per flag, once, in `registerFlags` / `registerFlagsHi`:

```js
const arena = new Arena(100_000);
const F = arena.registerFlags(['hot', 'dirty', 'boss'], { indexed: ['boss'] });   // only 'boss' is indexed

const a = arena.spawn(), b = arena.spawn();
arena.setFlags(a, F.boss | F.hot);
arena.setFlags(b, F.hot);

arena.flagCount(F.boss);                    // 1: O(1)
// The walk: start with firstFlagged, then pass only a handle firstFlagged / nextFlagged returned.
for (let e = arena.firstFlagged(F.boss); e !== -1; e = arena.nextFlagged(F.boss, e)) {
    // e is a live handle with the boss flag; despawning or un-flagging e here is fine
}
arena.clearFlagAll(F.boss);                 // O(flagged); flagCount(F.boss) is 0 afterwards
```

- **Surface.** `flagCount(flag)`, `firstFlagged(flag)`, `nextFlagged(flag, prev)`, `clearFlagAll(flag)` and the `Hi` twins (`registerFlagsHi(names, { indexed })` indexes second-word flags the same way). Iteration yields entity handles; `-1` ends the walk.
- **Registration.** `indexed` is the only options key. Unindexed flags cost nothing: an arena with no `indexed` option installs nothing and keeps the prototype methods. Errors are thrown before anything is allocated, with these texts:
  - an unknown options key: `options accept only "indexed"`
  - `indexed` not an array: `options.indexed must be an array of flag names`
  - an entry that is not one of the names, or a repeat: `is not one of the names, or a duplicate`
- **Bad `flag` argument.** `flagCount`, `firstFlagged` and `clearFlagAll` throw, in production too, unless `flag` is exactly one indexed bit of that word: `needs registerFlags() with { indexed: [...] } first` when the word has no indexed flag at all (`registerFlagsHi()` for the `Hi` twins), else `needs exactly one indexed flag bit`. `nextFlagged` is the hot call and trusts its `flag` in production; checked mode validates it (and `prev`) before running.
- **The walk contract (M-39 / M-52).** `nextFlagged` continues from `prev`'s SLOT and ignores its generation, so despawning or un-flagging `prev` inside the loop is supported. A flag set mid-loop on a higher slot is visited; on a lower slot it is not. Always start with `firstFlagged(F)` and pass only a handle `firstFlagged` / `nextFlagged` returned. A non-integer `prev` (`undefined`, `NaN`, `null`) is UNSUPPORTED in production: it resumes after slot 0 and silently skips a flagged slot 0. Checked mode throws instead (the M-18 non-32-bit-integer error).
- **Direct writes are unsupported (M-39).** Write an indexed bit only through `setFlags` / `clearFlags` / `despawn` / `clearFlagAll` (and the `Hi` twins). `arena.flags[s] |= F.boss` or `arena.flagsHi[s] |= ...` on an indexed bit changes the row but not the column, so `flagCount` and the walk disagree with the row; checked mode does not detect it. Unindexed bits in the same word may still be written directly.
- **Re-entrant indexed registration is unsupported (M-63).** A mask whose `valueOf()` calls `registerFlags` / `registerFlagsHi` with `{ indexed }` while the prototype `setFlags` / `setFlagsHi` is converting it desyncs the column: the in-flight call writes the row bit, not the column, exactly like a direct row write. `flagCount` then reads 0 for a flagged entity, and a later `clearFlags` or `despawn` drives it to -1; checked mode is immune (it rejects object masks). Register every flag before setting any. (Distinct from M-33's re-entrant `registerFlags` / `registerFlagsHi` call from a names getter or options Proxy trap: the inner call wins and the outer throws, `test/flags-m33.test.js`.)
- **Subclass overrides are shadowed (M-42).** On an indexed arena `setFlags`, `clearFlags`, `despawn` (and the `Hi` twins) are own-property installs, so a subclass override of them is NOT called. On a plain arena it is. If you must hook those calls, do not index the arena's flags.
- **Memory.** One indexed flag allocates 4 x (W + S1 + S2) bytes: the bit column W, and two summary levels S1 and S2. At capacity 1,048,575 that is 135,296 B per indexed flag (W 32,768 + S1 1,024 + S2 32 Int32 words = 131,072 + 4,096 + 128 B). Each word with an indexed bit also holds a 128 B count table; it is absent when no bit is indexed. Unindexed flags: 0 B. `reserve()` grows the columns and keeps the counts; `clear()` zeroes them.
- **Complexity** (derived from the code, not timed). A walk over a flag with `m` matches reads about `m` + capacity / 1024 summary words, against an O(capacity) row scan, so it pays when the flag is rare; a flag set on most entities is cheaper to test in the row loop above. `flagCount` is a single read; `clearFlagAll` is O(flagged).
- **Write cost** is bytecode bytes in the function bodies on node v26.8.2 (pins in `test/bytecode-budget.test.js`; write timings are in the Measured table below). The indexed bodies are own methods of an indexed arena only: `setFlags` 48 -> 178, `clearFlags` 50 -> 178, `despawn` 222 -> 319 (the `Hi` twins match). A plain arena keeps the byte-identical prototype bodies. For the query side: `nextFlagged` 209 B, `firstFlagged` 215 B, `flagCount` 90 B.
- **`joinN` driver hint.** On an arena with an indexed word-0 flag, `joinN` writes `plan.driverFlag` / `plan.driverFlagCount` (see the method table): when a required flag is rarer than the driver set, walk that flag instead of `driver.dense`. See the [FAQ](#faq) loop. The plan helper is a cold call under `if (this._ixMask)`; `joinN` is 435 B against the 460 B ceiling. In [checked mode](#checked-mode-development-only) the plan exposes both fields as getters that throw when read after the next `joinN()`.

**Structural comparison** (counts derived from the code, not timed; the measured timings are in the next table):

| | Flags row | One `SparseSet` tag per flag | Indexed flag (1.12.0) |
|---|---|---|---|
| Bytes per slot | 4 B per Int32 word: 4 B for 32 flags, 8 B for all 64 (two words; the Hi row exists only if registered) | 8 B per tag (`sparse` Uint32Array + `dense` Int32Array, each `capacity` long) | 0 B unindexed; 135,296 B per indexed flag at capacity 1,048,575 (column + summaries), on top of the row |
| Membership test | `isAlive` + one row read (`hasFlags`), or one read in a hoisted loop | `has(e)` | `flagCount` is O(1); the row test above stays the per-entity check |
| Iterate the flagged entities | scan `arena.flags`, O(capacity) | dense list, O(count) | `firstFlagged` / `nextFlagged` walk: about matches + capacity / 1024 summary words (derived, not timed) |
| `joinN` participation | yes (1.10.0: `reqMask` / `excMask`; 1.11.0: `reqMaskHi` / `excMaskHi`) | yes | yes (same row masks, plus the `driverFlag` hint) |
| Cleared on despawn | yes (word zeroed) | yes (cascade remove) | yes (`despawn` drops the column bit) |
| Use when | many boolean states, mostly tested not iterated | the set is small and iterated or joined | one flag is rare and you iterate or count it |

**Measured (one run per lane; [REPORTED, 1 run, 2026-11-06, Node 26.8.2, darwin arm64 12 cores, QUIET host load1 ~2.9, K = 11 interleaved, median of per-round ratios]).**

| What | Plain way | Indexed way | Ratio |
|---|---|---|---|
| `setFlags` + `clearFlags` pair, 1 indexed bit (Arena(65,536)) | 1.64 ns/op | 12.57 ns/op | 7.6x (COST) |
| `setFlags` (4 bits) + `despawn` + `spawn` | 4.57 ns/op | 40.49 ns/op | 9.2x (COST) |
| count one flag, 1,048,575 live slots, 0.01%-10% | row count 328-774 us | `flagCount` ~0.9 ns | ~1e-6x-3e-6x |
| clear one flag on all, 0.01% / 0.1% / 1% / 10% | row loop 299 / 303 / 308 / 298 us | `clearFlagAll` 1.09 / 6.66 / 48.1 / 292 us | 0.0035x / 0.022x / 0.15x / 0.98x |

Walk timings are not reported yet (the walk lane's own control failed); the walk cost above is derived from the code.

A call site shared between arena kinds costs the PLAIN arena (Arena(4096), children per config): with one plain and one indexed arena through the same site, `setFlags` + `clearFlags` 4.89x, `setFlags` + `despawn` + `spawn` 1.92x, `joinN` 1.77x; with 6 arena shapes (plain, indexed word 0, Hi-only, both words, checked, checked + indexed) 7.63x / 7.98x / 6.53x. Keep plain and indexed arenas on separate call sites in hot code. A plain arena on 1.12.0 vs 1.11.0 (fe8d7d5): pair 0.999x, churn 1.003x (both within +-5%); `joinN` 1.069x, INCONCLUSIVE (8/11 rounds slower; `joinN` bytecode 420 -> 435 B) [REPORTED, 1 run, 2026-11-06, Node 26.8.2, darwin arm64 12 cores, QUIET host load1 ~2.9, K = 11 interleaved, median].

Inlining A/B (`bench/inline/run.sh`, `bench/f2/inline-indexed/run.sh`, `--runs 3`, TurboFan + Maglev): 1.11.0 vs 1.12.0 plain workload SAME on both tiers (`joinN` still inlines into its caller, 435 B <= 460 B); the 16 indexed bodies A/A SAME; both padded must-fail controls read DIFF [REPORTED, 2026-11-06, Node 26.8.2, darwin arm64 12 cores, QUIET host load1 2.26-3.20].

### Entity handle layout

An int32; a Smi on 64-bit Node, but it may be a heap number on 31-bit-Smi platforms (pointer compression, e.g. Chrome) for generations 1024..3071 (nominal; Node cannot measure it). Opaque. Never decompose it by hand — the layout is an implementation detail. High-generation handles may print as negative numbers; that's the intended bit pattern.

### Schema validation

`registerComponent(schema)` checks every field type at registration — a cold path that runs once per component. Each value must be one of the **nine numeric TypedArray constructors**: `Int8Array`, `Uint8Array`, `Uint8ClampedArray`, `Int16Array`, `Uint16Array`, `Int32Array`, `Uint32Array`, `Float32Array`, `Float64Array`. Anything else throws a library error naming the offending key:

```js
arena.registerComponent({ x: Float32Array });   // ok
arena.registerComponent({ x: Array });          // throws: field "x" must be one of the 9 ...
arena.registerComponent({ x: BigInt64Array });  // throws: numeric SoA is stored as Number
arena.registerComponent({ __proto__: Int8Array }); // throws: a `__proto__` key sets the prototype
```

A lying schema used to silently produce a polymorphic `Array` or a boxed `Number` that quietly voided the zero-GC guarantee; now it fails closed at startup. Component `data` is an `Object.create(null)` bag, so `toString` / `constructor` are usable field names. (See [decisions/0003](decisions/0003-schema-validation.md).)

### Checked mode (development only)

`new Arena(n, { checked: true })` turns on assertions that catch silent API misuse: a stale `join()` plan, a misused `idx()`, a flag mask (or `joinN` mask) that is not a 32-bit integer (a supplied-but-`undefined` `joinN` mask or `hasFlags` / `hasFlagsHi` `excluded` mask included), an entity handle that is not an int32 (a `>>> 0` / Uint32Array copy: `isAlive` / `despawn` / `add` / `has` / `remove` throw, M-57), and a bad `flag` / `prev` passed to `nextFlagged` / the other indexed-flag methods. All are **off by default and byte-for-byte zero-cost in production** -- the production `join()` scratch, the prototype `idx()` and the prototype flag methods are unaffected by the flag (the checked versions are own properties that shadow them; on an indexed arena they delegate to the installed indexed bodies). Turn it on in tests, off in shipping builds. A misspelled key or a non-boolean `checked` throws at construction, so a typo can no longer run silently unchecked; pass `DEV ? { checked: true } : undefined`, because `DEV && { checked: true }` with `DEV` false is `false` and now throws.

Scope note (M-67): checked `join(a, b)` validates plan staleness only. It has no foreign-set or same-set guard; those belong to `joinN`'s checked M-13 / M-22 checks (AR-09, ADR 0004 section 5).

```js
const arena = new Arena(1000, { checked: true });

// 1. A join() plan is a single-use scratch. Reading it after the next join() throws
//    instead of silently returning the newer plan's driver/other/count.
const p = arena.join(A, B);
arena.join(C, D);          // supersedes p
p.count;                   // throws: stale join() plan read

// 2. idx() is an unchecked fast path. In checked mode it throws on an entity that
//    is dead or does not hold the component (instead of returning garbage).
comp.idx(deadOrUnattached); // throws: idx() ... dead or does not hold this component

// 3. Flag masks must be 32-bit integers (a misspelled flag reads undefined).
//    NaN, fractions, +-Infinity, non-numbers and values outside int32/uint32 throw;
//    0x80000000 is accepted. hasFlags may OMIT `excluded`, but a supplied
//    undefined throws (M-60). Entity handles must be int32 (h | 0), not >>> 0 copies (M-57).
arena.setFlags(e, F.tpyo); // throws here; in production a silent no-op returning true

// 4. joinN() masks: a SUPPLIED reqMask / excMask (and reqMaskHi / excMaskHi) must be a 32-bit integer (M-20),
//    and a supplied-but-undefined one (F.tpyo) throws too (M-25); an OMITTED
//    mask is 0. (reqMask & excMask) !== 0 throws (M-13); in production it
//    matches nothing, and a misspelled mask reads 0 (fails open).
const REQ = [Pos, Vel], EXC = [Frozen];
arena.joinN(REQ, EXC, 1.5);           // throws: the required mask must be a 32-bit integer
arena.joinN(REQ, EXC, F.tpyo);        // throws: ... must be a 32-bit integer, got undefined

// 5. A throwing joinN() validates BEFORE any scratch write or epoch bump (M-22), so
//    plans taken earlier stay valid. A foreign set, a set in both lists, shared mask
//    bits (M-13) or a bad mask all throw first; so does a non-SparseSet entry in
//    `required` (the foreign-set error, not a TypeError).
const keep = arena.joinN(REQ, EXC);
try { arena.joinN([foreignSet], EXC); } catch (err) { /* expected */ }
keep.count;                           // still valid

// 6. Indexed flags: nextFlagged validates `flag` (one indexed bit, a 32-bit integer) and `prev`
//    (a 32-bit integer); production trusts both. The joinN driverFlag / driverFlagCount
//    getters throw when read after the next joinN().
//    (F was registered with { indexed: ['boss'] })
arena.nextFlagged(F.boss, undefined);  // throws here; in production it resumes after slot 0 (M-52)
```

In production those same calls take the fast path: `join()` returns the reused scratch, `idx()` returns `sparse[index]` with no checks, and a typo'd flag mask is read as 0. (See [decisions/0004](decisions/0004-retirement-observability-and-clear.md).)

---

## Benchmarks

### Headline result

REPORTED figures, measured on an **Apple M4 Pro (arm64), Node v26.3.1, lite-arena v1.6.1** — median of 7 trials via `npm run bench`. They were **not re-measured for 1.12.x** (the re-stamp waits for the next quiet run). Absolute milliseconds scale with your hardware and JS engine; compare ratios within one run, and re-run `npm run bench` to get your own.

```
Workload 1: Spawn/Despawn churn (10k cycles)
  Manual SoA + free list            0.037 ms     48 B     1.00×   ← the floor: a bare pool, no ECS
  Array<Object>                     0.050 ms     48 B     1.35×
  lite-arena (sparse-set)           0.40 ms      80 B    10.8×    ← cascade-delete + generational safety
  Map<id, object>                   0.58 ms      80 B    15.7×

Workload 2: Sequential iteration (10k entities × 200 frames)  ← the per-frame hot path
  lite-arena (SoA)                  1.70 ms      48 B     1.00×   ← fastest
  Manual SoA (no ECS)               1.91 ms      48 B     1.12×
  Array<Object>                     3.28 ms      16 B     1.93×
  Map<id, object>                   4.55 ms      48 B     2.68×

Workload 3: Random removal (every 3rd), full spawn+despawn lifecycle
  Map<id, object>                   0.36 ms      48 B     1.00×
  lite-arena (swap-and-pop)         0.60 ms      48 B     1.66×
  Array<Object> + splice            0.87 ms      48 B     2.42×

Workload 4: Reset & refill (empty the container, refill to N)
  Array<Object> (length=0)          0.036 ms     48 B     1.00×   ← fast, but allocates N objects/reset
  lite-arena (clear() reuse)        0.075 ms     ~0 B     2.1×     ← in-place, allocation-free
  lite-arena (fresh new Arena)      0.20 ms     ~few KB   5.5×     ← reallocates every buffer
  Map<id, object> (clear)           0.34 ms      80 B     9.4×
```

**Takeaway (in this v1.6.1 run, REPORTED):** on the operation that runs *every frame* — **iteration** — lite-arena was the fastest option: it matched a hand-rolled struct-of-arrays and beat `Array<Object>` ~1.9× and `Map` ~2.7×. Spawn/despawn churn is slower than a feature-less manual pool because lite-arena does more per op (multi-component cascade-delete, generational-handle protection, sparse-set membership) — the price of composition and safety; it still edged `Map`. One-shot removal was close: on this engine `Map`'s native `delete` is very fast, and lite-arena's workload also spawns and despawns all N. `clear()` reset in place, allocation-free, several× faster than rebuilding a fresh arena (Workload 4 above). What this run measured: **iteration won and heap deltas stayed in the tens of bytes.** The no-GC claim is not a bench result: it is gated by `npm run torture` (DETERMINISTIC counts).

### Running the bench

```bash
node --expose-gc bench/bench.js
# or: npm run bench
```

Writes `bench/bench-results.json` for CI consumption. `--expose-gc` is required for trustworthy heap numbers.

---

## Testing (for clients & QA)

Four levels of verification, depending on how deep you want to go.

### 1. Unit tests — "does the library do what it says?"

```bash
npm test
```

Runs **727 test cases** (725 pass, 2 skipped without `--expose-gc`, on node v26.8.2, 2026-12-07; other node versions also skip the 6 version-pinned bytecode rows, node majors other than 24 / 26 / 27 the import-audit live and must-fail rows, and node < 22 every row that spawns a lite-utils script) under `node --test`, covering:

| Group | What's tested |
|---|---|
| Construction & validation | bounds, integer check, NaN/Infinity rejection, type coercion |
| Constructor options door (1.13.0) | unknown / Symbol / non-enumerable keys, plain-object check, `checked` values, validation before allocation, Proxy trap order, inherited `checked` ignored, parity vs 1a5687e (skips without git history), 1024-cycle throw count, instance-shape key lists, plus the own-key lists of the six arena kinds (plain / ix0 / ixHi / ixBoth / checked / checkedIx: exact keys and order, pairwise distinct, and two inserted-field mutants that must move the lists as predicted) (DETERMINISTIC; `test/ctor-options.test.js`, 44 rows) |
| Lifecycle | spawn / despawn / isAlive, free-list exhaustion, slot reuse |
| Generational handles | stale-handle rejection, 4095-cycle slot retirement (fail-closed rollover), sign-bit / negative handles |
| Schema validation | nine accepted TypedArray types, rejected types (`Array`, `BigInt64Array`, …), `__proto__` / symbol keys, null-prototype `data` |
| Component registration | parallel arrays sized to capacity, rogue `SparseSet` owner/capacity guard |
| SparseSet ops | add / has / remove, idempotency, dead-handle rejection |
| Swap-and-pop correctness | middle/last/single-element removal, SoA data integrity |
| Retirement budget | deterministic generation-retirement counts (`test/budget.test.js`): `capacity x 4095`, `clear()` 4094 refill, `reserve()` growth, Arena(1000) workloads |
| Free-slot flag | a free slot's next handle is not alive; census `aliveCount === activeCount`; generation-stream parity (`test/free-slot.test.js`) |
| Retirement observability | `remainingCapacity()` exactness, exhaustion message names full vs. retired, `clear()` resets + revives; the most recent pre-clear handle of each slot is rejected |
| Checked mode | stale `join()` plan throws; `idx()` on dead/non-member throws; non-32-bit-integer flag or `joinN` masks throw (a supplied `undefined` `hasFlags(Hi)` `excluded` too, `test/flags-checked.test.js` 13 tests, `test/flags-hi-checked.test.js` 14 tests); a non-int32 entity handle throws and production `despawn` canonicalizes (`test/handle-canonical.test.js`, 14 tests); `joinN` `(reqMask & excMask) !== 0` throws; a throwing checked `joinN` leaves earlier plans valid; a non-SparseSet `required` entry gets the foreign-set error; prototype `idx()` untouched |
| Cold-path hardening (1.12.1) | registration options / buffers, rebind aliasing (M-61), `reserve()` no-op (`test/cold-paths-1121a.test.js`) |
| Indexed flags (1.12.0) | oracle suites against a harness row scan (`test/flags-indexed.test.js`, `test/flags-indexed-hi.test.js`, `test/flags-indexed-checked.test.js`); the walk, error texts and M-52 `prev` contract; the new-space allocation gate (`test/flags-indexed-alloc.test.js`: scavenge COUNTS at a pinned 1 MiB semi-space, every lane <= noop + 1 Scavenge, a byte-delta lane and a reserve-retention check); the A5 arrayBuffers retention rows run each in a dedicated `node --expose-gc` child (`test/fixtures/a5-retention-child.mjs`), with an exact 0 delta, an exact +65536 retention control and exact sinks (DETERMINISTIC; a RETENTION gate, not an allocation gate); the `joinN` hint (`test/joinN-hint.test.js`); qa boundary matrices (`test/f2-qa-boundary.test.js`, `test/f2-qa-scan-fullcap.test.js`) |
| Entity flags | register / set / clear / has semantics, 32nd-bit mask, dead handles (`test/flags.test.js`); checked-mode mask validation (`test/flags-checked.test.js`); mask converted before the alive check, re-entrant register (`test/flags-m33.test.js`, 17 tests); qa boundary suite (`test/flags-hi-qa.test.js`, 16 tests) |
| `remove()` allocation | scavenge-count gate per 500,000 swapping removes: 1-col, 4-col and tag sets <= noop + 1, must-fail control (`test/remove-alloc.test.js`) |
| `remove()` parity | a seeded 7,000-op trace (reserve, transfer-while-detached, rebind, caller-backed) hashes to the sha256 pinned on e675a64 and matches a plain-JS model (`test/remove-parity.test.js`) |
| `rebind()` atomicity | each supplied buffer is read once, so a getter cannot hand in a bad buffer after validation (`test/rebind-atomic.test.js`); a bad buffer in a multi-field rebind re-points nothing (`test/Arena.test.js:1861`); a buffer already used by another field of the set is rejected (M-61, `test/cold-paths-1121a.test.js`) |
| Iteration patterns | dense scan covers every member exactly once |
| Randomized churn | 1000 random ops vs. Set/Map oracle |
| Tooling gates | the sha256 pins + `--self-test` smoke of the exact-pinned `@zakkster/lite-utils` 1.4.1 scripts (`test/inlining-budget-diff.test.js`, `test/bytecode-budget.test.js`, `test/lite-utils.test.js` (deopt-diff), `test/lite-utils-new-tools.test.js`), the resolver / wrapper fail-closed rows (`test/lite-utils.test.js`), including, for `bench/deopt/run.sh`, `bench/code-size/run.sh` and `bench/shape/run.sh`, the lookup rows (a missing, wrong-name or wrong-version lite-utils or a missing script exits 2 before the BEFORE check) and the rows that refuse the live `Arena.js` as BEFORE (direct or through a symlink: exit 2, nothing written); the `import-audit` gate: `Arena.js` must read CLEAN, the first gate on the `sideEffects: false` claim (within import-audit's G / H / E / L / M / P records, accidental side effects only; not detected: lite-utils llms.txt Known limits #182) (DETERMINISTIC; must-fail controls: a side-effecting fixture and an `Arena.js` copy with an appended global both read DIRTY; node 24 / 26 / 27 only); rows that spawn a lite-utils script skip with a named reason on node < 22 (pin / teeth / resolver / stub rows always run), and the import-audit live and must-fail rows skip on node majors other than 24 / 26 / 27; hot-method bytecode-length pins on node v26.8.2 and the joinN <= 460 B ceiling |
| Zero-allocation guarantee | 100k spawn/despawn → < 1 MB heap (requires `--expose-gc`) |

Two zero-allocation cases require `--expose-gc`; without it they skip (`npm test` (`node --test test/*.test.js`) -> `725 passed, 2 skipped` (node v26.8.2, 2026-12-07), or under `node --expose-gc --test test/*.test.js` the two cases run instead of skipping, expected `727 passed` (not measured this cycle); other node versions also skip the 6 version-pinned bytecode rows, node majors other than 24 / 26 / 27 the import-audit live and must-fail rows, and node < 22 every row that spawns a lite-utils script). Suitable for CI.

### 2. Torture gate — "does zero-GC actually hold under stress?"

```bash
npm run torture          # node --expose-gc test/torture.mjs
```

The unit tests prove behaviour; the torture gate proves the *guarantees*. It prints exactly `ok` on stdout (plus one reported stderr line; exit 0) or fails loudly (non-zero), across fourteen phases: retention (create/dispose 4096 cycles, cross-checked by an external leak tracker), GC budget (`maxMajor: 0` over a 200k-op hot tick), `join` zero-alloc, reserve-then-hot, a handle-space sign-bit sweep, a retirement soak that asserts the conservation law `activeCount + retiredCount + freeListLength === capacity` after every operation (plus a liveness census: `aliveCount === activeCount` at start, after each retirement and after `clear()`), caller-supplied-buffer parity, the transferable detach/rebind round-trip, `joinN` zero-alloc against a brute-force oracle, and lifecycle churn (200,000 spawn/add/despawn on `Arena(4096)`, zero major and zero minor GC; pause reported, not gated), entity flags (528,384 row-read / hasFlags / churn ops at zero GC, counts checked every frame against an independent mirror, retention leg back to 0), masked `joinN` (Phase L: 200,000 `joinN(REQ, EXC, f0|f31, f5)` calls at zero major and zero minor GC, every per-call count equal to a brute-force `hasFlags` oracle; a 4,096-cycle retention leg back to 0, then `reserve(8192)` leaves the old flag row unreachable), and the second flag word (Phase M: 528,384 two-row ops plus 200,000 `joinN(REQ, EXC, f0|f31, f5, h31|h0, h2)` calls at zero major and zero minor GC, counts equal to a mirror oracle; a 4,096-cycle retention leg with the OR of both rows back to 0, then `reserve(8192)` leaves the old Hi row unreachable), and indexed flags (Phase N, 1.12.0: seeded `setFlags` / `clearFlags` / despawn / `Hi` ops, `clearFlagAll`, `firstFlagged` / `nextFlagged` sweeps and the `joinN` driver hint at zero major and zero minor GC (`RULES_N`: `maxMajor: 0`, `maxMinor: 0`), `reserve()`, `clear()` and checked-mode windows, every `flagCount` and walk equal to an independent mirror of the rows; N6 retention: after 4,096 spawn / flag / despawn cycles the leak tracker's `size()` is `0`). Each phase is its own control -- the gate can fail. (`ARENA_TORTURE_LEAK=1 npm run torture` forces the retention phase to leak and exit non-zero; `ARENA_TORTURE_HLEAK=1` and `ARENA_TORTURE_JLEAK=1` do the same for the transfer and `joinN` phases, `ARENA_TORTURE_SLEAK=1` for the churn phase, `ARENA_TORTURE_FLEAK=1` for the flags phase, `ARENA_TORTURE_MLEAK=1` for the masked `joinN` phase, and `ARENA_TORTURE_WLEAK=1` for the two-word phase, and for Phase N `ARENA_TORTURE_NLEAK=1` (a transient allocation per indexed op), `ARENA_TORTURE_NLEAK=hint` (one per `joinN` hint call) and `ARENA_TORTURE_NDESYNC=1` (a direct row write on an indexed bit, which the column oracle must catch) -- proving the gate bites.)

### 3. Benchmark — "does it perform as claimed?"

```bash
npm run bench
```

Re-runs the [headline workloads](#headline-result). The v1.6.1 run (REPORTED, Apple M4 Pro, Node v26.3.1) measured:

- lite-arena **iteration matched or beat a hand-rolled SoA** (within JIT noise)
- lite-arena **iteration ~1.9× faster than `Array<Object>`, ~2.7× faster than `Map<id, Object>`** (REPORTED, v1.6.1 run)
- Heap deltas **< 100 bytes** (REPORTED, same run) across the churn, iteration, and removal workloads (the steady-state hot paths)
- `clear()` reuse **allocation-free and several× faster** than allocating a fresh arena on the reset workload (REPORTED, same run)

### 4. Visual smoke test — "does it actually work?"

```bash
# Just open the file; no build step.
open demo/demo.html
```

A 50,000-particle gravity simulation. Drag to move the gravity well; observe constant-time frame stats in the corner. If you toggle the mode buttons to "Array<Object>" or "Map" the stats graph shows slower frames and GC stutter (illustrative, NOMINAL; the demo is not a gated measurement). The **lite-arena + Worker** backend runs the physics off the main thread via the 1.8.0 transferable round-trip (`detach` -> transfer -> integrate -> transfer back -> `rebind`) — plain `ArrayBuffer` transfers, no cross-origin isolation, the same path that runs inside a Twitch Extension iframe.

### Quick `npm run` reference

| Command | What it does |
|---|---|
| `npm test` | Run the unit suite (727 cases: 725 pass, 2 skipped without `--expose-gc`; `npm test` on node v26.8.2, 2026-12-07) under `node --test` |
| `npm run test:watch` | Re-run on save |
| `npm run torture` | Run the zero-GC torture gate (`node --expose-gc test/torture.mjs`) |
| `npm run bench` | Run the Node benchmark, write `bench/bench-results.json` |
| `npm run inline -- BEFORE.js` | TurboFan + Maglev inlining A/B of a frozen `Arena.js` vs the live one (`--control` = must-fail run); exit 0 SAME / 1 DIFF / 2 NO-VERDICT. A decision diff, not part of `npm test` |
| `npm run deopt -- [--indexed] [--control] BEFORE.js [AFTER.js]` | Deopt-records A/B of the hot methods and their workload callers, a frozen `BEFORE.js` vs the live `Arena.js` (or `AFTER.js`) (`bench/deopt/run.sh`, lite-utils 1.4.1 `deopt-diff.sh` in driver mode). Default lane = `bench/inline/workload.mjs`; `--indexed` = `bench/f2/inline-indexed/workload.mjs`. A deopt is recorded under the outermost optimized function, so each lane lists the workload callers next to the targets. The runner prints fixed `not judged` lines (not detected at run time): `joinN`, `hasFlags`, `clearFlags` and the entry `run` in the default lane (`--indexed` also judges the entry `run`), none in `--indexed`. `--control` = must-fail run on one build (exit 0 CONTROL OK / 2 CONTROL FAILED); otherwise exit 0 SAME / 1 DIFF / 2 NO-VERDICT or a refused input (the live or a git-tracked `Arena.js` as BEFORE, a missing or non-1.4.1 lite-utils, a reused `--out`). Tier REPORTED: evidence on one host and one node, never a gate. Not part of `npm test` |
| `npm run code-size [-- [--indexed] [--control] [BEFORE.js [AFTER.js]]]` | Native code size per V8 tier of the hot methods and their workload callers, printed next to each bytecode length, its exact pin and the 460 B `joinN` ceiling (`bench/code-size/run.sh`, lite-utils 1.4.1 `code-size-diff.sh` + `bytecode-budget.sh`). Default lane = `bench/inline/workload.mjs`; `--indexed` = `bench/f2/inline-indexed/workload.mjs`. No `BEFORE.js` = a report on the live `Arena.js` (exit 0 OK / 2 NO-VERDICT); a frozen `BEFORE.js` = a diff (exit 0 SAME / 1 DIFF / 2 NO-VERDICT); exit 2 also on a refused input (the live or a git-tracked `Arena.js` as BEFORE, a missing or non-1.4.1 lite-utils, a reused `--out`). `--control` (needs a `BEFORE.js`) = must-fail run on a padded `joinN` (exit 0 CONTROL OK / 2 CONTROL FAILED). The runner prints fixed `not judged` rows (not detected at run time): `joinN`, `hasFlags`, `clearFlags` in the default lane, none in `--indexed`. Tier REPORTED: sizes are a measurement of one host and one node, never gated; a DIFF means the machine code changed, cause unverified. Not part of `npm test` |
| `npm run shape -- [--control] [--runs N] [--out DIR] BEFORE.js [AFTER.js]` | Map-event SITE multisets of the `Arena` constructor and of `ixInstall`, a frozen `BEFORE.js` vs the live `Arena.js` (or `AFTER.js`) (`bench/shape/run.sh`, lite-utils 1.4.1 `shape-diff.sh` in driver mode, `--include-transitions` always on). One workload (`bench/shape/workload.mjs`) over the six arena kinds plain / ix0 / ixHi / ixBoth / checked / checkedIx. SAME = the site multisets (one record per site: function, class, key) are identical before vs after; it does not say the kind set, the shape set or the own-key order is unchanged, nor that a call site shared between kinds is cheap. The kind set, the shape set and the own-key order are gated by the own-key rows of `test/ctor-options.test.js` (DETERMINISTIC); the cost of a shared call site stays a REPORTED timing number (`bench/f2/mixed-site.mjs`). DIFF = a new or missing map-event site at one of the two doors; it does not mean slower. `--control` = the AFTER build on both sides with one line inserted in the after-side staged copy (exit 0 CONTROL OK / 2 CONTROL FAILED); otherwise exit 0 SAME / 1 DIFF / 2 NO-VERDICT (nothing known, never re-run for a 0) or a refused input (the live or a git-tracked `Arena.js` as BEFORE, a missing or non-1.4.1 lite-utils, a reused `--out`). Tier REPORTED: evidence on one host and one node, never a gate. Not part of `npm test` |
| `npm run inline-budget-diff` | The V8 inlining-diff tool itself, from the exact-pinned devDependency `@zakkster/lite-utils` 1.4.1 via `test/tools/lite-utils-run.mjs` (`-- --self-test` is gated in `npm test`) |
| `npm run bytecode-budget` | The V8 bytecode-length report / gate tool from `@zakkster/lite-utils` 1.4.1 (exact devDependency, via `test/tools/lite-utils-run.mjs`); `npm test` gates its `--self-test` and pins the hot methods' bytecode lengths on node v26.8.2 (joinN <= 460 B) |
| `npm run deopt-diff` | The lite-utils 1.4.1 deopt-records diff of named functions, before vs after driver (`-- --self-test` is gated in `npm test`; the Arena runner is `npm run deopt`) |
| `npm run shape-diff` | The lite-utils 1.4.1 V8 shape / elements-kind / field-generalization diff, before vs after driver, via `test/tools/lite-utils-run.mjs` (`-- --self-test` is gated in `npm test`; the Arena runner is `npm run shape`) |
| `npm run code-size-diff` | The lite-utils 1.4.1 compiled native code-size diff of named functions per V8 tier, before vs after driver, via `test/tools/lite-utils-run.mjs` (`-- --self-test` is gated in `npm test`; the Arena runner is `npm run code-size`) |
| `npm run import-audit` | The lite-utils 1.4.1 `sideEffects: false` audit of a module on import, via `test/tools/lite-utils-run.mjs`; `npm test` runs it on `Arena.js` and requires CLEAN (within import-audit's G / H / E / L / M / P records, accidental side effects only; not detected: lite-utils llms.txt Known limits #182) (node 24 / 26 / 27 only) |
| `npm run verify` | `npm test && npm run torture && npm run bench` — the full CI-style check |

Tooling observations (REPORTED, not gates; map-event, deopt-record and code-size verdicts, not timings; Darwin 27.2.0 arm64, 12 cores, node v26.8.2, lite-utils 1.4.1, 2026-12-07). `npm run deopt` (`--runs 3`) and `npm run code-size` (runner default, 3 runs per side), one invocation per step, BEFORE 1a5687e (sha256/8 0c9eaea6) vs AFTER 09e4ffed (build 2725134), load1 1.72-2.03 per step (02:19Z-02:21Z; the first batch ended on a PRELIMINARY host reading, load1 2.34): `deopt` plain control CONTROL OK and pair VERDICT SAME; `deopt --indexed` control CONTROL OK and pair VERDICT SAME; `code-size --control` default and `--indexed` CONTROL OK; `code-size` report default and `--indexed` VERDICT OK; `code-size` diff default and `--indexed` VERDICT SAME (these two diff steps were refused as NOISY in the first batch and ran in a second batch, load1 1.79 and 1.90; only the second-batch results are counted). `npm run shape` (runner sha256/8 1db63a65, 16:25Z-16:26Z, `--runs 3` per invocation): A/A of the 2725134 build vs the live `Arena.js`, 3 of 3 exit 0 VERDICT SAME (`Arena` 57 | 57 sites, `ixInstall` 8 | 8; PRELIMINARY host, load1 2.72, 2.58, 2.41); `--control`, 3 of 3 exit 0 CONTROL OK (`ixInstall` from 8 to 9 sites, MAP_TRANSITION `_ixHiSeen`, `Arena` SAME; QUIET host, load1 2.27, 2.15, 2.14); frozen 1a5687e vs the live `Arena.js`, 1 of 1 VERDICT SAME (QUIET host, load1 2.20). These say nothing about other hosts or node versions.

---

## Running the demo

No build step. The three single-thread backends (lite-arena / Array / Map) run
straight from `file://` — a relative ESM import from `../Arena.js`, no server:

```
demo/demo.html
```

The **lite-arena + Worker** backend loads `demo/worker.js` as an ES module
worker, and browsers do not allow module workers over `file://` — so to try that
one, serve the folder over any plain static server (**no** COOP/COEP headers, no
cross-origin isolation — that is the whole point of the transferable path):

```bash
python3 -m http.server 8000    # then open http://localhost:8000/demo/demo.html
```

Controls:

| Input | Action |
|---|---|
| Mouse drag | Move the gravity well |
| Mouse wheel | Adjust gravity strength |
| `+1k` / `+10k` / `clear` | Add particles, or reset the active backend |
| Mode buttons | Switch between lite-arena / lite-arena + Worker / Array / Map backends |

The gold rings mark a live `joinN` query running every frame in the arena-family
backends: **Sparkle AND Position, NOT Faded**. Roughly 3% of particles are tagged
`Sparkle` and gain a ring; once a particle passes its half-life it is tagged
`Faded`, and the exclusion (`NOT Faded`) drops it from the ring for the rest of
its life. The `joinN match` HUD row is that query's live count — the 1.9.0
N-way / exclusion join doing visible work, not a stat you have to trust.

---

## Browser & engine compatibility

The library is plain ESM and uses only `TypedArray` + `ArrayBuffer` — works everywhere ES2015+ works.

| Target | Supported |
|---|---|
| Chrome / Edge 61+ | ✅ |
| Firefox 60+ | ✅ |
| Safari 15+ (iOS 15+) | ✅ |
| Node.js 18+ | ✅ |
| Bun / Deno | ✅ |
| Twitch Extension iframe | ✅ (well under 1MB / 3s budget) |

### SharedArrayBuffer / Workers

Since **1.7.0**, a component's payload can VIEW buffers you own instead of ones the arena allocates. Pass `{ buffers }` to `registerComponent`, one buffer per schema field, each exactly `capacity * BYTES_PER_ELEMENT` bytes:

```js
const cap = arena.capacity;
const sabX = new SharedArrayBuffer(cap * Float32Array.BYTES_PER_ELEMENT);
const Pos = arena.registerComponent({ x: Float32Array }, { buffers: { x: sabX } });
// Pos.data.x now views sabX; hand sabX to a Worker via postMessage.
```

Both `ArrayBuffer` and `SharedArrayBuffer` are accepted (the feature is "you own the memory"; a plain `ArrayBuffer` lets you test the path without a Worker). It is validated fail-closed in both directions: every declared field needs a correctly-typed, correctly-sized buffer, no buffer may target a field the schema doesn't declare, no buffer may back two fields of one component (M-61), the map's own keys are read once (inherited fields count as missing, M-70), and a missing/null buffer for a declared field throws rather than silently own-allocating.

**Offloading to a Worker (1.8.0): the transferable round-trip.** For zero-copy cross-thread work you don't need shared memory at all — you hand a buffer to a Worker with `postMessage(buf, [buf])` (transfer list), let it transform the payload, and re-adopt it on return. This is the path that runs **inside a Twitch extension iframe**, which *cannot* be cross-origin isolated and so has no `SharedArrayBuffer`:

```js
const Vel = arena.registerComponent({ vx: Float32Array });   // own-allocated is fine
// ...spawn, add, fill Vel.data.vx...

// SEND — collect the backing buffer and transfer it (this detaches Vel.data.vx):
const [vxBuf] = Vel.detach(['vx']);
worker.postMessage({ vxBuf, n: Vel.count }, [vxBuf]);

// While it's gone, guard once per frame (a hot loop over a detached field is a bug):
if (Vel.isDetached('vx')) { /* skip systems that read vx until it returns */ }

// RETURN — the Worker transfers the (rewritten) buffer back; re-adopt it:
worker.onmessage = ({ data: vxBuf }) => Vel.rebind({ vx: vxBuf });   // data.vx live again
```

`rebind()` is fail-closed and atomic — an unknown field, wrong type, wrong `byteLength`, or a buffer already used by another field of the set (M-61) throws, and a bad buffer in a multi-field rebind re-points nothing. `isDetached(key)` is truthful (a detached view has `byteLength === 0`), meant as a once-per-frame guard: raw `data.vx[i]` reads can't be policed without taxing the hot path, so a detached read yields `NaN` (visibly wrong), never a plausible `0`. `reserve()` to a LARGER capacity refuses an arena with any detached (or caller-backed) field (a request for `<= capacity` is a `false` no-op everywhere, M-59) — the arena never resizes a buffer it doesn't own. The transfer is the fence: the buffer belongs to exactly one thread at a time, so there are no atomics and no locking. See [decisions/0007-transferable-roundtrip.md](decisions/0007-transferable-roundtrip.md).

**Shared iteration (the SAB path) is deliberately not here.** Letting a Worker *iterate* the set (share `count`/`dense` under a memory-ordering model) needs `SharedArrayBuffer`, which the flagship Twitch target can't use — so it's parked as a possible future item for SAB-capable runtimes (Node `worker_threads`, Electron, cross-origin-isolated same-origin apps), not a committed release. The transferable round-trip above is what ships, and it needs no special headers.

---

## Edge cases & guarantees

- **Stale handles are detected, not just suspected.** A handle stores its slot's generation at the moment it was issued; despawn bumps the generation. `isAlive(staleHandle)` returns false through despawn and slot reuse — even after the slot has been reused by a different entity. The one exception is `clear()` (see below), which re-issues generations.
- **Generational rollover is fail-closed: the slot retires, rollover never aliases.** The 12-bit generation counter issues 4095 live generations per slot. On the despawn that would exhaust them, the slot is **retired** (until `clear()` revives it) — withdrawn from the free list so rollover never recycles it — instead of wrapping and re-issuing an old generation. A stale handle therefore never aliases through rollover; `clear()` is the exception (see below), and a fresh arena issues generation 1 again. The cost is a despawn BUDGET: at the default 20/12 split the arena has `capacity x 4095` despawns from construction (the free list is LIFO, so a hot slot is reused at once). The first retirement lands at about `4095 x entity lifetime`, and `spawn()` fails at or before `capacity x 4095 / despawns-per-second`, sooner when many entities are alive (bound: `(cap - active) x 4095 <= D <= cap x 4095 - active`). For `Arena(1000)`: 1 spawn/frame with a 1-frame life retires its first slot at despawn #4095 and fails at 4,095,000 despawns (100%); 10/frame with a 30-frame life fails at 3,685,310 (90%); 5/frame with a 1..120-frame life fails at 3,115,308 (76.08%). At 60 fps (arithmetic from those counts, not a separate measurement) that is a first retirement after 68.3 s and failure after 18.96 h for the first, 2047.5 s and 1.71 h for the second, 4297.0 s and 2.88 h for the third. `clear()` refills 4094 generations per revived slot; `reserve()` adds `(newCap - cap) x 4095`. The counts are deterministic and gated by `test/budget.test.js`. `arena.retiredCount` reports how many slots have retired: watch it, and `clear()` or `reserve()` before the wall. See [decisions/0001-generational-rollover.md](decisions/0001-generational-rollover.md) for the full tradeoff. (Retirement lives entirely on the `despawn` cold path — `isAlive()` and the hot loop are untouched.)
- **Synthesizing handle `0` is safe.** Generation 0 is never issued (generations start at 1), so the all-zero bit pattern is reliably rejected. A common pattern: store `0` as your "no entity" sentinel in custom data structures; `arena.isAlive(0)` is guaranteed false on a fresh arena.
- **A free slot's next handle is not alive.** Free slots carry a FREE flag in `generations` (spawn strips it, despawn sets it), so `isAlive`, `add` and `despawn` reject a handle for a slot that is not currently spawned, including one persisted from another run or arena (handles are not unique across arenas: a persisted handle can be alive in a fresh arena once its slot is spawned at that generation). See [decisions/0009-free-slot-flag.md](decisions/0009-free-slot-flag.md).
- **Flag typos fail open in production; a dead handle is `false`.** `setFlags(e, F.tpyo)` (undefined mask) is a silent no-op returning `true`, and `hasFlags(e, F.tpyo)` is `true`; checked mode throws. `setFlags` / `clearFlags` / `hasFlags` on a dead handle return `false` and write nothing (a BigInt or Symbol mask throws `TypeError` even then, since the mask is converted first). See [Entity flags](#entity-flags).
- **`despawn()` cascades to every registered component.** You never need to manually `pos.remove(e); vel.remove(e); sprite.remove(e); arena.despawn(e)` — just `arena.despawn(e)`.
- **`remove()` allocates nothing, within a limit.** It walks a per-set cached column array (no `for...in`); measured 0 scavenges per 500,000 swapping removes for 1-col and tag sets, 0-1 for 4-col (7 runs, Node 26.8.2, darwin, 2026-10-27; gated <= noop + 1 in test/remove-alloc.test.js). That holds while the whole app's components use <= 4 distinct TypedArray kinds at the shared swap site (V8 polymorphic limit); above that each Float32/Float64 column boxes 16 B per swapping remove (6 kinds: 16 scavenges per 500,000 in all 7 runs, REPORTED). 16 B is Node's HeapNumber (12 B pointer-compressed, NOMINAL); a Uint32 value >= 2^31 boxes too once past 4 kinds (0 vs 7-8 scavenges per 500,000 swapping removes (REPORTED, 2026-10-27, darwin 12 cores, Node 26.8.2, 6 kinds warmed, 1 MiB semi-space; 11 runs: 7 in 9 runs at load1 4.5-6.8, 8 in 2 runs at load1 1.56; scavenge counts, not timings), below 2^31 vs at >= 2^31); `despawn()` inherits the limit through `remove()`; "allocates nothing" means after warm-up. Replace a column only via `rebind()`; assigning `comp.data[key] = ...` directly is unsupported and `remove()` will not honour it.
- **`remove()` does not zero the SoA tail.** After swap-and-pop, indices `[count, capacity)` contain stale data. Iterate `[0, count)` and you're fine. Don't read past `count` — there's no defined value there.
- **`idx()` is unsafe by design.** It skips both the alive check and the membership check. Use it inside loops where you've just iterated `dense[0..count)` or just called `has()`. Calling `idx()` on a dead handle returns whatever `sparse[index]` happens to hold — garbage.
- **`add()` is idempotent.** Calling `add(e)` twice returns the same dense index both times; the second call is a no-op.
- **In production the arena throws at construction or at exhaustion, never per-operation.** `spawn()` only throws when no slot is free; everything else returns booleans / -1 / false. The hot loop does no validation. [Checked mode](#checked-mode-development-only) is the development-time exception: it throws on misuse (a stale plan, a bad mask, a non-int32 handle). The exhaustion message still contains `"out of memory"`, but now also **names the cause** — genuinely full vs. retirement-exhausted — and reports `capacity`, `activeCount`, and `retiredCount`, so an empty-but-exhausted arena (all slots retired) does not read as a phantom leak.
- **A shrinking arena says so.** `remainingCapacity()` (`capacity - activeCount - retiredCount`) is the number of entities you can still spawn; the conservation law `activeCount + retiredCount + remainingCapacity() === capacity` holds after every operation. Watch it, between frames, to see exhaustion coming before `spawn()` throws.
- **`clear()` fully resets without reallocating.** It rebuilds the free list, bumps every generation, revives every retired slot, and zeroes each component's `count` — O(capacity), zero allocation, buffers reused. **No pre-clear handle may be retained across a `clear()`, nor a persisted handle into a fresh arena** (the honest contract of a reset). `isAlive()` rejects each slot's most recent pre-clear handle, not every older one: `clear()` re-opens the ABA window by re-issuing an already-used generation (a retired slot -> 2, gen 4095 -> 1, every other slot `g` -> `g + 1`), so an old handle whose generation equals the slot's new one is live again after that slot's next spawn (ADR 0004 section 3).
- **Checked mode is opt-in and never in the hot path.** `new Arena(n, { checked: true })` makes a stale `join()` plan, a misused `idx()`, a non-32-bit-integer flag mask and a non-int32 entity handle throw. It is off by default and byte-for-byte zero-cost in production — the checked `idx()` is installed as an own property that shadows the untouched prototype method. See [Checked mode](#checked-mode-development-only).

---

## FAQ

**Why a hard `maxEntities` cap? Why not auto-grow?**
Because *implicit* growth would reallocate every component's parallel TypedArrays mid-frame and silently invalidate every system that hoisted a reference to `data.x` — with no call site to blame. The whole point of pre-allocation is that none of that ever happens on the hot path. Pick a number e.g. 2-4 times the worst-case spawn burst (an illustrative sizing heuristic, NOMINAL); you pay ~`maxEntities × sum-of-component-sizes` bytes of RAM, once.

If you genuinely outgrow the cap, grow **explicitly** with `arena.reserve(newCap)` — the sanctioned escape hatch. It reallocates all backing buffers on the cold path, copying live contents so every handle, membership, and dense index survives, and returns `true` (or `false` if `newCap <= capacity`). It is **between-frames only**: because the buffers move, any reference you hoisted (`const x = comp.data.x`) is stale afterward and must be re-read. `spawn()` still throws at capacity and *never* calls `reserve()` for you — growth is opt-in, by design.

```js
// Between frames — never inside a system's hot loop:
if (arena.activeCount === arena.capacity && needMore) {
    arena.reserve(arena.capacity * 2);   // cold, one-time reallocation
}
// Re-hoist AFTER reserving; the old Pos.data.x now points at freed memory:
const x = Pos.data.x;
```

**How big should `maxEntities` be?**
At a typical 4-component schema (position, velocity, sprite, lifetime) using `Float32Array` everywhere, **10,000 entities cost about 200 KB of RAM**. 100,000 entities cost 2 MB. Pick generously — it's much cheaper than you think.

**Can I add components to existing entities mid-frame?**
Yes. `comp.add(existingEntity)` is O(1). The new entry lands at `comp.count - 1`, so the next iteration will see it.

**What if I want to query "all entities with Position AND Velocity"?**
Pick the rarer component, iterate its dense array, and inside the loop check `Velocity.has(e)`. `arena.join(a, b)` does the "pick the rarer" part for you — it returns `{ driver, other, count }` with the smaller-count component as `driver`, and *you* write the loop:

```js
const j = arena.join(Position, Velocity); // driver = whichever is rarer
const drv = j.driver, oth = j.other, n = j.count;
for (let i = 0; i < n; i++) {
  const e = drv.dense[i];
  if (!oth.has(e)) continue;
  // e has BOTH components — read via drv.idx(e) / oth.idx(e)
}
```

`join()` is a **cold-path planner**, called once per system per frame: it returns a *reused* scratch object (so it allocates nothing) and it does **not** iterate — that keeps your loop hot and allocation-free. This is what every ECS does under the hood; a full `query()` API would only add overhead. For deeply heterogeneous queries, archetype-based ECSes (bitecs, etc.) win — but they're an order of magnitude more code. Note: consume the returned object (or start your loop) before the next `join()` call on the same arena; it is reused, not fresh.

**More than two components, or an exclusion?** `arena.joinN(required, excluded, reqMask?, excMask?)` (1.9.0; masks 1.10.0) generalizes `join` to *k* required sets plus a NOT list — *"every `required`, none of `excluded`"* — and picks the **globally rarest** required set as the driver, so you iterate the smallest set even with three or four constraints:

```js
const REQ = [Renderable, Position, Visible], EXC = [Culled]; // hoist once per system
const p = arena.joinN(REQ, EXC);
const drv = p.driver, n = p.count;
const oth = p.others, no = p.othersCount;   // required minus driver -> has()-check
const ex  = p.excl,   nx = p.exclCount;     // excluded -> must NOT have
for (let i = 0; i < n; i++) {
  const e = drv.dense[i];
  let ok = true;
  for (let k = 0; k < no; k++) if (!oth[k].has(e)) { ok = false; break; }
  if (ok) for (let k = 0; k < nx; k++) if (ex[k].has(e)) { ok = false; break; }
  if (!ok) continue;
  // e has every required set and no excluded set
}
```

**Flag masks (1.10.0).** `joinN(required, excluded, reqMask, excMask, reqMaskHi, excMaskHi)` (the last two since 1.11.0, below) also carries two flag masks on the plan, so the same loop adds ONE row read per candidate (`F = arena.registerFlags([...])` first):

```js
const p = arena.joinN(REQ, EXC, F.visible, F.culled);
const row = p.flags, m = arena.indexMask, rm = p.reqMask, xm = p.excMask; // hoist
// ... drv / n / oth / no / ex / nx hoisted as above ...
for (let i = 0; i < n; i++) {
  const e = drv.dense[i];
  const w = row[e & m];                                // flag word FIRST: one read rejects early
  if ((w & rm) !== rm || (w & xm) !== 0) continue;
  // ... then the others / excl has() checks as above ...
  // e has every required set, no excluded set, every reqMask bit and no excMask bit
}
```

**Second word (1.11.0).** For 64 flags pass the Hi masks too (`H = arena.registerFlagsHi([...])` first); the plan carries `reqMaskHi`, `excMaskHi` and `flagsHi`, and the loop adds a second row read, `wh`, after the word-0 test (a Hi-only call passes `0, 0` for args 3-4):

```js
const p = arena.joinN(REQ, EXC, F.visible, F.culled, H.boss, H.elite);
const row = p.flags, rowHi = p.flagsHi, m = arena.indexMask, rm = p.reqMask, xm = p.excMask, rh = p.reqMaskHi, xh = p.excMaskHi; // hoist
// ... drv / n / oth / no / ex / nx hoisted as above ...
for (let i = 0; i < n; i++) {
  const e = drv.dense[i];
  const w = row[e & m];
  if ((w & rm) !== rm || (w & xm) !== 0) continue;
  const wh = rowHi[e & m];
  if ((wh & rh) !== rh || (wh & xh) !== 0) continue;
  // ... then the others / excl has() checks as above ...
}
```

The extra `joinN` cost for the Hi masks is O(1) per call (two more `| 0`, one no-row guard, three plan-field stores), not zero; with both Hi masks 0 the loop reads no Hi row. Precedence: empty `required` throws first (M-11); then a non-zero word-0 mask with no flag row (M-10); then a non-zero Hi mask with no Hi row (its own message naming `registerFlagsHi()`). In checked mode the mask type checks (M-20 / M-25) fire before either no-row error. In checked mode the Hi masks are validated like the word-0 ones (32-bit integers, a supplied `undefined` throws, M-20 / M-25). M-13 applies per word: `reqMaskHi & excMaskHi` != 0 matches nothing (throws in checked mode), while a bit shared across the two words (`reqMask` vs `excMaskHi`) is allowed. `reserve()` replaces `arena.flagsHi` too: take a new plan after growing. Nominal: Hi masks with bit 30 != bit 31 may be heap numbers on pointer-compressed engines; hoist them into locals as above (Node cannot measure it).

The driver is still the smallest required **set**; masks never change the plan's sets. `p.flags` is `null` on an arena without `registerFlags()`; a non-zero mask there throws before any state write (M-10), and an empty `required` still throws the required-set error first (M-11). `(reqMask & excMask) !== 0` matches nothing in production and throws in checked mode (M-13). In checked mode a supplied-but-`undefined` mask (a misspelled `F.tpyo`) throws; in production it reads 0 and fails open (M-25). `reserve()` replaces `arena.flags` and refreshes the production plan's `flags` to the new row, but a hoisted `row` (and a checked plan) keeps the pre-reserve row: re-read after growing. There is no flags-only join: a scan with no required set is a caller loop over `arena.flags`, O(capacity) (M-11); for ONE indexed flag, walk firstFlagged / nextFlagged instead (1.12.0). Nominal: a mask outside [-2^30, 2^30 - 1] may be a heap number on pointer-compressed engines; hoist it into a local as above (Node cannot measure it).

**Indexed driver hint (1.12.0).** If a required flag is indexed and rarer than the driver set, `joinN` reports it: `p.driverFlag` is that flag's mask and `p.driverFlagCount` its `flagCount` (else `0` / `-1`; a non-indexed arena always reads `0` / `-1`). Walk the flag instead of the driver set, and test the driver set and every other condition per entity:

```js
// F = arena.registerFlags([...], { indexed: [...] }) first; REQ, EXC, mask args as above
const p = arena.joinN(REQ, EXC, F.rare | F.common, 0);
if (p.driverFlag !== 0) {
  const drv = p.driver, oth = p.others, no = p.othersCount, ex = p.excl, nx = p.exclCount;
  for (let e = arena.firstFlagged(p.driverFlag); e !== -1; e = arena.nextFlagged(p.driverFlag, e)) {
    if (!drv.has(e)) continue;                    // the walk replaces the dense loop: check the driver set too
    let ok = true;
    for (let k = 0; k < no; k++) if (!oth[k].has(e)) { ok = false; break; }
    if (ok) for (let k = 0; k < nx; k++) if (ex[k].has(e)) { ok = false; break; }
    if (!ok) continue;
    // e has every required set and no excluded set, and carries the rare flag (check the other mask bits with hasFlags)
  }
} else { /* the plain driver.dense loop above */ }
```

The hint changes none of the existing plan fields (`driver`, `count` and the rest are as before). It is a hint for rare flags: when no indexed required flag is rarer than the driver set it stays `0` / `-1`. The same walk contract applies (start with `firstFlagged`, pass only a returned handle).

Same discipline as `join`: it plans, you write the loop. The `others`/`excl` arrays are **grow-once reused scratch** — loop to `othersCount`/`exclCount`, never `.length` (a larger prior call can leave a stale tail), and consume before the next `join()`/`joinN()`. `join(a, b)` itself is unchanged.

**Can I run component work on a Web Worker?**
Yes, two ways. **(1) Transferable round-trip (1.8.0, recommended, works anywhere).** `detach()` a component's backing buffer, `postMessage(buf, [buf])` it to a Worker, and `rebind()` it on return — zero copy, no shared memory, no cross-origin isolation. This is the path that runs **inside a Twitch extension iframe**, which cannot be cross-origin isolated and therefore has no `SharedArrayBuffer`. **(2) SharedArrayBuffer payload (1.7.0).** Pass `{ buffers }` with a `SharedArrayBuffer` you own and a Worker can read/write `data.*` over a range you hand it by `postMessage`; but browser SAB requires cross-origin isolation (`COOP`/`COEP`), so it's for SAB-capable targets (Node `worker_threads`, Electron, isolated same-origin apps), *not* a Twitch iframe. In neither case can a Worker *iterate* the set — `count`/`dense` aren't shared — so hand it the live range `n`. See [SharedArrayBuffer / Workers](#sharedarraybuffer--workers) above, [decisions/0007](decisions/0007-transferable-roundtrip.md), and [decisions/0006](decisions/0006-caller-supplied-buffers.md).

**Why no `forEach` / iterator API?**
Iterators allocate. The hot-loop pattern is `for (let i = 0; i < comp.count; i++) { ... }` directly against `comp.data.field`. That's not a regression — it's *deliberately* what the API encourages.

**Why is `idx()` separate from `add()`?**
`add()` returns the newly-allocated index for the spawn moment. `idx()` is for later: when a system has an entity handle in hand and needs its current dense slot. They're semantically different.

**What about a tagged-component pattern (zero-size markers)?**
Use `arena.registerTag()` — a named shortcut for `arena.registerComponent({})`. `data` is an empty object; only `dense` and `count` track membership. `add()` to tag, `has()` to test, `remove()` to untag, and iterate `dense[0..count)` to walk the set. Like any component, tags clear automatically on `despawn()`. Pair it with `join()` to iterate "all entities tagged X that also have component Y" without a query API.

**How do I reset the arena between levels / rounds?**
Call `arena.clear()`. It empties the arena and every registered component in place — O(capacity), no reallocation, no garbage — and was faster than building a fresh `new Arena(...)` in the v1.6.1 bench (REPORTED, see [benchmarks](#benchmarks)). The one rule — **retain no handle from before the `clear()`**: `isAlive()` rejects each slot's most recent pre-clear handle, but `clear()` re-issues generations, so an older handle can be live again after its slot's next spawn; a fresh `new Arena(...)` has the same hazard (it issues generation 1 again). Don't stash a handle across a reset.

**How do I tell whether the arena is running low — or silently shrinking?**
`arena.remainingCapacity()` returns how many more entities you can spawn right now. It normally equals `capacity - activeCount`, but it dips lower as slots retire (fail-closed rollover; every slot retires after 4095 despawns of it) — `arena.retiredCount` counts those. If `spawn()` throws while `activeCount` is well under `capacity`, retirement is why, and the throw message says so. Check `remainingCapacity()` between frames to grow (via `reserve()`) before you hit the wall. Until slots retire, `retiredCount` is `0` and `remainingCapacity()` is just the free-slot count; see the despawn budget under Generational rollover.

**How do I catch API misuse in development?**
Construct with `new Arena(n, { checked: true })` in your tests. It makes silent mistakes loud: reading a `join()` plan after the next `join()` (the scratch is single-use), calling `idx()` on a dead or unattached entity (it's an unchecked fast path), passing a flag mask (or `joinN` mask) that is not a 32-bit integer or is `undefined` (a misspelled flag name), and passing an entity handle that is not an int32 (a `>>> 0` copy). All are off and zero-cost in production -- see [Checked mode](#checked-mode-development-only).

---

## License

MIT © Zahary Shinikchiev
