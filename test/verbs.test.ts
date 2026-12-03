import { test } from "node:test";
import assert from "node:assert/strict";
import { Entity, entityForTest, hydrate, hydrateByType, mockGateway } from "../src/index.ts";
import type { GenericGatewayContext, HostGateway, SqlGateway } from "../src/index.ts";

/**
 * Verbs are methods on an [Entity] subclass — the same TS-class substrate as pack
 * types and lenses. Pure verbs compute over the node's own fields (no I/O);
 * effectful verbs reach the source through `this.gateway`. A read's rows are turned
 * into instances by [hydrate], so verbs are callable on query results. This is the
 * model that replaced the YAML verb specs — see specs/VIRTUAL_NODE_METHODS.md.
 */
class WarehouseBill extends Entity {
  amount!: number;
  paid!: boolean;
  version!: number;

  /** The slice of the gateway this type uses, typed locally (cf. a lens's gateway). */
  private get db(): SqlGateway {
    return this.gateway as unknown as SqlGateway;
  }

  // --- pure verbs: TS compute over node state, no I/O ---
  tier(): "high" | "low" {
    return this.amount > 100 ? "high" : "low";
  }

  // --- effectful verb: RDBMS write-back via gateway.sql (params is a JSON string), optimistic-locked ---
  async markPaid(): Promise<{ affected: number }> {
    return this.db.sql.update({
      datasource: "warehouse",
      statement: "UPDATE bills SET paid = TRUE, version = version + 1 WHERE id = :id AND version = :version",
      params: JSON.stringify({ id: this.id, version: this.version }),
    });
  }
}

const noGateway = mockGateway({}) as unknown as GenericGatewayContext;

test("effectful verb writes back via gateway.sql with id + version (optimistic lock)", async () => {
  let captured: { datasource: string; statement: string; params?: string } | undefined;
  const gateway = mockGateway<SqlGateway>({
    sql: {
      update: async (a) => {
        captured = a;
        return { affected: 1 };
      },
    },
  }) as unknown as GenericGatewayContext;
  const bill = entityForTest(WarehouseBill, { id: "b1", amount: 250, paid: false, version: 1 }, gateway);

  const result = await bill.markPaid();

  assert.equal(result.affected, 1);
  assert.equal(captured!.datasource, "warehouse");
  const params = JSON.parse(captured!.params!);
  assert.equal(params.id, "b1");
  assert.equal(params.version, 1);
  assert.match(captured!.statement, /version = :version/);
});

// --- hydration: a read's rows become typed instances with verbs callable ---

test("hydrate turns rows into typed instances; verbs run on the read's results", () => {
  const rows: Partial<WarehouseBill>[] = [
    { id: "b1", amount: 250, paid: false, version: 1 },
    { id: "b2", amount: 40, paid: false, version: 3 },
  ];
  const bills = hydrate(WarehouseBill, rows, noGateway);

  assert.deepEqual(bills.map((b) => b.tier()), ["high", "low"]);
  assert.equal(bills[0]!.id, "b1");
  assert.equal(bills[1]!.version, 3); // version carried for optimistic locking
});

test("a hydrated instance runs an effectful verb (gateway injected by hydrate)", async () => {
  let called = false;
  const gateway = mockGateway<SqlGateway>({
    sql: { update: async () => { called = true; return { affected: 1 }; } },
  }) as unknown as GenericGatewayContext;
  const bill = hydrate(WarehouseBill, [{ id: "b1", amount: 250, paid: false, version: 1 }], gateway)[0]!;

  await bill.markPaid();
  assert.ok(called, "hydrate injects the gateway so effectful verbs work on read results");
});

test("hydrate of no rows is empty", () => {
  assert.equal(hydrate(WarehouseBill, [], noGateway).length, 0);
});

// --- auto-hydration: rows carry __type (set by gateway.cypher); hydrateByType picks the class ---

class Customer extends Entity {
  name!: string;
  big(): boolean { return this.name.length > 5; }
}

test("hydrateByType maps each row's __type to a registered class", () => {
  const rows = [
    { __type: "WarehouseBill", id: "b1", amount: 250, paid: false, version: 1 },
    { __type: "Customer", id: "c1", name: "Aurelius" },
  ];
  const out = hydrateByType(rows, { WarehouseBill, Customer }, noGateway);

  assert.equal(out.length, 2);
  assert.ok(out[0] instanceof WarehouseBill);
  assert.equal((out[0] as WarehouseBill).tier(), "high");
  assert.ok(out[1] instanceof Customer);
  assert.equal((out[1] as Customer).big(), true);
});

test("hydrateByType skips rows with an unknown or missing __type", () => {
  const rows = [
    { __type: "WarehouseBill", id: "b1", amount: 10, paid: false, version: 1 },
    { __type: "Unregistered", id: "x" },
    { id: "no-type" },
  ];
  const out = hydrateByType(rows, { WarehouseBill }, noGateway);
  assert.equal(out.length, 1);
  assert.ok(out[0] instanceof WarehouseBill);
});

// The shape `embabel-pack sync` emits: `GatewayContext = WorkspaceTools & HostGateway`.
// A verb reaches the universal host ops (sql, cypher) AND the pack's namespaces through
// one typed context — no per-slice cast. (This test IS the type-check.)
interface MiniWorkspaceTools {
  mini: { list(): Promise<string[]> };
}
type GatewayContext = MiniWorkspaceTools & HostGateway;

class Reporter extends Entity {
  private get gw(): GatewayContext {
    return this.gateway as unknown as GatewayContext;
  }
  async run(): Promise<string[]> {
    await this.gw.sql.query({ datasource: "d", query: "SELECT 1" }); // host op
    await this.gw.cypher.query({ cypher: "MATCH (n) RETURN n" }); // host op
    return this.gw.mini.list(); // pack op
  }
}

test("GatewayContext (WorkspaceTools & HostGateway) resolves host + pack ops with no per-slice cast", async () => {
  const gateway = mockGateway<GatewayContext>({
    sql: { query: async () => [] },
    cypher: { query: async () => ({ rows: [], warnings: [], cost: { ms: 0, apiCalls: 0, llmCalls: 0, semanticCalls: 0 } }) },
    mini: { list: async () => ["x"] },
  }) as unknown as GenericGatewayContext;
  const r = entityForTest(Reporter, {}, gateway);
  assert.deepEqual(await r.run(), ["x"]);
});

/*
 * A type names the slice of the gateway it calls as Entity's type argument, so `this.gateway` is
 * typed with it: no accessor, no cast in the type or in its test. The untyped WarehouseBill above
 * still compiles unchanged, which is what keeps every existing realm building.
 */
interface CrmGateway {
  crm: { postNote(args: { ids: number[]; body: string }): Promise<number[]> };
}

class CrmCustomer extends Entity<CrmGateway> {
  name?: string;

  /** Add an internal note to this customer. */
  async addNote(text: string): Promise<number> {
    const ids = await this.gateway.crm.postNote({ ids: [Number(this.id)], body: text });
    return ids[0] as number;
  }
}

test("an entity typed by its gateway calls it directly, and is tested without a cast", async () => {
  const calls: Array<{ ids: number[]; body: string }> = [];
  const gateway = mockGateway<CrmGateway>({ crm: { postNote: async (a) => { calls.push(a); return [7]; } } });
  const acme = entityForTest(CrmCustomer, { id: "42", name: "Acme" }, gateway);
  assert.equal(await acme.addNote("Payment failed"), 7);
  assert.deepEqual(calls, [{ ids: [42], body: "Payment failed" }]);
});

test("hydrateByType binds a typed-gateway entity from a query row", async () => {
  const gateway = mockGateway<CrmGateway>({ crm: { postNote: async () => [9] } });
  const [c] = hydrateByType([{ __type: "CrmCustomer", id: "42", name: "Acme" }], { CrmCustomer }, gateway);
  assert.ok(c instanceof CrmCustomer);
  assert.equal(await (c as CrmCustomer).addNote("x"), 9);
});
