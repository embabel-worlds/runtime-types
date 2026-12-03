/**
 * What a declared type's SHAPE says that the YAML writes as keys — read off the TypeScript, so an
 * author writes it once, in the language, and the compiler checks it.
 *
 *   TypeScript                          YAML property / relationship
 *   ----------------------------------  ---------------------------------------
 *   tags: string[]                      cardinality: LIST
 *   size: "small" | "large"             values: [small, large]
 *   /** The display title. *\/            description: The display title.
 *   /** A dog. *\/ class Dog              spec.description: A dog.
 *   @Relationship({ type }) x: T[]      relationships: { TYPE: { to: T, many: true } }
 *
 * Everything lands in keys the manifest ALREADY carries an open map for (`properties.<field>`), or
 * in a type marked `projected`, so a host that predates these keys either ignores them or refuses
 * the projected type — it never misreads one.
 *
 * Closed sets are written into the manifest as their members, in source order. The host never
 * parses type text: `"a" | "b"` in `fields` stays the record of what was written, not the contract.
 */
import { type ClassDeclaration, type JSDoc, type PropertyDeclaration } from "ts-morph";
/** A declaration the host would refuse, or misread, caught where the author can still fix it. */
export declare class DeclarationError extends Error {
}
/**
 * A class's spec: `@Node({...})` merged over its JSDoc, so a written `description` beats the
 * comment, as it does for a field. The inline `types:` reader for `ai.fromText` reads the comment
 * the same way, and a class pasted from there into a realm must not lose its description — a
 * projected type without one is refused.
 */
export declare function classSpec(cls: ClassDeclaration, node: Record<string, unknown> | null): Record<string, unknown> | null;
/**
 * The YAML-shaped keys a `declare`d field's own type and doc comment imply. `@Property({...})` is
 * merged OVER these by the caller, so a written `description` beats the JSDoc.
 */
export declare function fieldShape(prop: PropertyDeclaration): Record<string, unknown>;
/**
 * One `@Relationship` field of a `projected` type, as the YAML's `relationships:` entry. Nothing
 * fetches a projected edge, so a producer or key here is a declaration the host would refuse as a
 * join on a projected type — refused now instead, against the field.
 */
export declare function projectedRelationship(owner: string, prop: PropertyDeclaration, edge: Record<string, unknown>): [string, Record<string, unknown>];
/** The other end of an edge field, and whether there may be many: `Movie` or `Movie[]`. */
export declare function edgeTarget(prop: PropertyDeclaration): {
    target: string;
    many: boolean;
};
/** First non-empty paragraph of the first JSDoc block, on one line. */
export declare function jsDocText(docs: JSDoc[]): string;
//# sourceMappingURL=type-shapes.d.ts.map