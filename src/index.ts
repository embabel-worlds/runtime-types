/**
 * @embabel/runtime-types — base types and test helpers for Embabel packs.
 *
 * Pack-specific surfaces (`WorldTools`, namespace shapes) are emitted
 * into each realm's `.embabel/gateway.d.ts` when the surface is generated. This
 * package supplies only the shared utilities every pack needs.
 */

/**
 * Recursively-optional version of a type. Used by [[mockGateway]] so a
 * test fixture only has to populate the methods it actually calls.
 */
export type DeepPartial<T> =
  T extends (...args: never[]) => unknown
    ? T
    : T extends object
      ? { [K in keyof T]?: DeepPartial<T[K]> }
      : T;

/**
 * Create a typed test stub of a gateway surface.
 *
 * Pack authors call this with their pack's `WorldTools` shape (from
 * the generated `.embabel/gateway.d.ts`) and a partial implementation —
 * usually a small object of `vi.fn()` mocks for the methods the handler
 * under test actually invokes.
 *
 * Returns the input cast to the full type so consumers get autocomplete
 * on every member. Unimplemented members will throw `TypeError` at call
 * time (standard JS behaviour for accessing a missing property as a
 * function) — a clearer signal than silently returning `undefined`.
 *
 * @example
 *   import { mockGateway } from "@embabel/runtime-types";
 *   import type { WorldTools } from "../.embabel/gateway";
 *
 *   const gateway = mockGateway<WorldTools>({
 *     docs: {
 *       documents_get: vi.fn().mockResolvedValue({ revisionId: "r1", body: {...} }),
 *     },
 *   });
 */
export function mockGateway<T extends object>(impl: DeepPartial<T>): T {
  return impl as T;
}

// The gateway context shapes and universal host ops live in types.ts — the
// erasable, runtime-free half of this package that wasm realms type-check
// against. Re-exported here so `@embabel/runtime-types` keeps meaning the
// whole package.
export type * from "./types.js";
import type { GenericGatewayContext } from "./types.js";

/**
 * A node returned by [Entity.neighbors] — one step out in the knowledge graph,
 * nearest first. `relPath` is the relationship chain walked to reach it.
 */
export interface NeighborNode {
  id: string;
  label: string;
  name?: string;
  hops: number;
  relPath?: string[];
}

/**
 * The base class every pack entity type extends.
 *
 * A pack type is a plain class whose async methods are the affordances its
 * in-scope objects expose. The framework hydrates an instance with the entity's
 * fields and injects [gateway] before a method runs, so a method reads the
 * object through `this` and reaches the outside world through `this.gateway`:
 *
 * ```ts
 * export class Movie extends Entity {
 *   imdbId!: string;
 *   title?: string;
 *
 *   // Callable in chat / code-mode as `movie.streaming({ country: "us" })`.
 *   async streaming(args: { country: string }): Promise<unknown> {
 *     return this.gateway.streamingAvailability.getShow({
 *       id: this.imdbId,
 *       country: args.country,
 *     });
 *   }
 * }
 * ```
 *
 * Extending `Entity` is what makes the class a type the host recognises, and it
 * brings [neighbors] for free — graph navigation every entity gets without
 * writing it. There is no `ctx`/`self` plumbing: `this` is the object,
 * `this.gateway` is the context.
 *
 * **Typing the gateway.** Name the slice of the gateway a type calls and pass it as the type
 * argument; `this.gateway` is then typed with it, with no casts and no accessor:
 *
 * ```ts
 * interface MovieGateway {
 *   streamingAvailability: { getShow(a: { id: string; country: string }): Promise<StreamingShow> };
 * }
 * export class Movie extends Entity<MovieGateway> {
 *   imdbId!: string;
 *   async streaming(args: { country: string }): Promise<StreamingShow> {
 *     return this.gateway.streamingAvailability.getShow({ id: this.imdbId, country: args.country });
 *   }
 * }
 * ```
 *
 * Without a type argument the gateway is `GenericGatewayContext`, typed loosely, which is enough
 * for a method that only calls an op and passes its result through. Once a realm's generated
 * `GatewayContext` exists, `Entity<GatewayContext>` types every op the host offers.
 */
export abstract class Entity<G extends object = GenericGatewayContext> {
  /** Stable knowledge-graph id of this node. Set by the host when the object is bound. */
  id!: string;

  /**
   * Every domain label this node carries, set by the host on a read. A node's effective
   * type is the INTERSECTION of its labels, so this is what decides which behaviours
   * compose onto it — including one contributed by a realm that has never heard of this
   * type. Absent on a value that did not come from the graph.
   */
  readonly __labels?: string[];

  /**
   * Does this node carry [label], and therefore answer to its behaviours? A row out of the
   * graph has a runtime type, not a static one, so NARROW rather than assert:
   *
   * ```ts
   * for (const x of rows) {
   *   if (x.is(Watchable)) await x.watch({ reason: "stale 90d" });   // typed inside the guard
   * }
   * ```
   *
   * The type predicate widens `this` to include the label's members, which is the honest
   * TypeScript idiom for a type that is only known at runtime.
   */
  is<C extends abstract new (...args: never[]) => Entity<object>>(label: C): this is this & InstanceType<C> {
    return (this.__labels ?? []).includes((label as unknown as { name: string }).name);
  }

  /**
   * The gateway, injected by the host before a method runs (and set for you by
   * [entityForTest] in unit tests). Methods reach external APIs and the
   * knowledge graph through it. Protected: it is plumbing, not part of a type's
   * public surface.
   */
  protected gateway!: G;

  /**
   * Who/what this entity is connected to, related to, or works with in the
   * knowledge graph. Inherited by every pack type, so a new type is graph-
   * navigable for free. Walks outward `hops` (1–3, default 1); optionally filter
   * relationship types (CSV) and cap with `limit`. Returns the connected nodes
   * nearest-first; empty if this node isn't persisted yet.
   */
  neighbors(args: { hops?: number; relTypes?: string; limit?: number } = {}): Promise<NeighborNode[]> {
    const kg = (this.gateway as unknown as GenericGatewayContext).kg as { neighbors(a: unknown): Promise<NeighborNode[]> };
    return kg.neighbors({ id: this.id, ...args });
  }
}

/**
 * A reference to an entity the host should hydrate into the lens focus. Either a
 * bare node id string or `{ id }` — the host accepts both.
 */
export type EntityRef = string | { id: string };

/** Seconds helpers so a [CachePolicy] reads in human units but stores plain
 *  seconds — `ttlSeconds: hours(4)`. */
export const seconds = (n: number): number => n;
export const minutes = (n: number): number => n * 60;
export const hours = (n: number): number => n * 3600;

/**
 * How long a lens's result stays fresh, and how its cache key is scoped. The
 * lens declares its OWN freshness because that's a property of its data
 * semantics — a morning brief is good for hours; live prices for seconds. The
 * host honours it instead of one fixed TTL for every lens.
 */
export interface CachePolicy {
  /** Freshness window for a computed result. Omit / 0 → host default. */
  ttlSeconds?: number;
  /** Per-user (default) or shared across users (reference-data lenses). */
  scope?: "user" | "shared";
  /** Signal types that bust the entry before ttl (e.g. "email.ingested").
   *  Optional; TTL is honoured first, event invalidation is additive. */
  invalidateOn?: string[];
}

/**
 * What a [Lens.retrieve] returns: the entities to focus plus a typed payload.
 *
 *  - `focus` — node refs the host hydrates to their richest typed form (`Bill`,
 *    `Person`, …) and pins as the lens's focus set.
 *  - `data`  — the lens's own typed view model (`T`). Pure data: a renderer,
 *    chat seeder, or app consumes it. The lens NEVER renders or calls
 *    `gateway.lens.*` itself — that plumbing is the host's.
 *  - `cache` — OPTIONAL per-result freshness override, for freshness the author
 *    can't know statically (e.g. "fresh until the earliest due date"). Takes
 *    precedence over the lens's declared [Lens.cache].
 */
export interface LensResult<T> {
  focus: EntityRef[];
  data: T;
  cache?: CachePolicy;
}

/**
 * Marker for a lens's `data` payload (`T` in `Lens<P,T>`) that should be a
 * FIRST-CLASS domain type the GOAP planner and actions can match — not merely a
 * view model. `kind` is the type's stable name; the host registers a DomainType
 * by it and tags the emitted value so an action input bound to that name matches.
 *
 * ```ts
 * interface Briefing extends DomainObject {
 *   kind: "Briefing";              // the type identity
 *   headline: string;
 *   deadlines: Deadline[];
 * }
 * export class BriefingLens extends Lens<P, Briefing> { ... }
 * ```
 *
 * KIND MATCHING — `kind` is an EXACT, case-sensitive contract that must be the
 * SAME string in all four places, or the planner silently never matches:
 *   1. this `kind` literal,
 *   2. the lens spec's `dataType:` (YAML),
 *   3. the registered DomainType name (host),
 *   4. the consuming action's input binding (`IoBinding("briefing:Briefing")`).
 * Convention: PascalCase type name (`Briefing`), distinct from the lowercase
 * render `presentKind` (`brief`). See specs/LENS_DOMAIN_TYPES.md.
 *
 * Opt-in: a `data` type that does NOT extend DomainObject stays a plain view
 * model — rendered, never planner-matched.
 */
export interface DomainObject {
  readonly kind: string;
}

/**
 * The base class every program lens extends. A lens is a typed, composable
 * retrieval: construct it with its params (`P`), `retrieve()` returns a
 * [LensResult] carrying focus refs and a typed payload (`T`).
 *
 * Retrieval is decoupled from presentation. The author writes only `retrieve()`;
 * the host instantiates the class with the open-time args, injects [gateway],
 * calls `retrieve()`, then bridges the result to focus / present surfaces. The
 * same lens drives entity cards, chat, and generated apps without re-running.
 *
 * Because a lens is a plain class returning a typed value, lenses COMPOSE — one
 * lens constructs and `retrieve()`s another, merging focus and data:
 *
 * ```ts
 * interface BriefView { headline: string; deadlines: Deadline[] }
 *
 * export class BriefingLens extends Lens<{ lookbackDays?: number }, BriefView> {
 *   async retrieve(): Promise<LensResult<BriefView>> {
 *     const rows = await this.gateway.kg.query({ cypher: SELECT, params: "{}" });
 *     return { focus: rows.map(r => ({ id: r.id })), data: { headline, deadlines } };
 *   }
 * }
 *
 * export class DigestLens extends Lens<{}, { brief: BriefView }> {
 *   async retrieve() {
 *     const b = await new BriefingLens({ lookbackDays: 7 }).__bind(this.gateway).retrieve();
 *     return { focus: b.focus, data: { brief: b.data } };
 *   }
 * }
 * ```
 */
export abstract class Lens<P, T> {
  /** The gateway, injected by the host (via [__bind]) before `retrieve()` runs.
   *  Reaches the knowledge graph and integrations: `this.gateway.kg.query(...)`,
   *  `this.gateway.ai.classify(...)`. Protected: plumbing, not public surface. */
  protected gateway!: GenericGatewayContext;

  /**
   * Declarative freshness for this lens. Omit → the host's default (a short
   * coherence window, enough for one opening's views to share a result). Set it
   * when the data ages slowly (`{ ttlSeconds: hours(4) }` for a daily brief) or
   * must stay live (`{ ttlSeconds: 0 }`). A per-result override on
   * [LensResult.cache] wins over this.
   */
  readonly cache?: CachePolicy;

  protected params: P;

  constructor(params: P) {
    this.params = params;
  }

  /** Inject the gateway and return `this`, so construction + binding chain in a
   *  single composing expression: `new ChildLens(p).__bind(this.gateway)`. */
  __bind(gateway: GenericGatewayContext): this {
    this.gateway = gateway;
    return this;
  }

  /** Produce the lens's focus refs and typed payload. The only method an author
   *  writes. Pure retrieval — must not render or call `gateway.lens.*`. */
  abstract retrieve(): Promise<LensResult<T>>;
}

/**
 * Build a program lens for a unit test: a real instance of [ctor] with its
 * params and a [gateway] injected — exactly what the host does at runtime, so
 * `retrieve()` runs unchanged.
 *
 * ```ts
 * const lens = lensForTest(BriefingLens, { lookbackDays: 7 }, mockGateway<Ctx>({
 *   kg: { query: vi.fn().mockResolvedValue([{ id: "n1" }]) },
 * }));
 * const { focus, data } = await lens.retrieve();
 * ```
 */
export function lensForTest<P, T, L extends Lens<P, T>>(
  ctor: new (params: P) => L,
  params: P,
  gateway: GenericGatewayContext,
): L {
  return new ctor(params).__bind(gateway);
}

/**
 * Build a pack entity for a unit test: a real instance of [ctor] with its
 * [fields] set and a [gateway] injected — exactly what the host does at runtime,
 * so the method under test runs unchanged.
 *
 * ```ts
 * const movie = entityForTest(Movie, { imdbId: "tt0114367" }, mockGateway<Ctx>({
 *   streamingAvailability: { getShow: vi.fn().mockResolvedValue({ ... }) },
 * }));
 * await movie.streaming({ country: "us" });
 * ```
 */
export function entityForTest<E extends Entity<object>>(
  ctor: new () => E,
  fields: Partial<E>,
  gateway: object,
): E {
  return hydrateOne(ctor, fields, gateway);
}

/**
 * Turn a query row into a typed, gateway-bound [Entity] instance — the runtime that
 * makes verbs callable on a read's results. A program names the class its rows are
 * (as it imports it), exactly as a test does with [entityForTest] (which delegates
 * here): the fields are copied onto a fresh instance and the host gateway injected,
 * so `instance.someVerb()` runs with `this` = the row and `this.gateway` = the
 * outside world.
 *
 * ```ts
 * const rows = await gateway.sql.query({ datasource: "warehouse", query: "SELECT * FROM bills WHERE …" });
 * const bills = hydrate(WarehouseBill, rows as Partial<WarehouseBill>[], gateway);
 * bills.filter(b => b.tier() === "high").forEach(b => b.markPaid());
 * ```
 */
export function hydrateOne<E extends Entity<object>>(
  ctor: new () => E,
  fields: Partial<E>,
  gateway: object,
): E {
  const entity = Object.assign(new ctor(), fields);
  (entity as unknown as { gateway: object }).gateway = gateway;
  return entity;
}

/** Hydrate many rows into typed, gateway-bound [Entity] instances. See [hydrateOne]. */
export function hydrate<E extends Entity<object>>(
  ctor: new () => E,
  rows: Array<Partial<E>>,
  gateway: object,
): E[] {
  return rows.map((row) => hydrateOne(ctor, row, gateway));
}

/**
 * Auto-hydrate mixed rows by their `__type` tag. The read names the type. The caller does
 * not. `gateway.cypher` tags each returned node with its label under `__type`, set by the
 * host. This maps that label to one of the [registry]'s
 * classes and hydrates. A row whose `__type` isn't in the registry (or is absent) is
 * skipped, so a query may return a mix and you get back only the types you registered.
 *
 * ```ts
 * const { rows } = await gateway.cypher.query({ cypher: "MATCH (p:Person {name:'X'})-[:HAS_HUBSPOT_CONTACT]->(c:HubSpotContact) RETURN c" });
 * // A row is keyed by the RETURN alias, so unwrap the column before hydrating. This reads
 * // `__type` off each row itself. It does not read `__type` off a node nested under `c`.
 * const [contact] = hydrateByType(rows.map(r => r.c as Record<string, unknown>), { HubSpotContact }, gateway);
 * await contact.assignOwner(me);
 * ```
 */
export function hydrateByType(
  rows: Array<Record<string, unknown>>,
  registry: Record<string, new () => Entity<object>>,
  gateway: object,
): Entity<object>[] {
  const out: Entity<object>[] = [];
  for (const row of rows) {
    const type = row["__type"];
    const ctor = typeof type === "string" ? registry[type] : undefined;
    if (ctor) out.push(hydrateOne(ctor, row as Partial<Entity<object>>, gateway));
  }
  return out;
}

// Declarative metadata for realm types lives in `@embabel/runtime-types/decorators`,
// and is deliberately NOT re-exported here.
//
// A decorator is neither a pure type nor part of the Entity runtime: it is a value
// at the use site, so it cannot be a type-only import, but it is read off the AST at
// build time and gone before anything runs. Re-exporting it from this module would
// make a declaration-only realm import the Entity runtime to say `@Node`, and would
// put a value export beside the type-only re-export the erasable half depends on.
//
// The separate import path is also honest: you can see at the top of a file whether
// it carries build-time metadata.
