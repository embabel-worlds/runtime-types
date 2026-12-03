#!/usr/bin/env node
/**
 * embabel-build-manifest — generic pack-build helper.
 *
 * Walks every src/api/*.ts file in the calling pack, finds each
 * exported async function with a (ctx, args, ...) signature, converts
 * its args parameter type and its return type to JSON Schema, and
 * emits dist/manifest.json.
 *
 * The assistant's pack loader reads that manifest at workspace install
 * and registers each entry as a GatewayToolDescriptor. From there the
 * existing surface emitter wires the methods into interfaces.ts
 * alongside OpenAPI-derived methods.
 *
 * The type conversion, and why it says what the wire carries rather than
 * what the TypeScript says, is in json-schema.ts.
 *
 * Pack-agnostic: runs from the pack's root (process.cwd()). The pack
 * just lists @embabel/runtime-types as a devDependency and adds a
 * "build": "tsc && embabel-build-manifest" script.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Project,
  type Type,
  type ClassDeclaration,
  type FunctionDeclaration,
  type MethodDeclaration,
  type PropertyDeclaration,
  type SourceFile,
} from "ts-morph";
import { typeToSchema } from "./json-schema.ts";
import { classSpec, DeclarationError, edgeTarget, fieldShape, jsDocText, projectedRelationship } from "./type-shapes.ts";

const PACK_ROOT = process.cwd();
const API_DIR = join(PACK_ROOT, "src/api");
const OUT_DIR = join(PACK_ROOT, "dist");
const OUT_FILE = join(OUT_DIR, "manifest.json");
const TSCONFIG = join(PACK_ROOT, "tsconfig.json");

interface ManifestEntry {
  namespace: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  /**
   * When set, this handler is a METHOD ON A TYPE (e.g. `Movie`), callable on
   * an in-scope object as `movie.<name>(args)`, not a bare `gateway.<ns>.<name>`
   * function. Two ways to declare one:
   *  - a class `extends Entity` whose async methods are the affordances (preferred) —
   *    [className] is then set and the method runs as `new Class().<name>(args)`;
   *  - a three-parameter function `(ctx, self: <Type>, args)` — [className] is
   *    absent and the export runs as `fn(gateway, self, args)`.
   */
  onType?: string;
  /**
   * Set for class-based type methods: the exported class to instantiate before
   * calling [name] on it. Distinguishes the class dispatch (`new Class(); inst.<name>(args)`)
   * from the legacy function dispatch (`fn(gateway, self, args)`).
   */
  className?: string;
}

/**
 * A TYPE the realm declares, as opposed to one of its methods. Carries what the host
 * needs to compose behaviour onto a node: which labels this type is a specialisation of,
 * which mixin labels it carries, and the data contract each requires.
 */
interface ManifestType {
  /** The label. A class named `Watchable` declares the label `Watchable`. */
  name: string;
  /** Superclass label, when the base class is itself a declared type (not `Entity`). */
  extends?: string;
  /**
   * Labels this type also carries, from the declaration-merged interface:
   *
   * ```ts
   * export class Trust extends Organisation { … }
   * export interface Trust extends Watchable, EvidenceBearing {}
   * ```
   *
   * TypeScript merges a class and an interface of the same name, so that one line
   * type-checks `trust.watch()` with no inheritance and no runtime effect — the host
   * composes at dispatch. It is the TS handbook's own mixin pattern, with the host
   * playing `applyMixins` across realms that never coordinated.
   */
  carries?: string[];
  /**
   * The data contract: `declare`d properties, which describe what a NODE must carry to be
   * legitimately labelled this. `declare` because the value comes from the graph row, not
   * from a constructor, so nothing is emitted at runtime.
   */
  fields?: Record<string, string>;
  /** From `@Node({...})` — description, userAnchor, partial, internal — with the class's JSDoc as the description when `@Node` gives none. */
  spec?: Record<string, unknown>;
  /** The `@Id()` property name: the key the store MERGEs on. */
  identity?: string;
  /**
   * Per-property metadata in the YAML's property shape: what the field's own type and JSDoc say
   * (`cardinality`, `values`, `description`), with `@Property({...})` merged over it.
   */
  properties?: Record<string, Record<string, unknown>>;
  /** From `@Retrieval({...})` — the gateway op whose result auto-binds as this type. */
  retrieval?: Record<string, unknown>;
  /** From `@Population({...})` — how this type is filled from a source, on a schedule. */
  population?: Record<string, unknown>;
  /** How a traversal reaches instances on demand — inverted from the anchors' `@Relationship`s. */
  virtualJoins?: Record<string, unknown>[];
  /** Edges declared ON THIS TYPE; transposed into the targets' [virtualJoins], then removed. */
  edges?: Record<string, unknown>[];
  /**
   * A `projected` type's edges, keyed by relationship type in the YAML's `relationships:` shape.
   * Never transposed: nothing fetches a projected edge, so there is no join to file under the target.
   */
  relationships?: Record<string, Record<string, unknown>>;
}

/**
 * A decorator's single object-literal argument, as data. Decorators are never executed —
 * they are read here and lifted into the manifest — so the argument has to be statically
 * analysable. A computed expression returns null rather than being silently half-read.
 */
function decoratorArg(cls: ClassDeclaration | PropertyDeclaration, name: string): Record<string, unknown> | null {
  const decorator = cls.getDecorator(name);
  if (!decorator) return null;
  const [arg] = decorator.getArguments();
  if (!arg) return {};
  try {
    // JSON5-ish: the literal is TypeScript source, so evaluate it as an expression in a
    // sandbox-free way — `Function` over a returned object literal. Safe because the input
    // is the realm's own source, already trusted enough to run.
    return new Function(`return (${arg.getText()})`)() as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Every occurrence of a repeatable decorator, in source order. */
function decoratorArgs(cls: ClassDeclaration, name: string): Record<string, unknown>[] {
  return cls
    .getDecorators()
    .filter((d) => d.getName() === name)
    .map((d) => {
      const [arg] = d.getArguments();
      if (!arg) return {};
      try {
        return new Function(`return (${arg.getText()})`)() as Record<string, unknown>;
      } catch {
        return {};
      }
    });
}

interface Manifest {
  version: 1;
  generatedAt: string;
  entries: ManifestEntry[];
  types?: ManifestType[];
}

function main(): void {
  try {
    build();
  } catch (e) {
    if (!(e instanceof DeclarationError)) throw e;
    console.error(`embabel-build-manifest: ${e.message}`);
    process.exit(1);
  }
}

function build(): void {
  if (!existsSync(API_DIR)) {
    console.error(`no src/api dir at ${API_DIR}`);
    process.exit(2);
  }
  const project = new Project({ tsConfigFilePath: TSCONFIG });

  const entries: ManifestEntry[] = [];
  const types: ManifestType[] = [];
  let hasClassTypes = false;
  // Every exported Entity subclass in the realm is a declared LABEL, so a base class can
  // be recognised as a type rather than walked into and flattened away.
  const declaredLabels = new Set<string>();
  for (const file of readdirSync(API_DIR).filter((f) => f.endsWith(".ts"))) {
    for (const cls of project.getSourceFileOrThrow(join(API_DIR, file)).getClasses()) {
      const name = cls.getName();
      if (name && cls.isExported() && extendsEntity(cls)) declaredLabels.add(name);
    }
  }
  const apiFiles = readdirSync(API_DIR).filter((f) => f.endsWith(".ts"));
  for (const file of apiFiles) {
    const namespace = filenameToNamespace(file);
    const source = project.getSourceFileOrThrow(join(API_DIR, file));
    // Class-based types (preferred): `export class Movie extends Entity { ... }`.
    // Each public async method becomes a method on the type; methods inherited
    // from `Entity` (e.g. `neighbors`) come along for free.
    for (const cls of source.getClasses()) {
      if (!cls.isExported() || !extendsEntity(cls)) continue;
      const classEntries = extractClassEntries(cls, namespace, declaredLabels);
      if (classEntries.length) {
        hasClassTypes = true;
        entries.push(...classEntries);
      }
      const declared = extractType(cls, source, declaredLabels);
      if (declared) types.push(declared);
    }
    // Legacy function form: `export async function streaming(ctx, self: Movie, args)`.
    for (const decl of source.getFunctions()) {
      if (!decl.isExported() || !decl.getAsyncKeyword()) continue;
      const entry = extractEntry(decl, namespace);
      if (entry) entries.push(entry);
    }
  }
  entries.sort((a, b) =>
    a.namespace === b.namespace
      ? a.name.localeCompare(b.name)
      : a.namespace.localeCompare(b.namespace),
  );

  attachVirtualJoins(types);
  types.sort((a, b) => a.name.localeCompare(b.name));
  const manifest: Manifest = {
    version: 1,
    generatedAt: new Date().toISOString(),
    entries,
    ...(types.length ? { types } : {}),
  };
  if (!existsSync(OUT_DIR)) mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_FILE, JSON.stringify(manifest, null, 2));
  // Class methods `require("@embabel/runtime-types")` at sandbox runtime (for the
  // `Entity` base). Vendor its CommonJS build into dist/node_modules so the
  // seeded handler bundle is self-contained — node resolves the bare specifier
  // from there without a global install.
  if (hasClassTypes) vendorRuntime();
  console.log(`wrote ${OUT_FILE} (${entries.length} entr${entries.length === 1 ? "y" : "ies"})`);
}

/**
 * The TYPE a class declares: its superclass label (when the base is itself declared), the
 * labels it carries via the declaration-merged interface, and its `declare`d data contract.
 * Returns null for a class that adds none of these, so a plain type costs nothing.
 */
function extractType(
  cls: ClassDeclaration,
  source: SourceFile,
  declaredLabels: Set<string>,
): ManifestType | null {
  const name = cls.getName();
  if (!name) return null;

  const base = cls.getBaseClass()?.getName();
  const extendsLabel = base && declaredLabels.has(base) ? base : undefined;

  // `export interface Trust extends Watchable {}` merged with the class of the same name.
  const carries = source
    .getInterfaces()
    .filter((i) => i.getName() === name)
    .flatMap((i) => i.getExtends().map((e) => e.getExpression().getText()))
    .filter((label) => label !== extendsLabel);

  // `declare foo: string` — the data contract, not a constructor property.
  const fields: Record<string, string> = {};
  for (const prop of cls.getProperties()) {
    if (!prop.hasDeclareKeyword() || prop.getScope() !== "public") continue;
    // An EDGE is not a data property. Left in, `movie.availableOn: StreamingService[]`
    // would reach the introspected schema as a field, and a query generator would happily
    // write `WHERE m.availableOn = …` against something that is a traversal.
    if (prop.getDecorator("Relationship")) continue;
    const optional = prop.hasQuestionToken() ? "?" : "";
    fields[prop.getName()] = prop.getType().getNonNullableType().getText() + optional;
  }

  // Declarative metadata, lifted from decorators rather than read from types/*.yml.
  const node = decoratorArg(cls, "Node");
  const spec = classSpec(cls, node);
  const retrieval = decoratorArg(cls, "Retrieval");
  const population = decoratorArg(cls, "Population");
  // Joins whose anchor this realm does not own — `AssistantUser`, or another realm's type.
  // These arrive already target-keyed, because there is no local class to hang a field on.
  const foreignAnchored = decoratorArgs(cls, "VirtualJoin");

  const projected = spec?.projected === true;

  let identity: string | undefined;
  const properties: Record<string, Record<string, unknown>> = {};
  const edges: Record<string, unknown>[] = [];
  const relationships: Record<string, Record<string, unknown>> = {};
  for (const prop of cls.getProperties()) {
    if (prop.getDecorator("Id")) identity = prop.getName();
    // `@Property` merged over what the type says, so a written description beats the JSDoc.
    const shape = prop.getName() in fields ? fieldShape(prop) : {};
    const meta = { ...shape, ...(decoratorArg(prop, "Property") ?? {}) };
    if (Object.keys(meta).length) properties[prop.getName()] = meta;

    const edge = decoratorArg(prop, "Relationship");
    if (!edge) continue;
    if (projected) {
      const [type, declaration] = projectedRelationship(name, prop, edge);
      if (type in relationships) throw new DeclarationError(`${name}.${prop.getName()}: a second '${type}' relationship`);
      relationships[type] = declaration;
      continue;
    }
    // An edge, declared JPA-style as a field on the side that holds the key. The TARGET is
    // a real type reference and CARDINALITY is the field's arity — both of which were
    // strings, or unsayable, in the YAML.
    if (!edge.producer) {
      throw new DeclarationError(
        `${name}.${prop.getName()}: an edge of a stored type is fetched, so it names a producer — or mark ${name} @Node({ projected: true })`,
      );
    }
    edges.push({ ...edge, ...edgeTarget(prop), field: prop.getName() });
  }

  // `node`, not `spec`: a doc comment alone does not make a class a declared type.
  const hasAnything =
    extendsLabel || carries.length || Object.keys(fields).length || node || identity ||
    Object.keys(properties).length || retrieval || population || edges.length ||
    foreignAnchored.length || Object.keys(relationships).length;
  if (!hasAnything) return null;

  return {
    name,
    ...(extendsLabel ? { extends: extendsLabel } : {}),
    ...(carries.length ? { carries } : {}),
    ...(Object.keys(fields).length ? { fields } : {}),
    ...(spec && Object.keys(spec).length ? { spec } : {}),
    ...(identity ? { identity } : {}),
    ...(Object.keys(properties).length ? { properties } : {}),
    ...(retrieval ? { retrieval } : {}),
    ...(population ? { population } : {}),
    ...(foreignAnchored.length ? { virtualJoins: foreignAnchored } : {}),
    ...(edges.length ? { edges } : {}),
    ...(Object.keys(relationships).length ? { relationships } : {}),
  };
}

/**
 * Invert field-level `@Relationship` declarations into the host's target-keyed virtual
 * joins, so `manifest.json` is unchanged and the JVM planner sees exactly what it saw when
 * these were declared in YAML.
 *
 * An author writes the edge on the side that HOLDS THE KEY — `MovieRating.movie: Movie` —
 * which is where JPA puts it and where it reads naturally. The host files it under the
 * TARGET (`Movie`) naming its anchor (`MovieRating`). That transposition is exactly the
 * bookkeeping a compiler should do and a human should not: the YAML made authors write it
 * by hand, under the wrong type, with the anchor as a string.
 */
function attachVirtualJoins(types: ManifestType[]): void {
  const byName = new Map(types.map((t) => [t.name, t]));
  for (const source of types) {
    for (const edge of source.edges ?? []) {
      const { target, type, producer, keyField, recordKeyField, description, direction } =
        edge as Record<string, unknown>;
      // An edge to a type another realm owns has no local entry; the host resolves by name.
      const entry = byName.get(String(target));
      if (!entry) continue;
      (entry.virtualJoins ??= []).push({
        anchorLabel: source.name,
        relationship: type,
        keyField,
        recordKeyField,
        producer,
        // The author says which way the edge points relative to THIS node; the host stores
        // it relative to the anchor. Since the declaring node IS the anchor, OUTGOING is
        // FROM_ANCHOR — but spelling both out beats a reader inferring it.
        ...(direction === "INCOMING" ? { direction: "TO_ANCHOR" } : {}),
        ...(description ? { description } : {}),
      });
    }
    delete source.edges;
  }
}

/** True if [cls] has `Entity` anywhere in its base-class chain. */
function extendsEntity(cls: ClassDeclaration): boolean {
  let base = cls.getBaseClass();
  while (base) {
    if (base.getName() === "Entity") return true;
    base = base.getBaseClass();
  }
  return false;
}

/**
 * Every public, non-static instance method of [cls] and its bases (except
 * `Entity` itself, whose methods are real but whose own `constructor`/internal
 * members are not affordances). A subclass override shadows the base method of
 * the same name.
 */
function extractClassEntries(
  cls: ClassDeclaration,
  namespace: string,
  declaredLabels: Set<string>,
): ManifestEntry[] {
  const className = cls.getName();
  if (!className) return [];
  const byName = new Map<string, MethodDeclaration>();
  // Walk the base chain for methods, but STOP at a base that is itself a declared label.
  // Flattening a declared parent's methods into the child would duplicate every ancestor
  // member into every descendant — the n x m surface the `extends` emission exists to
  // collapse — and would hide the relationship from the host, which composes by label.
  for (let c: ClassDeclaration | undefined = cls; c; c = c.getBaseClass()) {
    if (c !== cls && declaredLabels.has(c.getName() ?? "")) break;
    for (const m of c.getInstanceMethods()) {
      const name = m.getName();
      if (byName.has(name)) continue; // most-derived wins
      if (m.getScope() !== "public") continue;
      // A method returning a TYPE PREDICATE (`this is this & X`) narrows a value locally —
      // it is not an affordance the host can dispatch, and emitting it would advertise
      // `entity.is(...)` as a callable verb on every type. `Entity.is` is the case in point.
      if (m.getReturnTypeNode()?.getText().includes(" is ")) continue;
      byName.set(name, m);
    }
  }
  const out: ManifestEntry[] = [];
  for (const m of byName.values()) {
    const argsType = m.getParameters()[0]?.getType();
    const returnType = unwrapPromise(m.getReturnType());
    out.push({
      namespace,
      name: m.getName(),
      description: jsDocText(m.getJsDocs()),
      inputSchema: argsType ? typeToSchema(argsType, new Set()) : { type: "object", properties: {} },
      outputSchema: typeToSchema(returnType, new Set()),
      onType: className,
      className,
    });
  }
  return out;
}

/** Copy the runtime-types CommonJS build into dist/node_modules so handlers can require it. */
function vendorRuntime(): void {
  const cjsDir = join(PACK_ROOT, "node_modules", "@embabel", "runtime-types", "dist", "cjs");
  if (!existsSync(join(cjsDir, "index.js"))) {
    console.warn(
      `class types present but ${cjsDir}/index.js not found — run the pack's install/build so @embabel/runtime-types is present`,
    );
    return;
  }
  const vendorDir = join(OUT_DIR, "node_modules", "@embabel", "runtime-types");
  mkdirSync(vendorDir, { recursive: true });
  copyFileSync(join(cjsDir, "index.js"), join(vendorDir, "index.js"));
  writeFileSync(
    join(vendorDir, "package.json"),
    JSON.stringify({ name: "@embabel/runtime-types", version: "0.0.1", main: "index.js" }, null, 2),
  );
}

function filenameToNamespace(file: string): string {
  return file.replace(/\.ts$/, "").replace(/-/g, "_");
}

function extractEntry(decl: FunctionDeclaration, namespace: string): ManifestEntry | null {
  const name = decl.getName();
  if (!name) return null;
  const params = decl.getParameters();
  if (params.length < 2) return null;          // need at least (ctx, args)

  // Type-method convention: `(ctx, self: <Type>, args)` — the named type of the
  // second parameter is the type the method attaches to, and the THIRD param is
  // the args. Two-parameter `(ctx, args)` stays a plain namespace function.
  let onType: string | undefined;
  let argsParam = params[1]!;
  if (params.length >= 3) {
    const selfType = params[1]!.getType();
    const typeName = (selfType.getAliasSymbol() ?? selfType.getSymbol())?.getName();
    if (typeName && typeName !== "__type" && typeName !== "Object") {
      onType = typeName;
      argsParam = params[2]!;
    }
  }

  const argsType = argsParam.getType();
  const returnType = unwrapPromise(decl.getReturnType());
  const entry: ManifestEntry = {
    namespace,
    name,
    description: jsDocText(decl.getJsDocs()),
    inputSchema: typeToSchema(argsType, new Set()),
    outputSchema: typeToSchema(returnType, new Set()),
  };
  if (onType) entry.onType = onType;
  return entry;
}

function unwrapPromise(t: Type): Type {
  const sym = t.getSymbol();
  if (sym?.getName() === "Promise") {
    const args = t.getTypeArguments();
    if (args.length > 0) return args[0]!;
  }
  return t;
}

main();
