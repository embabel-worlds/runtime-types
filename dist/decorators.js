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
 * for the same ideas, and this repo already speaks the dialect on the JVM side — Drivine's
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
/**
 * This class is a node label — Spring Data Neo4j's `@Node`, and the TypeScript sibling of
 * Drivine's `@NodeFragment(labels = [...])` on the JVM side.
 *
 * The label is the class name. Ancestors come from `extends`, and mixin labels from the
 * declaration-merged interface, so neither is restated here.
 */
export function Node(spec = {}) {
    return () => undefined;
}
/**
 * The identity key — JPA's `@Id`. The store MERGEs on it, so the same real-world thing is
 * one node however many times it is referenced.
 */
export function Id() {
    return () => undefined;
}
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
export function Property(spec) {
    return () => undefined;
}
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
export function Relationship(spec) {
    return () => undefined;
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
export function Population(spec) {
    return () => undefined;
}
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
export function VirtualJoin(spec) {
    return () => undefined;
}
/**
 * Declares that a gateway operation returns instances of this type, so its result is
 * auto-bound into working state on retrieval. `fieldMap` maps the source's own field names
 * onto this type's.
 *
 * No ORM has this, because no ORM has to answer "the model just looked a film up — put it
 * in scope under a sensible name so the next question can refer to it".
 */
export function Retrieval(spec) {
    return () => undefined;
}
//# sourceMappingURL=decorators.js.map