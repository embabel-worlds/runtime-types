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
import { ts } from "ts-morph";
import { DeclarationError } from "./type-shapes.js";
/** TypeScript's `ObjectFlags.Optional` on a property symbol: the `?` in `x?: T`. */
const OPTIONAL_PROPERTY = 16777216;
/**
 * Past this many characters of type text an object is taken as opaque rather than walked. It is a
 * bound on manifest size for vendor SDK shapes, so it applies to objects only — a long union of
 * string literals is still a closed set and is written out as one.
 */
const OPAQUE_OBJECT_TEXT = 240;
export function typeToSchema(t, seen = new Set()) {
    if (t.isAny() || t.isUnknown())
        return {};
    if (isBigInt(t)) {
        throw new DeclarationError(`'${t.getText()}' cannot cross the wire: JSON.stringify throws on a bigint — send it as a string or a number`);
    }
    // Undefined, void, a function and a symbol all reach the host as null wherever they are not
    // an object property (which is dropped instead, in [objectSchema]).
    if (t.isNull() || t.isUndefined() || t.isVoid() || unrepresentable(t))
        return { type: "null" };
    if (t.isString())
        return { type: "string" };
    if (t.isNumber())
        return { type: "number" };
    if (t.isBoolean())
        return { type: "boolean" };
    if (t.isLiteral()) {
        const value = literalValue(t);
        return { type: typeof value, const: value };
    }
    const text = t.getText();
    if (seen.has(text))
        return t.isUnion() ? {} : { type: "object", additionalProperties: true };
    const inner = new Set(seen).add(text);
    if (t.isUnion())
        return unionSchema(t.getUnionTypes(), inner);
    if (t.isArray() || t.isReadonlyArray()) {
        const item = t.getTypeArguments()[0];
        return { type: "array", items: item ? typeToSchema(item, inner) : {} };
    }
    if (t.isTuple()) {
        const elements = t.getTupleElements();
        return {
            type: "array",
            items: elements.length ? unionSchema(elements, inner) : {},
            maxItems: elements.length,
        };
    }
    if (t.getSymbol()?.getName() === "Date")
        return { type: "string" };
    if (t.isObject()) {
        if (text.length > OPAQUE_OBJECT_TEXT)
            return { type: "object", additionalProperties: true };
        return objectSchema(t, inner);
    }
    return {};
}
/**
 * Null and undefined members make the schema admit null; the rest are grouped so the common
 * shapes stay flat: `true | false` is `boolean`, literals of one primitive are an `enum`, and plain
 * primitives share one `type` array. Anything else is an `anyOf` of its members.
 */
function unionSchema(members, seen) {
    let nullable = false;
    let sawTrue = false;
    let sawFalse = false;
    const literals = new Map();
    const branches = [];
    for (const m of members) {
        if (isBigInt(m)) {
            typeToSchema(m, seen); // refuses, with the reason
        }
        else if (m.isNull() || m.isUndefined() || m.isVoid() || unrepresentable(m)) {
            nullable = true;
        }
        else if (m.isBooleanLiteral()) {
            if (m.getText() === "true")
                sawTrue = true;
            else
                sawFalse = true;
        }
        else if (m.isLiteral()) {
            const value = literalValue(m);
            const kind = typeof value;
            literals.set(kind, [...(literals.get(kind) ?? []), value]);
        }
        else {
            branches.push(typeToSchema(m, seen));
        }
    }
    if (sawTrue && sawFalse)
        branches.push({ type: "boolean" });
    else if (sawTrue || sawFalse)
        branches.push({ type: "boolean", const: sawTrue });
    for (const [kind, values] of literals) {
        branches.push(values.length === 1 ? { type: kind, const: values[0] } : { type: kind, enum: values });
    }
    if (branches.length === 0)
        return { type: "null" };
    if (branches.length === 1)
        return nullable ? admitNull(branches[0]) : branches[0];
    // Every branch a bare `{ type: X }`: one schema with a type list says the same, flatter.
    if (branches.every((b) => Object.keys(b).length === 1 && typeof b.type === "string")) {
        const types = [...new Set(branches.map((b) => b.type))];
        if (nullable)
            types.push("null");
        return { type: types.length === 1 ? types[0] : types };
    }
    return { anyOf: nullable ? [...branches, { type: "null" }] : branches };
}
/** [schema], also admitting null. An `enum` or `const` has to list null itself, or it refuses it. */
function admitNull(schema) {
    const { type, enum: values, const: constant, ...rest } = schema;
    if (typeof type !== "string")
        return { anyOf: [schema, { type: "null" }] };
    const out = { type: [type, "null"], ...rest };
    if (values)
        out.enum = [...values, null];
    if (constant !== undefined)
        out.enum = [constant, null];
    return out;
}
/**
 * An object's properties. A key whose value is undefined, a function or a symbol is not written by
 * JSON.stringify, so an optional property and a `T | undefined` one are not required, and a
 * function- or symbol-valued one is not in the schema at all. A nullable property is not required
 * either: the generator has always read `x: T | null` that way, and making it required now would
 * refuse callers that leave such an argument out.
 */
function objectSchema(t, seen) {
    const properties = {};
    const required = [];
    for (const prop of t.getProperties()) {
        const decl = prop.getDeclarations()[0];
        const propType = decl ? prop.getTypeAtLocation(decl) : prop.getDeclaredType();
        if (unrepresentable(propType))
            continue;
        const members = propType.isUnion() ? propType.getUnionTypes() : [propType];
        const kept = members.filter((m) => !m.isUndefined() && !unrepresentable(m));
        if (kept.length === 0)
            continue;
        const optional = (prop.getFlags() & OPTIONAL_PROPERTY) !== 0 || kept.length < members.length;
        properties[prop.getName()] =
            kept.length === members.length ? typeToSchema(propType, seen)
                : kept.length === 1 ? typeToSchema(kept[0], seen)
                    : unionSchema(kept, seen);
        if (!optional && !kept.some((m) => m.isNull()))
            required.push(prop.getName());
    }
    const schema = { type: "object", properties };
    if (required.length > 0)
        schema.required = required;
    // `Record<string, unknown>` says nothing JSON Schema does not already assume.
    const index = t.getStringIndexType();
    const values = index ? typeToSchema(index, seen) : {};
    if (Object.keys(values).length > 0)
        schema.additionalProperties = values;
    return schema;
}
/** A function or a symbol: JSON.stringify drops it from an object and writes null in its place elsewhere. */
function unrepresentable(t) {
    if ((t.getFlags() & (ts.TypeFlags.ESSymbol | ts.TypeFlags.UniqueESSymbol)) !== 0)
        return true;
    return t.getCallSignatures().length > 0 && t.getProperties().length === 0;
}
function isBigInt(t) {
    return (t.getFlags() & (ts.TypeFlags.BigInt | ts.TypeFlags.BigIntLiteral)) !== 0;
}
/** A literal's JS value. A boolean literal carries none in the compiler, so it is read from its text. */
function literalValue(t) {
    if (t.isBooleanLiteral())
        return t.getText() === "true";
    return t.getLiteralValue();
}
//# sourceMappingURL=json-schema.js.map