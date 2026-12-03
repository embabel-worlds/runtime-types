/**
 * The shape decorators (#3424) through the REAL `embabel-build-manifest`: what a field's type, its
 * JSDoc, `@Property({ validation })` and `@Node({ projected: true })` put into `dist/manifest.json`.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "../src/build-manifest.ts");
const TSC = join(HERE, "../node_modules/.bin/tsc");

type Manifest = { generatedAt: string; types?: Record<string, any>[] };

function build(fixture: string): Manifest {
  execFileSync("node", [CLI], { cwd: fixture, stdio: "pipe" });
  return JSON.parse(readFileSync(join(fixture, "dist/manifest.json"), "utf8"));
}

const SHAPES = join(HERE, "fixtures/realm-shapes-ts");
const shapes = build(SHAPES);
const byName = Object.fromEntries((shapes.types ?? []).map((t) => [t.name, t]));
const message = byName.SupportMessage;

test("an array field is the YAML's cardinality LIST, and a scalar says nothing", () => {
  assert.equal(message.properties.tags.cardinality, "LIST");
  assert.equal(message.properties.body.cardinality, undefined);
  assert.equal(byName.Issue.properties.products.cardinality, "LIST", "optional arrays too");
});

test("a string-literal union is the YAML's closed values set, written out in source order", () => {
  assert.deepEqual(message.properties.channel.values, ["email", "chat", "phone"]);
  assert.deepEqual(byName.Issue.properties.severity.values, ["low", "medium", "high"], "through a type alias");
  assert.deepEqual(message.properties.escalations.values, ["first", "second"]);
  assert.equal(message.properties.escalations.cardinality, "LIST", "an array of a closed set is both");
  assert.equal(message.properties.body.values, undefined);
});

test("@Property({ validation }) is lifted whole, in the YAML's rule shape", () => {
  assert.deepEqual(message.properties.priority.validation, [{ rule: "range", min: 1, max: 5 }]);
  assert.deepEqual(message.properties.ticket.validation, [
    "nonEmpty", { rule: "regex", pattern: "^T-[0-9]+$" }, { rule: "maxLength", value: 12 },
  ]);
});

test("a field's JSDoc is its description, and @Property's description wins when both are written", () => {
  assert.equal(message.properties.body.description, "The message as the customer wrote it.");
  assert.equal(message.properties.ticket.description, "The help-desk ticket reference.");
});

test("a class's JSDoc is its description, and @Node's description wins when both are written", () => {
  assert.equal(byName.Competitor.spec.description, "A rival product the customer names.");
  assert.equal(byName.SupportMessage.spec.description, "A support message the customer sent.");
});

test("a class pasted from an inline `types:` block keeps the description its JSDoc gives it", () => {
  /* The issue's example, verbatim: the inline reader takes this comment as the description, so the build must too. */
  const built = build(scratchRealm({ "dogs.ts": `
import { Entity } from "@embabel/runtime-types";
import { Node } from "@embabel/runtime-types/decorators";

/** A particular dog the text mentions. Not dogs in general. */
@Node({ projected: true })
export class Dog extends Entity {
  /** What the text calls it. */
  declare name: string;
}

export class Plain extends Entity {
  declare name: string;
}
` }));
  const types = Object.fromEntries((built.types ?? []).map((t) => [t.name, t]));
  assert.deepEqual(types.Dog.spec, { projected: true, description: "A particular dog the text mentions. Not dogs in general." });
  assert.equal(types.Plain.spec, undefined, "no comment and no @Node: still no spec");
});

test("@Node({ projected: true }) is carried in the spec, with its edges as the YAML's relationships", () => {
  const issue = byName.Issue;
  assert.equal(issue.spec.projected, true);
  assert.deepEqual(issue.relationships, {
    RAISED_IN: { to: "SupportMessage", many: false, description: "The message that raised it." },
    COMPARED_WITH: { to: "Competitor", many: true, description: "Rivals the customer compares it with." },
  });
  assert.deepEqual(byName.Competitor.relationships, {
    NAMES: { from: "SupportMessage", many: true, description: "Named in the message." },
  });
});

test("a projected type's edges are never transposed into joins on the other end", () => {
  for (const type of shapes.types ?? []) assert.equal(type.virtualJoins, undefined, type.name);
  assert.equal(byName.SupportMessage.relationships, undefined);
});

test("relationship fields are edges, not data properties", () => {
  assert.equal(byName.Issue.fields.raisedIn, undefined);
  assert.equal(byName.Issue.properties.raisedIn, undefined);
});

/*
 * A realm in a scratch directory, so a build here never races another test file building the same
 * fixture in place — node runs test files in parallel.
 */
function scratchRealm(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "shapes-"));
  mkdirSync(join(dir, "src/api"), { recursive: true });
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, "src/api", name), source);
  writeFileSync(
    join(dir, "tsconfig.json"),
    readFileSync(join(SHAPES, "tsconfig.json"), "utf8").replaceAll("../../../src/", `${join(HERE, "../src")}/`),
  );
  return dir;
}

function buildSource(source: string): { status: number | null; stderr: string } {
  const run = spawnSync("node", [CLI], { cwd: scratchRealm({ "x.ts": source }), encoding: "utf8" });
  return { status: run.status, stderr: run.stderr };
}

const HEADER = `
import { Entity } from "@embabel/runtime-types";
import { Node, Relationship } from "@embabel/runtime-types/decorators";
@Node({}) export class Doc extends Entity { declare key: string; }
`;

test("a projected edge that names a producer is refused by the build, against the field", () => {
  const { status, stderr } = buildSource(`${HEADER}
@Node({ projected: true, description: "d" })
export class Tag extends Entity {
  @Relationship({ type: "ON", producer: "p", keyField: "k", recordKeyField: "r" }) declare on: Doc;
}`);
  assert.equal(status, 1);
  assert.match(stderr, /Tag\.on: .*drop producer, keyField, recordKeyField/);
});

test("a stored type's edge with no producer is refused, naming projected as the way out", () => {
  const { status, stderr } = buildSource(`${HEADER}
@Node({}) export class Tag extends Entity { @Relationship({ type: "ON" }) declare on: Doc; }`);
  assert.equal(status, 1);
  assert.match(stderr, /Tag\.on: .*names a producer.*projected: true/);
});

test("an outgoing projected edge's many is its arity, so writing it is refused", () => {
  const { status, stderr } = buildSource(`${HEADER}
@Node({ projected: true, description: "d" })
export class Tag extends Entity { @Relationship({ type: "ON", many: false }) declare on: Doc[]; }`);
  assert.equal(status, 1);
  assert.match(stderr, /Tag\.on: an OUTGOING edge's many is the field's arity/);
});

test("the compiler checks the new decorator arguments", () => {
  /* The fixture compiles, and each wrong argument below is a compile error, not a load-time one. */
  const ok = spawnSync(TSC, ["-p", join(SHAPES, "tsconfig.json"), "--noEmit"], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stdout);
  const dir = mkdtempSync(join(tmpdir(), "shapes-tsc-"));
  writeFileSync(join(dir, "bad.ts"), `
import { Property, Relationship } from "${join(HERE, "../src/decorators.ts")}";
export class Bad {
  // @ts-expect-error a range takes min and max, not value
  @Property({ validation: [{ rule: "range", value: 3 }] }) declare a: number;
  // @ts-expect-error not a rule
  @Property({ validation: ["nonBlank"] }) declare b: string;
  // @ts-expect-error a producer without its keys is neither a stored nor a projected edge
  @Relationship({ type: "X", producer: "p" }) declare c: string;
}`);
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      target: "ES2022", module: "ESNext", moduleResolution: "bundler", strict: true,
      experimentalDecorators: true, skipLibCheck: true, noEmit: true, allowImportingTsExtensions: true,
    },
    files: ["bad.ts"],
  }));
  const bad = spawnSync(TSC, ["-p", join(dir, "tsconfig.json")], { encoding: "utf8" });
  assert.equal(bad.status, 0, `every @ts-expect-error must be an error, and nothing else: ${bad.stdout}`);
});
