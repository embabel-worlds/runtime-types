/**
 * Every shape a type can declare in YAML, declared with decorators instead: cardinality, closed sets,
 * validation, descriptions from JSDoc, and two projected types with their relationships.
 *
 * Its YAML twin is `realm-declared-types/realm-shapes.yml`, in the test resources of both world-core
 * and assistant, and the host holds the two to the same `TypeEntry`. A change here that the twin does
 * not make fails there.
 */
import { Entity } from "@embabel/runtime-types";
import { Id, Node, Property, Relationship } from "@embabel/runtime-types/decorators";

/** Declared with the most-severe member LAST, so a reader that takes the checker's order shows it. */
type Severity = "low" | "medium" | "high";

/** A support message, stored: the world type the projected ones attach to. */
@Node({ description: "A support message the customer sent." })
export class SupportMessage extends Entity {
  /** The message's key in the help desk. */
  @Id() declare key: string;

  /** The message as the customer wrote it. */
  declare body: string;

  /** Labels a triager attached. */
  declare tags: string[];

  /** Where it arrived. */
  declare channel: "email" | "chat" | "phone";

  /** The escalation tiers it passed through, if any. */
  declare escalations?: ("first" | "second")[];

  @Property({ type: "int", description: "The customer's priority, 1 highest.", validation: [{ rule: "range", min: 1, max: 5 }] })
  declare priority: number;

  /** The JSDoc loses to the decorator's description. */
  @Property({
    description: "The help-desk ticket reference.",
    validation: ["nonEmpty", { rule: "regex", pattern: "^T-[0-9]+$" }, { rule: "maxLength", value: 12 }],
  })
  declare ticket: string;
}

/** A rival product the customer names. */
@Node({ projected: true })
export class Competitor extends Entity {
  /** The product's name, as written. */
  declare name: string;

  /** How seriously the customer is considering it. */
  declare threat: Severity;

  /** Named in the message. */
  @Relationship({ type: "NAMES", direction: "INCOMING" })
  declare namedIn: SupportMessage;
}

@Node({ projected: true, description: "A problem the customer raised." })
export class Issue extends Entity {
  /** One line: what is wrong. */
  @Property({ validation: ["nonEmpty", { rule: "minLength", value: 3 }] })
  declare summary: string;

  /** How much it blocks them. */
  declare severity: Severity;

  /** The products it affects, as the customer names them. */
  declare products?: string[];

  @Relationship({ type: "RAISED_IN", description: "The message that raised it." })
  declare raisedIn: SupportMessage;

  /** Rivals the customer compares it with. */
  @Relationship({ type: "COMPARED_WITH" })
  declare comparedWith: Competitor[];
}
