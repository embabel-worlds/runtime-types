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
import { Node, type ClassDeclaration, type JSDoc, type PropertyDeclaration, type Type, type TypeNode } from "ts-morph";

/** A declaration the host would refuse, or misread, caught where the author can still fix it. */
export class DeclarationError extends Error {}

/**
 * A class's spec: `@Node({...})` merged over its JSDoc, so a written `description` beats the
 * comment, as it does for a field. The inline `types:` reader for `ai.fromText` reads the comment
 * the same way, and a class pasted from there into a realm must not lose its description — a
 * projected type without one is refused.
 */
export function classSpec(cls: ClassDeclaration, node: Record<string, unknown> | null): Record<string, unknown> | null {
  const description = jsDocText(cls.getJsDocs());
  if (!description || (node && "description" in node)) return node;
  return { ...(node ?? {}), description };
}

/**
 * The YAML-shaped keys a `declare`d field's own type and doc comment imply. `@Property({...})` is
 * merged OVER these by the caller, so a written `description` beats the JSDoc.
 */
export function fieldShape(prop: PropertyDeclaration): Record<string, unknown> {
  const type = prop.getType().getNonNullableType();
  const many = type.isArray();
  const members = closedSet(prop.getTypeNode(), many ? type.getArrayElementType() : type);
  const description = jsDocText(prop.getJsDocs());
  return {
    ...(description ? { description } : {}),
    ...(many ? { cardinality: "LIST" } : {}),
    ...(members ? { values: members } : {}),
  };
}

/**
 * One `@Relationship` field of a `projected` type, as the YAML's `relationships:` entry. Nothing
 * fetches a projected edge, so a producer or key here is a declaration the host would refuse as a
 * join on a projected type — refused now instead, against the field.
 */
export function projectedRelationship(
  owner: string,
  prop: PropertyDeclaration,
  edge: Record<string, unknown>,
): [string, Record<string, unknown>] {
  const where = `${owner}.${prop.getName()}`;
  const fetched = ["producer", "keyField", "recordKeyField"].filter((k) => k in edge);
  if (fetched.length) {
    throw new DeclarationError(
      `${where}: a projected type's relationship is drawn by ai.fromText, not fetched — drop ${fetched.join(", ")}`,
    );
  }
  if (typeof edge.type !== "string" || !edge.type) throw new DeclarationError(`${where}: @Relationship needs a type`);
  const incoming = edge.direction === "INCOMING";
  if (!incoming && "many" in edge) {
    throw new DeclarationError(`${where}: an OUTGOING edge's many is the field's arity — write ${edgeTarget(prop).target}[] or drop many`);
  }
  const { target, many: arity } = edgeTarget(prop);
  const description = (edge.description as string | undefined) ?? jsDocText(prop.getJsDocs());
  return [
    edge.type,
    {
      [incoming ? "from" : "to"]: target,
      // `many` bounds the targets of ONE SOURCE. Outgoing, this type is the source and the field's
      // arity says it; incoming, the field counts sources instead, so the bound is written, or true.
      many: incoming ? (edge.many ?? true) : arity,
      ...(description ? { description } : {}),
    },
  ];
}

/** The other end of an edge field, and whether there may be many: `Movie` or `Movie[]`. */
export function edgeTarget(prop: PropertyDeclaration): { target: string; many: boolean } {
  const declared = prop.getTypeNode()?.getText() ?? "";
  const many = declared.endsWith("[]");
  return { target: many ? declared.slice(0, -2).trim() : declared.trim(), many };
}

/** First non-empty paragraph of the first JSDoc block, on one line. */
export function jsDocText(docs: JSDoc[]): string {
  if (docs.length === 0) return "";
  const raw = docs[0]!.getDescription().trim();
  const firstPara = raw.split(/\n\s*\n/)[0]?.trim() ?? "";
  return firstPara.replace(/\s+/g, " ");
}

/**
 * The members of a string-literal union, or null when the type is anything else — `string`,
 * `boolean` (itself the union `true | false`), a number union, a mix.
 *
 * Read from the written type when it is one, because the checker orders a union by when it first
 * met each literal, not by where the author put it: `"low" | "high"` comes back `high, low` if
 * `"high"` appeared earlier in the file. The checker's answer is the fallback for a shape the
 * written form does not reach, such as an imported alias.
 */
function closedSet(node: TypeNode | undefined, type: Type | undefined): string[] | null {
  const written = node ? literalsOf(node, new Set()) : null;
  if (written) return written;
  if (!type) return null;
  const members = type.isUnion() ? type.getUnionTypes() : [type];
  return members.every((m) => m.isStringLiteral()) ? members.map((m) => String(m.getLiteralValue())) : null;
}

function literalsOf(node: TypeNode, seen: Set<TypeNode>): string[] | null {
  if (seen.has(node)) return null;
  seen.add(node);
  if (Node.isArrayTypeNode(node)) return literalsOf(node.getElementTypeNode(), seen);
  if (Node.isParenthesizedTypeNode(node)) return literalsOf(node.getTypeNode(), seen);
  if (Node.isLiteralTypeNode(node)) {
    const literal = node.getLiteral();
    return Node.isStringLiteral(literal) ? [literal.getLiteralValue()] : null;
  }
  if (Node.isUnionTypeNode(node)) {
    const parts = node.getTypeNodes().map((n) => literalsOf(n, seen));
    return parts.every((p) => p !== null) ? parts.flat() as string[] : null;
  }
  if (Node.isTypeReference(node)) {
    // A local alias — `type Size = "small" | "large"` — read where it is written.
    const symbol = node.getTypeName().getSymbol();
    const resolved = symbol?.isAlias() ? symbol.getAliasedSymbol() : symbol;
    const declaration = resolved?.getDeclarations().find(Node.isTypeAliasDeclaration);
    const aliased = declaration?.getTypeNode();
    return aliased ? literalsOf(aliased, seen) : null;
  }
  return null;
}
