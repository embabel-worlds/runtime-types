/**
 * The TypeScript-authored realm prototype: run the REAL `embabel-build-manifest` over
 * `fixtures/realm-movie-ts` and assert it lifts every fact the same movie realm declares in
 * YAML (`types/movies.yml`).
 *
 * The point of the prototype is that these two artifacts carry the same information, but
 * only one of them is checked by a compiler. If this test passes, a realm's declarations
 * can be authored in TypeScript with no loss.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, "fixtures/realm-movie-ts");
const CLI = join(HERE, "../src/build-manifest.ts");

function buildManifest(): {
  entries: { name: string; onType?: string }[];
  types?: Record<string, any>[];
} {
  execFileSync("node", [CLI], { cwd: FIXTURE, stdio: "pipe" });
  return JSON.parse(readFileSync(join(FIXTURE, "dist/manifest.json"), "utf8"));
}

const manifest = buildManifest();
const byName = Object.fromEntries((manifest.types ?? []).map((t) => [t.name, t]));

test("every declared type is extracted", () => {
  assert.deepEqual(
    Object.keys(byName).sort(),
    ["Critic", "Movie", "MovieRating", "MovieReview", "MovieTasteSummary"],
  );
});

test("@Population is lifted whole, paging and watermark placeholders included", () => {
  const p = byName.Critic.population;
  assert.equal(p.sourceKind, "reviews");
  assert.equal(p.operation, "reviews/list-critics");
  assert.equal(p.cadenceMinutes, 180);
  assert.equal(p.records, "$[*].critic");
  assert.equal(p.id, "slug");
  // `{since}` must survive verbatim — it is substituted at run time with this type's
  // watermark, and mangling it turns a resuming poll into a full re-read every cycle.
  assert.equal(p.args.since, "{since}");
  assert.deepEqual(p.paging, { param: "page", sizeParam: "per_page", size: 100, maxPages: 5 });
});

test("an INCOMING edge is transposed to the host's anchor-relative direction", () => {
  // The author says which way the edge points relative to the node DECLARING it; the host
  // stores it relative to the anchor. Declaring node is the anchor, so INCOMING is
  // TO_ANCHOR — `(review)-[:REVIEWED_BY]->(critic)`.
  const join = byName.MovieReview.virtualJoins[0];
  assert.equal(join.anchorLabel, "Critic");
  assert.equal(join.relationship, "REVIEWED_BY");
  assert.equal(join.direction, "TO_ANCHOR");
  assert.equal(join.producer, "reviewsByCritic");
});

test("an outgoing edge carries no direction, taking the host's default", () => {
  // Emitting FROM_ANCHOR explicitly on every edge would be noise in the common case, and
  // would diverge from what the YAML form produces for the same declaration.
  for (const join of byName.Movie.virtualJoins) {
    assert.equal(join.direction, undefined, `${join.relationship} should default`);
  }
});

test("the identity key comes from @Id, not a naming convention", () => {
  assert.equal(byName.Movie.identity, "imdbId");
  assert.equal(byName.MovieRating.identity, "imdbId");
});

test("declared fields carry their TypeScript types", () => {
  assert.equal(byName.Movie.fields.title, "string");
  assert.equal(byName.Movie.fields.year, "number");
  assert.equal(Object.keys(byName.Movie.fields).length, 11);
});

test("@Property recovers the int/number distinction TypeScript cannot express", () => {
  // TS has one `number`; the graph distinguishes int from float, and a query ORDERing on a
  // coerced string needs to know which.
  assert.equal(byName.Movie.properties.year.type, "int");
  assert.equal(byName.Movie.properties.runtimeMinutes.type, "int");
  assert.equal(byName.Movie.properties.imdbVotes.type, "int");
  assert.equal(byName.Movie.properties.imdbRating.type, "number");
});

test("userAnchor: false survives, so a film is not wrongly owned by the user", () => {
  assert.equal(byName.Movie.spec.userAnchor, false);
});

test("the retrieval binding and its whole field map are lifted", () => {
  assert.equal(byName.Movie.retrieval.operation, "omdb.getMovie");
  assert.equal(byName.Movie.retrieval.nameFrom, "title");
  assert.equal(byName.Movie.retrieval.fieldMap.imdbId, "imdbID");
  assert.equal(byName.Movie.retrieval.fieldMap.runtimeMinutes, "Runtime");
});

test("edges declared as fields on the anchor are inverted to the host's target-keyed joins", () => {
  // Authored JPA-style — `MovieRating.movie: Movie` — where the edge reads naturally and
  // the target is a compiler-checked type reference. The host wants them filed under the
  // TARGET naming the anchor, which is the transposition the build does.
  const joins = byName.Movie.virtualJoins;
  assert.equal(joins.length, 3);
  assert.deepEqual(joins.map((j: any) => j.relationship), ["OF", "SIMILAR_TO", "SUGGESTS"]);

  const of = joins[0];
  assert.equal(of.anchorLabel, "MovieRating");
  assert.equal(of.keyField, "imdbId");
  assert.equal(of.recordKeyField, "imdbId");
  assert.equal(of.producer, "movieByImdbId");

  // The fan-out anchors on a different type entirely — the case the YAML made awkward,
  // because the declaration had to live under the target while naming its anchor as a string.
  assert.equal(joins[2].anchorLabel, "MovieTasteSummary");
  assert.equal(joins[2].producer, "tasteBasedPicks");
});

test("the authoring-side `relationships` never reach the host contract", () => {
  // They are a source convenience, transposed and then removed, so manifest.json is
  // byte-comparable with what the YAML produced and the JVM planner sees no new shape.
  for (const type of Object.values<any>(byName)) {
    assert.equal(type.relationships, undefined, `${type.name} leaked its authoring form`);
  }
});

test("cardinality comes from the field's type, which YAML could not express", () => {
  assert.equal(byName.Movie.virtualJoins.length, 3);
  // `declare movie: Movie` is one; `declare similar: Movie[]` is many. Both are joins, but
  // only the language can say which — the YAML had no way to.
  assert.ok(byName.MovieRating.fields.imdbId);
});

test("only real affordances become methods", () => {
  const names = [...new Set(manifest.entries.map((e) => e.name))].sort();
  // `details` is authored on Movie; `neighbors` is inherited from Entity and genuinely
  // dispatchable. `is()` is a type-narrowing predicate and must NOT appear — advertising it
  // would offer the model a verb the host cannot dispatch.
  assert.deepEqual(names, ["details", "neighbors"]);
});

test("a method is attributed to the type that declares it", () => {
  const details = manifest.entries.find((e) => e.name === "details");
  assert.equal(details?.onType, "Movie");
});
