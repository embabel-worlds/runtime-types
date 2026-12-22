/**
 * Convenience alias for handler signatures. A handler accepts a typed
 * `GatewayContext` (the realm's `WorldTools` shape, exported from the
 * generated `.embabel/gateway.d.ts`) plus its own `args`.
 *
 * Realm authors typically import the concrete alias from their own
 * generated surface:
 *
 *   import type { GatewayContext } from "../.embabel/gateway";
 *
 * This re-export is the base case — useful for snippets and shared
 * utilities that don't know the specific realm.
 */
export type GenericGatewayContext = Record<string, Record<string, (args: unknown) => Promise<unknown>>>;
/**
 * The second argument a WASM handler receives: `async function foo(input, ctx)`.
 * Unlike the docker convention (where the whole `ctx` IS the gateway), a WASM
 * handler's gateway lives at `ctx.gateway` — the host wraps it alongside `deps`,
 * `call`, `writePropose` and a `log` function for writing a line to the host's log
 * stream, plus `publish`, `stream` and `assistant` on the dispatches that carry them. `G` is normally
 * the realm's own generated `GatewayContext` (`WorldTools & HostGateway`);
 * this generic form is the base case for snippets that don't know the
 * specific realm.
 *
 * Realm authors typically import the concrete alias from their own generated
 * surface:
 *
 *   import type { WasmCtx } from "../.embabel/gateway";
 *   export async function foo(input: MyInput, ctx: WasmCtx) { ... }
 */
export interface WasmContext<G = GenericGatewayContext> {
    gateway: G;
    /**
     * The realm's mounted dependencies, called as `ctx.deps.<name>.<method>(args)`.
     * shim.js turns each call into a `dep:<name>.<method>` host call. Any declared
     * name and method is accepted, so the type is as open as the gateway's.
     */
    deps: GenericGatewayContext;
    /**
     * The raw host call: `ctx.call(toolName, args)` for a tool whose name does not follow the
     * `<namespace>_<method>` convention. Unlike the gateway it answers in place and throws on a
     * refusal; awaiting it also works.
     */
    call(tool: string, args?: unknown): unknown;
    /**
     * Proposes a write back to the graph, as the `write_propose` host call. The host validates it
     * and shows it for confirmation before anything is applied, so a resolved promise means the
     * proposal was filed under the id it carries, not that the write happened. A refusal is a
     * rejected promise.
     */
    writePropose(proposal: WriteProposal): Promise<WriteProposalResult>;
    /** Write a line to the host's log stream. */
    log(message: string): void;
    /**
     * Files an event under one of this realm's sources. Present on a channel or consumer
     * dispatch only. The journal keys it by `(source, key)`, so publishing the same key again
     * hands back the first receipt with `replayed: true`.
     */
    publish?(source: string, event: Record<string, unknown>, key: string, options?: PublishOptions): Promise<Receipt>;
    /** The channel's own websocket. Present on a websocket channel dispatch only. */
    stream?: {
        /** Sends one frame. */
        send(data: string): Promise<void>;
        /** Asks the host to end this connection and reconnect through its normal policy. */
        close(): Promise<void>;
    };
    /**
     * The owner's assistant. Present only on a consumer whose realm declared `assistant: true`;
     * without the owner's grant at run time the call rejects.
     */
    assistant?: {
        chat(text: string, thread: string): Promise<string>;
    };
}
/** Where a published event goes and when it happened. Both default: the source name and the guest clock. */
export interface PublishOptions {
    streamId?: string;
    occurredAt?: string;
}
/** What the journal gives back once an event is published. */
export interface Receipt {
    /** The event's own id in the journal. */
    id: string;
    /** Where it landed in the source's sequence. */
    offset: number;
    /** True when the journal already held this key and handed the first receipt back. */
    replayed: boolean;
}
/** The record a proposed write targets: its label and its key. */
export interface WriteProposalTarget {
    label: string;
    key: string;
}
/**
 * What a captured handler hands the host when it wants to write something back. The host
 * checks the field names, depth and size; the realm's own generated types check more of it.
 */
export interface WriteProposal {
    version: 1;
    kind: "method-write-back" | "decoration";
    target: WriteProposalTarget;
    fields: Record<string, unknown>;
    effect: "private-storage" | "external";
    /** The approved method for a `method-write-back`. A decoration names none. */
    method?: string;
    /** The revision the guest believes the record is at. Absent or null means don't check. */
    expectedRevision?: number | null;
}
/** What comes back when the host accepts a proposal: the id it filed it under. */
export interface WriteProposalResult {
    proposalId: string;
}
/**
 * The `sql` gateway slice — relational read/write for an [Entity]'s verbs. A
 * mutating verb writes back through `update` (the statement should scope to the
 * node by `:id` and assert its optimistic-lock token by `:version`, so
 * `affected === 0` means a version conflict); a verb can re-read the fresh node
 * with `query`. The host backs these with the workspace's declared SQL
 * datasources (SELECT-gated `query`, write `update`). A verb casts `this.gateway`
 * to the slice it uses, exactly as a lens casts to its own gateway shape:
 *
 * ```ts
 * export class WarehouseBill extends Entity {
 *   version!: number;
 *   private get db(): SqlGateway { return this.gateway as unknown as SqlGateway; }
 *   tier(): "high" | "low" { return this.amount > 100 ? "high" : "low"; } // pure
 *   async markPaid() {                                                     // effectful
 *     return this.db.sql.update({
 *       datasource: "warehouse",
 *       statement: "UPDATE bills SET paid = TRUE, version = version + 1 WHERE id = :id AND version = :version",
 *       params: { id: this.id, version: this.version },
 *     });
 *   }
 * }
 * ```
 */
export interface SqlGateway {
    sql: {
        /** Parameterised write (UPDATE/INSERT/DELETE). `params` is a JSON object string
         *  (the gateway convention, cf. `gateway.kg.query`). `affected === 0` ⇒ a version
         *  conflict / no match. */
        update(args: {
            datasource: string;
            statement: string;
            params?: string;
        }): Promise<{
            affected: number;
        }>;
        /** Parameterised SELECT (e.g. to re-read the node after a write). `params` is a JSON object string. */
        query(args: {
            datasource: string;
            query: string;
            params?: string;
        }): Promise<Array<Record<string, unknown>>>;
    };
}
/**
 * What a read through `gateway.cypher` comes back with.
 *
 * These fields are the host's `KgEnvelope`, field for field. `CypherEnvelopeParityTest` reads
 * this interface, compares it to that class, and fails the build if the two drift.
 *
 * Before reading an empty result as "there is none", check `warnings`, `reason` AND `hint`. A
 * warning means a source behind the query failed. A `reason` means the read never completed:
 * `KILLED`, `WRITE_IN_PROGRESS`, `WORLD_REBUILDING` and `TOO_EXPENSIVE` all come back with no rows,
 * no warnings and no error. Only rows-empty with none of the four is an answer of "none".
 */
export interface CypherQueryResult {
    /** Row objects keyed by the query's own RETURN aliases, so the columns vary per query. A
     *  whole-node column carries its primary label under `__type`, which is what
     *  [hydrateByType] reads. */
    rows: Array<Record<string, unknown>>;
    /** Producer or source failures during this query. */
    warnings: string[];
    /** What the query cost. `ms` is measured at the call boundary, so it is close to what you
     *  waited for (transport and the final response serialization sit outside it), and not the
     *  engine's own planning-and-execution figure. Three call axes: producer fetches, reasoning
     *  calls, and the relevance searches behind a semantic anchor — one embedding plus one scan
     *  per anchor. A semantic query reporting zero on the first two is not free; read
     *  `semanticCalls`, and `ms` for whatever no counter names. */
    cost: {
        ms: number;
        apiCalls: number;
        llmCalls: number;
        semanticCalls: number;
    };
    /** Per-producer observation times: read during this query, or served from the TTL cache
     *  and when the source was last actually read. Absent when no producer ran. */
    freshness?: Array<Record<string, unknown>>;
    /** Present only when something was served warm. A cached figure describes its source as of
     *  `observedAt`. That may not be the current moment. */
    freshnessNote?: string;
    /** Present only when the rows are a materialised view's own snapshot, read by name: when the
     *  world took it (`takenAt`), the moment its data describes (`asOf`, which is earlier when a
     *  source was itself served from a cache), when it expires, its size, and what was read to make
     *  it — each source by realm and producer name, never by address. `definitionChanged` says the
     *  view has been redefined since, so the rows are of an older definition. Absent on every
     *  answer that ran: its `freshness` is all there is to say of it. */
    snapshot?: {
        takenAt: string;
        asOf: string;
        expiresAt: string;
        rows: number;
        nodes: number;
        relationships: number;
        sources: Array<{
            realm?: string;
            producer: string;
            read: string;
            observedAt: string;
            keys: number;
        }>;
        statement: string;
        definitionChanged: boolean;
        tookMs: number;
        modelCalls: number;
        notes: Array<{
            code: string;
            count: number;
        }>;
    };
    /** What this result measures, so a bare number is not reported as a fact about the outside
     *  world when it is a count over the user's own records. Model-facing ops set it.
     *  `cypher.query` does not set it. `cypher.query` returns typed rows. */
    note?: string;
    /** Connected gateway namespaces a graph miss did not read. Present only when no integration
     *  producer was read live or from cache: they may answer through a direct read operation.
     *  Not a claim that every operation in a namespace lacks a graph route. */
    unqueriedConnectedNamespaces?: string[];
    /** The engine's diagnosis of why a result is empty, in words. Absent unless `rows` is empty. */
    hint?: string;
    /** Why there is no clean answer, as a code to branch on (e.g. `FETCHED_NOT_MATCHED`,
     *  `PARTIAL_NOT_MATCHED`, `UNBOUNDED`). Present on an empty result that is not a plain "matched
     *  nothing", and alongside rows when a source failed (`INTERNAL_ERROR`), a filter was not sent
     *  to the source (`UNPUSHED_FILTER`) or the read was too broad (`UNBOUNDED`). When it is set,
     *  the rows are not a clean answer and an empty result does not mean the data is absent.
     *  `FETCHED_NOT_MATCHED` only when the engine showed the records it read could not match; every
     *  read complete and nothing matched is a genuine zero, with no reason. */
    reason?: string;
    /** Why an empty result is empty, as a code, when the engine knows. `SOURCE_ANSWERED_EMPTY`: a
     *  step the query requires was read from its source, which answered with nothing, so the empty
     *  is the answer even though other records were fetched. `FILTERED_OUT`: a step the query
     *  requires was read whole and returned records, none of which matched the query's filter.
     *  Absent unless `rows` is empty. */
    emptyCause?: string;
    /** The Cypher the host generated from a natural-language question. `cypher.query` does not
     *  set it: the caller supplied the query, and its preflight-scoped form carries the scope
     *  predicate, which is withheld. Always absent on this op. */
    cypher?: string;
    /** Each column mapped to the expression that computed it, e.g. `{ total: "sum(b.amount)" }`.
     *  A column name is the query's label for a value, not evidence of what it is. Absent when no
     *  column has a source the host can vouch for. */
    columnSources?: Record<string, string>;
    /** The data sources this read could not read, each as `{ producer, operation, failure }`. `failure`
     *  is `HTTP <status>` where the source answered with one, otherwise `TIMEOUT`, `GATEWAY`,
     *  `CONNECTION`, `RATE_LIMITED`, `CONFLICT`, `PERMANENT`, `AUTH_EXPIRED`, `UNREADABLE_ANSWER`,
     *  `ARGUMENT_REFUSED` or `FILTER_REFUSED`. Absent when every source answered. */
    unavailableSources?: Array<Record<string, string>>;
    /** Records the producers returned before query-side filtering, cache-served ones included.
     *  With empty `rows`, a positive count means records arrived and none matched: not absence. */
    fetchedRecords?: number;
    /** Graph nodes made available to the query from those records. */
    materializedNodes?: number;
    /** Present only when the read was incomplete (a capped fetch, a truncated page, a partial
     *  source): one ready-made line such as `Incomplete: based on the first 100 rows, more exist`
     *  that qualifies every row and figure. All rows and totals are kept; show this line with them. */
    incomplete?: string;
    /** Present only when the rows returned reached the query's own final LIMIT: the query stopped
     *  because it was told to, so more rows may qualify and these are not known to be all of them.
     *  Count with `count()`, or raise or drop the LIMIT, before calling them complete. */
    limitReached?: number;
    /** Present only when the final LIMIT stopped inside a run of rows equal on the ORDER BY: says
     *  which rows share the last row's value, which more rows past the LIMIT may share. Count them
     *  before choosing among them, or raise the LIMIT. */
    limitTie?: string;
    /** Present only on a record card: the rows support the lookup but do not answer its
     *  original filter. */
    answerBoundary?: {
        kind: "SUPPORTING_CONTEXT_ONLY";
        unresolvedQuestion?: string;
    };
    /** What the models behind a natural-language ask were shown: the schema groups resolved for
     *  it and each prompt's size. `cypher.query` runs no model to write its query, so it never
     *  sets it. Always absent on this op. */
    exposure?: {
        resolvedBy: string;
        groups: string[];
        indexed: string[];
        spineOnly: boolean;
        generationPromptChars?: number;
        viewSelectPromptChars?: number;
        viewsOffered?: number;
        viewsInWorld?: number;
        matched?: Record<string, string[]>;
    };
}
/**
 * The `cypher` gateway slice: a read through the virtual-cypher path (per-user scoped, with
 * on-demand virtual joins materializing). Returned node columns carry their type under
 * `__type`, so the rows feed [hydrateByType] directly.
 *
 * The argument is named `cypher`. It is not named `query`. Two realm fixtures used `query`
 * and no test failed, because every test that reaches this op stubs it.
 */
export interface CypherGateway {
    cypher: {
        query(args: {
            cypher: string;
        }): Promise<CypherQueryResult>;
    };
}
/**
 * The `channel` gateway slice a captured realm handler publishes through, onto one of its own
 * sources the owner approved. Every field is required and no other field is accepted.
 *
 * A receipt means the event is durable in the channel journal. Publishing again with the same
 * `eventId` (or `batchId`) returns the same receipt with `replayed: true`, so keep those ids and
 * `occurredAt` stable when retrying. Any refusal, including a batch whose `expectedPosition` is
 * stale, comes back as a plain refusal: read `position` again before retrying a batch.
 *
 * Not part of [HostGateway]: only a captured realm's handlers can reach these calls.
 */
export interface ChannelGateway {
    channel: {
        publish(args: {
            source: string;
            eventId: string;
            streamId: string;
            occurredAt: string;
            payload: Record<string, unknown>;
        }): Promise<{
            receiptId: string;
            offset: number;
            replayed: boolean;
        }>;
        position(args: {
            source: string;
        }): Promise<{
            position: string | null;
        }>;
        publishBatch(args: {
            source: string;
            batchId: string;
            expectedPosition: string | null;
            nextPosition: string;
            events: Array<{
                eventId: string;
                streamId: string;
                occurredAt: string;
                payload: Record<string, unknown>;
            }>;
        }): Promise<{
            receiptId: string;
            offsets: number[];
            replayed: boolean;
        }>;
    };
}
/**
 * The universal host ops present in EVERY world, whatever realms are installed. The
 * generated `.embabel/gateway.d.ts` intersects this into each realm's `GatewayContext`,
 * so a handler or
 * an [Entity] verb reaches `gateway.sql` / `gateway.cypher` with no local cast. Grows
 * as more host ops are exposed (kg, ai, …).
 */
export interface HostGateway extends SqlGateway, CypherGateway {
}
//# sourceMappingURL=types.d.ts.map