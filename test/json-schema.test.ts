/**
 * The schemas a handler's types become, one TypeScript shape per test. Each asserts what the host
 * receives on the wire, because the host refuses a call whose input or output its schema does not
 * admit, and refuses outright a schema that names a type JSON Schema does not have.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Project } from "ts-morph";
import { typeToSchema, type Schema } from "../src/json-schema.ts";
import { DeclarationError } from "../src/type-shapes.ts";

const project = new Project({
  useInMemoryFileSystem: true,
  compilerOptions: { strict: true, lib: ["lib.es2022.d.ts"] },
});
let n = 0;

/** The schema for `T`, declared as `type T = <source>` after any [preamble]. */
function schemaOf(source: string, preamble = ""): Schema {
  const file = project.createSourceFile(`case${n++}.ts`, `${preamble}\nexport type T = ${source};`);
  return typeToSchema(file.getTypeAliasOrThrow("T").getType());
}

/** Every `type` the schema names, at any depth. */
function typesIn(schema: unknown): string[] {
  if (!schema || typeof schema !== "object") return [];
  return Object.entries(schema).flatMap(([k, v]) => (k === "type" ? [v as string].flat() : typesIn(v)));
}

test("a nullable string admits null", () => {
  assert.deepEqual(schemaOf("string | null"), { type: ["string", "null"] });
});

test("a nullable object admits null", () => {
  // `properties` and `required` constrain objects only, so null passes them.
  assert.deepEqual(schemaOf("{ a: number } | null"), {
    type: ["object", "null"],
    properties: { a: { type: "number" } },
    required: ["a"],
  });
});

test("a nullable property admits null and is not required", () => {
  assert.deepEqual(schemaOf("{ note: string | null; n: number }"), {
    type: "object",
    properties: { note: { type: ["string", "null"] }, n: { type: "number" } },
    required: ["n"],
  });
});

test("boolean is boolean", () => {
  assert.deepEqual(schemaOf("boolean"), { type: "boolean" });
});

test("an optional boolean property is a boolean, and not required", () => {
  assert.deepEqual(schemaOf("{ applying?: boolean }"), {
    type: "object",
    properties: { applying: { type: "boolean" } },
  });
});

test("true | false | undefined is boolean admitting null", () => {
  // As a return value, undefined is written as null.
  assert.deepEqual(schemaOf("true | false | undefined"), { type: ["boolean", "null"] });
});

test("a nullable boolean property admits null", () => {
  assert.deepEqual(schemaOf("{ b: boolean | null }").properties, { b: { type: ["boolean", "null"] } });
});

test("a single boolean literal is a const", () => {
  assert.deepEqual(schemaOf("true"), { type: "boolean", const: true });
  assert.deepEqual(schemaOf("{ ok: false }").properties, { ok: { type: "boolean", const: false } });
});

test("a string literal union is an enum", () => {
  assert.deepEqual(schemaOf(`"low" | "medium" | "high"`), { type: "string", enum: ["low", "medium", "high"] });
});

test("a nullable string literal union lists null in the enum", () => {
  assert.deepEqual(schemaOf(`"a" | "b" | null`), { type: ["string", "null"], enum: ["a", "b", null] });
});

test("an optional string literal property is an enum, not required", () => {
  assert.deepEqual(schemaOf(`{ side?: "white" | "black" }`), {
    type: "object",
    properties: { side: { type: "string", enum: ["white", "black"] } },
  });
});

test("a number literal union is an enum", () => {
  assert.deepEqual(schemaOf("1 | 2 | 3"), { type: "number", enum: [1, 2, 3] });
});

test("a long string literal union stays a closed set", () => {
  const members = Array.from({ length: 30 }, (_, i) => `"member-number-${i}"`);
  const schema = schemaOf(members.join(" | "));
  assert.equal(schema.type, "string");
  assert.equal((schema.enum as string[]).length, 30);
});

test("a string enum is an enum of its values", () => {
  assert.deepEqual(schemaOf("Colour", `enum Colour { Red = "red", Blue = "blue" }`), {
    type: "string",
    enum: ["red", "blue"],
  });
});

test("mixed primitives share one type list", () => {
  assert.deepEqual(schemaOf("string | number"), { type: ["string", "number"] });
  assert.deepEqual(schemaOf("string | number | undefined"), { type: ["string", "number", "null"] });
});

test("literals beside another primitive are an anyOf", () => {
  assert.deepEqual(schemaOf(`"auto" | number`), {
    anyOf: [{ type: "number" }, { type: "string", const: "auto" }],
  });
});

test("a union of objects is anyOf, since overlapping shapes both match", () => {
  const schema = schemaOf("{ a?: string } | { b?: string }");
  assert.ok(Array.isArray(schema.anyOf));
  assert.equal(schema.oneOf, undefined);
});

test("an optional property is not required; undefined is never a type", () => {
  const schema = schemaOf("{ x?: string; y: string | undefined; z: string }");
  assert.deepEqual(schema, {
    type: "object",
    properties: { x: { type: "string" }, y: { type: "string" }, z: { type: "string" } },
    required: ["z"],
  });
});

test("undefined and void are null on the wire", () => {
  assert.deepEqual(schemaOf("undefined"), { type: "null" });
  assert.deepEqual(schemaOf("void"), { type: "null" });
});

test("function and symbol properties are left out, as JSON.stringify leaves them out", () => {
  assert.deepEqual(schemaOf("{ name: string; run: () => void; tag: symbol; maybe?: () => void }"), {
    type: "object",
    properties: { name: { type: "string" } },
    required: ["name"],
  });
});

test("a function or symbol outside an object is null on the wire", () => {
  assert.deepEqual(schemaOf("() => void"), { type: "null" });
  assert.deepEqual(schemaOf("symbol"), { type: "null" });
  assert.deepEqual(schemaOf("(() => void)[]"), { type: "array", items: { type: "null" } });
});

test("bigint is refused at build, since JSON.stringify throws on it", () => {
  assert.throws(() => schemaOf("bigint"), DeclarationError);
  assert.throws(() => schemaOf("{ n: bigint }"), DeclarationError);
  assert.throws(() => schemaOf("string | bigint"), DeclarationError);
  assert.throws(() => schemaOf("10n"), DeclarationError);
});

test("a Date is its ISO string", () => {
  assert.deepEqual(schemaOf("{ at: Date }").properties, { at: { type: "string" } });
});

test("arrays, readonly arrays and tuples are arrays of their elements", () => {
  assert.deepEqual(schemaOf("(string | null)[]"), { type: "array", items: { type: ["string", "null"] } });
  assert.deepEqual(schemaOf("readonly number[]"), { type: "array", items: { type: "number" } });
  assert.deepEqual(schemaOf("[string, number]"), {
    type: "array",
    items: { type: ["string", "number"] },
    maxItems: 2,
  });
});

test("a string index signature is additionalProperties", () => {
  assert.deepEqual(schemaOf("Record<string, number>"), {
    type: "object",
    properties: {},
    additionalProperties: { type: "number" },
  });
});

test("a self-referencing type terminates", () => {
  const schema = schemaOf("Node", "interface Node { name: string; children: Node[] }");
  assert.equal(schema.type, "object");
});

test("any and unknown admit anything", () => {
  assert.deepEqual(schemaOf("any"), {});
  assert.deepEqual(schemaOf("unknown"), {});
});

test("no shape names a type outside JSON Schema", () => {
  const allowed = new Set(["null", "boolean", "object", "array", "number", "integer", "string"]);
  const shapes = [
    "{ a?: boolean; b: boolean | null; c?: true; d: string | null; e?: 'x' | 'y' | null }",
    "(boolean | undefined)[]",
    "{ f: () => void; s?: symbol; u: undefined; v: void }",
    "Array<{ ok?: boolean; at?: Date | null }>",
  ];
  for (const shape of shapes) {
    const types = typesIn(schemaOf(shape));
    assert.deepEqual(types.filter((t) => !allowed.has(t)), [], shape);
  }
});
