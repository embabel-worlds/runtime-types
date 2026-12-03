/**
 * Declarative metadata for realm types — the TypeScript alternative to `types/*.yml`.
 *
 * NONE OF THESE EXECUTE. `embabel-build-manifest` reads them off the AST with ts-morph and
 * lifts them into `dist/manifest.json`, which stays the host's contract: the JVM plans
 * virtual-cypher queries from that data before any guest code runs, so a data form has to
 * exist. What changes is which artifact a human — or an agent — AUTHORS: one typed source
 * whose cross-references a compiler checks, instead of YAML whose cross-references nothing
 * checks until world load.
 *
 * WHY A SEPARATE MODULE. `types.ts` is the erasable, runtime-free half of this package —
 * what a single-file wasm realm type-checks against. `index.ts` is the Entity runtime. A
 * decorator is neither: it is a value at the use site, so it cannot be a type-only import,
 * but it is gone before anything runs. Its own module keeps both boundaries intact and
 * keeps a declaration-only realm from importing the Entity runtime.
 *
 * WHERE THEY WORK. The compiled tier (`src/api/*.ts`), which already runs a real TypeScript
 * build that strips them and elides the unused import. The single-file `wasm/handlers.ts`
 * tier carries handlers, not declarations, and never sees one.
 *
 * ---
 *
 * THE VOCABULARY IS DELIBERATELY JPA / SPRING DATA NEO4J's.
 *
 * A realm author who has mapped an object model before should not have to learn new words
 * for the same ideas, and the host already speaks the dialect on the JVM side — Drivine's
 * `@NodeFragment(labels = [...])`.
 *
 *   Spring Data Neo4j        here            what it says
 *   ----------------------   -------------   ---------------------------------------------
 *   @Node("Label")           @Node()         this class is a node label
 *   @Id                      @Id()           the key the store MERGEs on
 *   @Property(name = "…")    @Property()     per-property metadata the language can't carry
 *   @Relationship(type=…)    @Relationship() an edge, declared as a FIELD on the owning side
 *
 * The one genuinely new idea is `@Retrieval`, which has no ORM equivalent because no ORM
 * fetches a row because a *language model* mentioned it.
 *
 * Arguments must be statically analysable — a plain call with a literal. No computed
 * decorator expressions; the build reads them, it does not evaluate the program.
 */
/** How instances of a type relate to the world user. `false` disables the implicit edge. */
export type UserAnchor = false | {
    predicate: string;
    direction?: "from-user" | "to-user";
};
export interface NodeSpec {
    /** Omit to use the first paragraph of the class's JSDoc; written here, it wins over the comment. */
    description?: string;
    /** Omit for the framework default: an `OWNED_BY` edge from the entry to the user. */
    userAnchor?: UserAnchor;
    /** The KG holds only a partial, never-authoritative view — a source mirror. */
    partial?: boolean;
    /** Hide from the repository tool; still present for planning and extraction. */
    internal?: boolean;
    /**
     * A LOCAL type: created only by `ai.fromText` out of text, never stored, backed by no producer.
     * The YAML's `projected: true`, held to the same rules: it needs a `description`, every field
     * needs one (a JSDoc will do), and it may not also be populated, retrieved or joined. Its edges
     * are `@Relationship`s with no producer — see there.
     */
    projected?: boolean;
    /**
     * How a code-mode entity of this type is saved, the YAML's `persist:`. A producer-backed type names
     * the write operation a save calls and where each writable field goes; a stored type names only its
     * concurrency token. See `persist:` in the realm spec, https://github.com/embabel-worlds/realm-spec.
     */
    persist?: {
        update?: {
            operation: string;
            identity?: Record<string, string>;
            fields?: Record<string, string>;
        };
        version?: string;
    };
}
/**
 * One validation rule, in the shape the YAML's `validation:` list takes. A bare name is a rule with
 * no arguments; the object form names the rule and its arguments. The host builds these with the
 * same factory either way, so a rule that is refused in YAML is refused here.
 */
export type ValidationRule = "nonEmpty" | {
    rule: "nonEmpty";
} | {
    rule: "regex";
    pattern: string;
} | {
    rule: "minLength";
    value: number;
} | {
    rule: "maxLength";
    value: number;
} | {
    rule: "range";
    min?: number;
    max?: number;
} | {
    rule: "oneOf";
    values: string[];
};
/**
 * This class is a node label — Spring Data Neo4j's `@Node`, and the TypeScript sibling of
 * Drivine's `@NodeFragment(labels = [...])` on the JVM side.
 *
 * The label is the class name. Ancestors come from `extends`, and mixin labels from the
 * declaration-merged interface, so neither is restated here.
 */
export declare function Node(spec?: NodeSpec): ClassDecorator;
/**
 * The identity key — JPA's `@Id`. The store MERGEs on it, so the same real-world thing is
 * one node however many times it is referenced.
 */
export declare function Id(): PropertyDecorator;
/**
 * Per-property metadata TypeScript cannot carry — SDN's `@Property`.
 *
 * `type` exists because TS has one `number` and the graph distinguishes `int` from
 * `number`: declaring it lets the host coerce a source's string, and lets a query ORDER BY
 * it meaningfully.
 *
 * What the language CAN carry is not restated here. `tags: string[]` is the YAML's
 * `cardinality: LIST`; `size: "small" | "large"` is its closed `values:` set; `note?: string` is
 * optional and anything else required; and a field's JSDoc is its description unless
 * `description` here says otherwise.
 */
export declare function Property(spec: {
    type?: "int" | "number" | "string" | "boolean";
    description?: string;
    /** The YAML's `validation:` list, checked by the compiler rather than at world load. */
    validation?: ValidationRule[];
    /** A stored type's property a script may read but not assign, the YAML's `readOnly: true`. */
    readOnly?: boolean;
}): PropertyDecorator;
/**
 * An edge to another type, declared as a FIELD on the side that holds the key — JPA's
 * `@ManyToOne` + `@JoinColumn`, or SDN's `@Relationship`.
 *
 * ```ts
 * export class MovieRating extends Entity {
 *   @Id() declare imdbId: string;
 *
 *   /** The film this rating is OF. *\/
 *   @Relationship({ type: "OF", producer: "movieByImdbId", keyField: "imdbId", recordKeyField: "imdbId" })
 *   declare movie: Movie;              // one
 *
 *   @Relationship({ type: "SIMILAR_TO", producer: "similarMovies", keyField: "title", recordKeyField: "similarTo" })
 *   declare similar: Movie[];          // many
 * }
 * ```
 *
 * Two things come free from the language, and both were strings in the YAML:
 *
 *  - **the target type** is a real type reference the compiler checks, where the YAML
 *    declared the join under the target and named its anchor as a string;
 *  - **cardinality** is `Movie` versus `Movie[]`, where the YAML had no way to say it.
 *
 * The build inverts this to the host's target-keyed form, so `manifest.json` is unchanged
 * and the JVM planner sees exactly what it always did.
 *
 * On a `@Node({ projected: true })` type the same decorator takes a [ProjectedRelationship]
 * instead, and the build emits the YAML's `relationships:` rather than a join.
 */
export declare function Relationship(spec: StoredRelationship | ProjectedRelationship): PropertyDecorator;
/** An edge of a stored type: fetched on traversal by [producer]. */
export interface StoredRelationship {
    type: string;
    /** The producer that fetches the target on traversal. */
    producer: string;
    /** The property ON THIS NODE whose value is the fetch key. */
    keyField: string;
    /** The property the fetched record echoes it back in, so the edge links. */
    recordKeyField: string;
    /**
     * Which way the edge points, relative to the node declaring it. SDN's wording.
     *
     *  - `OUTGOING` (default) — `(this)-[:TYPE]->(target)`
     *  - `INCOMING` — `(target)-[:TYPE]->(this)`
     *
     * Direction is about the SHAPE OF THE GRAPH, not about who fetches whom: an incoming
     * edge is still fetched by this node's `producer` using this node's `keyField`. Get it
     * wrong and the traversal simply never matches — a query returns nothing, with no error.
     */
    direction?: "OUTGOING" | "INCOMING";
    description?: string;
}
/**
 * An edge of a `@Node({ projected: true })` type. Nothing fetches it — `ai.fromText` draws it when
 * the text states it — so it names no producer and no keys, and the build refuses one that does.
 *
 * ```ts
 * @Node({ projected: true, description: "A rival product the customer names." })
 * export class Competitor extends Entity {
 *   /** The product's name, as written. *\/
 *   declare name: string;
 *
 *   /** Named in the message. *\/
 *   @Relationship({ type: "NAMES", direction: "INCOMING" })
 *   declare namedIn: SupportMessage;
 * }
 * ```
 *
 * The field's type is the other end. `OUTGOING` is the YAML's `to:` and `INCOMING` its `from:` —
 * which is how a projected type declares an edge from a world type without touching that type. The description is the field's JSDoc unless given here, and the
 * host refuses an edge with neither: the model reads it to decide whether the text states the edge.
 */
export interface ProjectedRelationship {
    type: string;
    direction?: "OUTGOING" | "INCOMING";
    description?: string;
    /**
     * The YAML's `many`: may ONE SOURCE draw this edge to several targets. On an OUTGOING edge this
     * type is the source and the field's arity already says it — `Issue` or `Issue[]` — so the build
     * refuses `many` there. On an INCOMING edge the field counts sources instead, so the bound is
     * written here, and defaults to true as the YAML's does.
     */
    many?: boolean;
    producer?: never;
    keyField?: never;
    recordKeyField?: never;
}
/** Page-number or opaque-cursor paging for a populating operation. */
export interface PagingSpec {
    /** `page` (default) increments [param]; `cursor` passes the previous response's cursor. */
    style?: "page" | "cursor";
    /** Page-number parameter name. */
    param?: string;
    /** Page-size parameter name, and the size passed under it. */
    sizeParam?: string;
    size?: number;
    /** Stop after this many pages, however much is left. A source with no end needs this. */
    maxPages?: number;
    startPage?: number;
    cursorParam?: string;
}
/**
 * How this type is FILLED from a connected source, on a schedule, through the realm's own
 * gateway. The traversal-triggered sibling is `@Relationship`, which fetches on demand;
 * this one polls.
 *
 * ```ts
 * @Node({ partial: true })
 * @Population({
 *   sourceKind: "github",
 *   operation: "repos/list-commits",
 *   args: { owner: "acme", repo: "widgets", since: "{since}" },
 *   paging: { param: "page", size: 100, maxPages: 5 },
 *   records: "$[*].commit.author",
 *   id: "email",
 *   cadenceMinutes: 60,
 * })
 * export class Committer extends Entity {
 *   @Id() declare email: string;
 * }
 * ```
 *
 * `{since}` and `{page}` in [args] are substituted at run time with this type's watermark
 * and the page number — so population resumes rather than re-reading the world every hour.
 *
 * @param records JSONPath to the record list in the response (`$`, `[*]`, `.field`).
 * @param id which record field is the source's own id; defaults to the identity property.
 */
export declare function Population(spec: {
    sourceKind: string;
    operation: string;
    args?: Record<string, unknown>;
    paging?: PagingSpec;
    records?: string;
    id?: string;
    cadenceMinutes?: number;
}): ClassDecorator;
/**
 * A virtual join whose ANCHOR is a type this realm does not own — `AssistantUser`, or a
 * type another realm declares. Declared on the TARGET, naming the anchor by label.
 *
 * Prefer `@Relationship`: a field on the anchor gives you a compiler-checked target type and
 * cardinality from the field's arity. But you cannot add a field to a class you do not have,
 * and the fan-in case is real —
 * `(me:AssistantUser)-[:HAS_MOVIE_TASTE_SUMMARY]->(ts:MovieTasteSummary)` is anchored on the
 * user, and no realm owns `AssistantUser`.
 *
 * ```ts
 * @Node({ userAnchor: false })
 * @VirtualJoin({
 *   anchorLabel: "AssistantUser", relationship: "HAS_MOVIE_TASTE_SUMMARY",
 *   keyField: "id", recordKeyField: "anchorKey", producer: "movieTasteSummary",
 * })
 * export class MovieTasteSummary extends Entity { … }
 * ```
 *
 * Repeatable, and it is the same shape the YAML form uses — because when the anchor is
 * foreign there is nothing for the language to check, and pretending otherwise would buy
 * a nicer-looking declaration and no safety.
 *
 * @param keyField the property on the ANCHOR whose value is the fetch key.
 * @param recordKeyField the property the fetched record echoes it back in.
 */
export declare function VirtualJoin(spec: {
    anchorLabel: string;
    relationship: string;
    keyField: string;
    recordKeyField: string;
    producer: string;
    direction?: "FROM_ANCHOR" | "TO_ANCHOR";
    description?: string;
    /** The name this edge goes by on a code-mode entity of the anchor, read lazily: `await anchor.<property>`. */
    property?: string;
}): ClassDecorator;
/**
 * Declares that a gateway operation returns instances of this type, so its result is
 * auto-bound into working state on retrieval. `fieldMap` maps the source's own field names
 * onto this type's.
 *
 * No ORM has this, because no ORM has to answer "the model just looked a film up — put it
 * in scope under a sensible name so the next question can refer to it".
 */
export declare function Retrieval(spec: {
    operation: string;
    nameFrom?: string;
    fieldMap: Record<string, string>;
}): ClassDecorator;
//# sourceMappingURL=decorators.d.ts.map