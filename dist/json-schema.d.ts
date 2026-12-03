/**
 * A handler's TypeScript argument and return types, as the JSON Schema the host checks its calls
 * against.
 *
 * The host is not lenient about this, and should not be: it refuses a schema that uses a keyword or
 * a `type` outside its profile, and refuses a call whose input or output the schema does not admit.
 * So the schema has to say what the handler's JSON ACTUALLY looks like on the wire, which is not
 * quite what its TypeScript type says:
 *
 *   TypeScript                        on the wire (JSON.stringify)        schema
 *   --------------------------------  ----------------------------------  ---------------------------------
 *   string | null                     a string, or null                   { type: ["string", "null"] }
 *   x?: boolean  (true|false|undef.)  a boolean, or the key left out      x: { type: "boolean" }, not required
 *   "a" | "b"                         one of those strings                { type: "string", enum: [a, b] }
 *   T | undefined  (a return value)   undefined is written as null        T's schema admitting null
 *   a function or symbol property     the key is left out                 the property is omitted
 *   bigint                            JSON.stringify throws               a build error
 *   Date                              its ISO string                      { type: "string" }
 *
 * Unions become `anyOf`, never `oneOf`: TypeScript's `A | B` means at least one, and two object
 * shapes with optional fields routinely both match the same value, which `oneOf` would refuse.
 *
 * A shape this does not recognise becomes `{}` — admit anything — so the manifest is always
 * emittable and an unrecognised type costs a check, never a call.
 */
import { type Type } from "ts-morph";
export type Schema = Record<string, unknown>;
export declare function typeToSchema(t: Type, seen?: Set<string>): Schema;
//# sourceMappingURL=json-schema.d.ts.map