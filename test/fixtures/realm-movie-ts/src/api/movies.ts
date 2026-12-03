/**
 * PROTOTYPE — a movie realm's YAML types (`types/movies.yml`), authored in TypeScript.
 *
 * Same facts, one language, and a compiler that checks the cross-references. The vocabulary
 * is deliberately Spring Data Neo4j's — `@Node`, `@Id`, `@Property`, `@Relationship` — so a
 * realm author who has mapped an object model before does not have to learn new words, and
 * because the host already speaks that dialect on the JVM side via Drivine's
 * `@NodeFragment(labels = [...])`.
 *
 * The decorators never run. `embabel-build-manifest` reads them off the AST and lifts them
 * into `dist/manifest.json`, which stays the host's contract.
 */
import { Entity } from "@embabel/runtime-types";
// Build-time metadata, read off the AST and stripped before anything runs. The separate
// import path is the boundary: nothing here survives into the running realm.
import {
  Id, Node, Population, Property, Relationship, Retrieval,
} from "@embabel/runtime-types/decorators";

/**
 * A film, keyed by IMDb id. The canonical metadata record the assistant references when
 * discussing a movie; created on first OMDb lookup and re-used for every subsequent rating,
 * recommendation, or recall.
 */
@Node({
  // Shared reference metadata, NOT user-owned. A film isn't "owned" by a user — the user's
  // relationship to it is the rating. Without this, Movie falls to the framework default
  // and every film wrongly gets (Movie)-[:OWNED_BY]->(User), double-anchoring it alongside
  // the rating. `false` makes MovieRating the sole bridge.
  userAnchor: false,
})
// When the LLM looks a film up via OMDb, auto-bind the result as a Movie in working state
// so it is in scope for follow-ups. fieldMap maps OMDb's casing onto our own field names.
@Retrieval({
  operation: "omdb.getMovie",
  nameFrom: "title",
  fieldMap: {
    imdbId: "imdbID", title: "Title", year: "Year", genre: "Genre", country: "Country",
    director: "Director", runtimeMinutes: "Runtime", plot: "Plot",
    imdbRating: "imdbRating", imdbVotes: "imdbVotes", poster: "Poster",
  },
})
export class Movie extends Entity {
  /** IMDb id, e.g. 'tt0110912'. The store MERGEs on it, so one film is one node. */
  @Id() declare imdbId: string;

  /** Display title, e.g. 'Pulp Fiction'. */
  declare title: string;

  /** Release year. `int` so queries can range and order on it; OMDb's string is coerced. */
  @Property({ type: "int" }) declare year: number;

  /** Comma-separated genres as returned by OMDb, e.g. 'Crime, Drama'. */
  declare genre: string;

  /** Comma-separated production countries. Use CONTAINS to filter — a film can list several. */
  declare country: string;

  /** Primary director(s) as returned by OMDb. */
  declare director: string;

  /** Runtime in minutes. OMDb returns 'NNN min'; the host coerces it to the number. */
  @Property({ type: "int" }) declare runtimeMinutes: number;

  /** One-paragraph plot summary from OMDb. */
  declare plot: string;

  /** IMDb rating 0–10. OMDb returns a string; declared number so ORDER BY works. */
  @Property({ type: "number" }) declare imdbRating: number;

  /** Number of IMDb votes — a popularity proxy. OMDb digit-groups it; coerced to int. */
  @Property({ type: "int" }) declare imdbVotes: number;

  /** URL of the film's poster from OMDb, or 'N/A' when it has none. */
  declare poster: string;

  /** Fresh OMDb metadata for this film. */
  async details(args: Record<string, never>): Promise<unknown> {
    return (this.gateway.omdb as { getMovie(a: unknown): Promise<unknown> }).getMovie({
      imdbId: this.imdbId,
    });
  }
}

/**
 * The user's score for a Movie — the sole bridge between a user and a film:
 * `(User)-[:RATED]->(MovieRating)-[:OF]->(Movie)`.
 */
@Node({})
export class MovieRating extends Entity {
  /** The rated film's IMDb id — the key the OF traversal joins on. */
  @Id() declare imdbId: string;

  /** The film's title, kept here so SIMILAR_TO can anchor without a fetch. */
  declare title: string;

  /** 1–10. A low score is a negative signal, not a "more like this". */
  @Property({ type: "int" }) declare rating: number;

  /**
   * The film this rating is OF. A rating stores only imdbId + title, so reaching the full
   * metadata means traversing here — which makes the documented spine a real, traversable
   * path rather than a comment.
   */
  @Relationship({
    type: "OF", producer: "movieByImdbId", keyField: "imdbId", recordKeyField: "imdbId",
    description: "The film a rating is OF — its canonical metadata, fetched by imdbId.",
  })
  declare movie: Movie;

  /**
   * Films like this one, from the assistant's own film knowledge rather than an API.
   * Anchor recommendations on films the user LOVED (rating >= 8) — a low-rated film is a
   * negative signal.
   */
  @Relationship({
    type: "SIMILAR_TO", producer: "similarMovies", keyField: "title", recordKeyField: "similarTo",
    description: "Films similar to one the user rated. Anchor on films they LOVED (rating >= 8).",
  })
  declare similar: Movie[];
}

/**
 * A prose summary of the user's taste, generated from their ratings. Exists so
 * recommendations can fan out from taste AS A WHOLE rather than from any single film.
 */
@Node({ partial: true })
export class MovieTasteSummary extends Entity {
  /** The generated prose — itself the key the suggestion producer reads. */
  @Id() declare summary: string;

  /**
   * Films matching the user's OVERALL taste. The "surprise me based on everything I like"
   * list; exclude films already rated.
   */
  @Relationship({
    type: "SUGGESTS", producer: "tasteBasedPicks", keyField: "summary", recordKeyField: "fromTaste",
    description: "Films matching your OVERALL taste, generated from your taste summary.",
  })
  declare suggestions: Movie[];
}

/**
 * A critic whose reviews the user follows. POLLED rather than fetched on traversal — the
 * point is to notice a new review before anyone asks, so it cannot wait for a query.
 *
 * `partial: true` because the graph holds only what has been polled so far: counting these
 * and answering "you follow 4 critics" would be confidently wrong the moment the source has
 * a fifth.
 */
@Node({ partial: true, description: "A critic the user follows." })
@Population({
  sourceKind: "reviews",
  operation: "reviews/list-critics",
  // `{since}` is this type's watermark and `{page}` the page number, both substituted at
  // run time — so a poll resumes rather than re-reading the source every hour.
  args: { since: "{since}" },
  paging: { param: "page", sizeParam: "per_page", size: 100, maxPages: 5 },
  records: "$[*].critic",
  id: "slug",
  cadenceMinutes: 180,
})
export class Critic extends Entity {
  @Id() declare slug: string;
  declare displayName: string;

  /**
   * The reviews this critic wrote. INCOMING because the graph reads
   * `(review)-[:REVIEWED_BY]->(critic)` — the review points at its author, not the other
   * way round. Get this backwards and the traversal silently never matches.
   */
  @Relationship({
    type: "REVIEWED_BY", direction: "INCOMING", producer: "reviewsByCritic",
    keyField: "slug", recordKeyField: "criticSlug",
    description: "Reviews written by this critic.",
  })
  declare reviews: MovieReview[];
}

/** One published review of a film. */
@Node({ partial: true })
export class MovieReview extends Entity {
  @Id() declare reviewId: string;
  declare title: string;
  @Property({ type: "int" }) declare score: number;
}
