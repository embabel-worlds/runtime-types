import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Compile gate over the realm surface `RealmTypeEmitter` emits. The fixture is
 * the emitter's byte-for-byte output for the mini realm (pinned by the golden
 * test in RealmTypeEmitterTest); here the real tsc compiles it against the real
 * src/index.ts, plus a consumer exercising both handler shapes.
 *
 * `skipLibCheck` MUST stay false: skipLibCheck skips checking of every .d.ts
 * file, which is exactly what hid the duplicate-GatewayContext TS2300 in the
 * validator sandbox. Flipping it back to true makes this gate blind.
 */

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = join(packageRoot, "test", "fixtures", "mini-realm-gateway.d.ts");
const tscBin = join(packageRoot, "node_modules", ".bin", "tsc");

// A realm author's handlers, one per shape. Docker: the ctx IS the gateway.
// Wasm: the gateway lives at ctx.gateway, with ctx.log alongside.
const handlers = `import type { GatewayContext, WasmCtx } from "./gateway";

export async function listThings(ctx: GatewayContext, args: { limit?: number }): Promise<unknown> {
  const things = await ctx.things.list({});                                   // WorldTools member
  const firstId: string | undefined = things[0]?.id;                          // named type flows through
  await ctx.sql.update({ datasource: "d", statement: "UPDATE t SET x = 1" }); // HostGateway member
  await ctx.cypher.query({ cypher: "MATCH (n) RETURN n" });                   // HostGateway member
  return { firstId, limit: args.limit };
}

export async function wasmListThings(input: unknown, ctx: WasmCtx): Promise<unknown> {
  ctx.log("listing things");
  return ctx.gateway.things.list({});
}

// Every other member the host shim hands a wasm handler, typed as the shim answers it.
export async function wasmEveryMember(input: unknown, ctx: WasmCtx): Promise<unknown> {
  const raw: unknown = ctx.call("odd-tool-name", {});
  const proposalId: string = await ctx
    .writePropose({ version: 1, kind: "decoration", target: { label: "Note", key: "n1" }, fields: { x: 1 }, effect: "private-storage" })
    .then((filed) => filed.proposalId);
  const receiptId: string | undefined = (await ctx.publish?.("messages", { text: "hi" }, "k1", { streamId: "s" }))?.id;
  await ctx.stream?.send("frame");
  await ctx.stream?.close();
  const reply: string | undefined = await ctx.assistant?.chat("hello", "thread-1");
  const rows = await ctx.deps.db.exec("select 1");
  return { raw, proposalId, receiptId, reply, rows };
}
`;

/** Stage a compilable dir: the fixture as gateway.d.ts, a consumer, a tsconfig. */
function stage(consumerSource: string): string {
  const dir = mkdtempSync(join(tmpdir(), "gateway-surface-"));
  writeFileSync(join(dir, "gateway.d.ts"), readFileSync(fixture, "utf8"));
  writeFileSync(join(dir, "handlers.ts"), consumerSource);
  writeFileSync(
    join(dir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          // No baseUrl (deprecated in TS 6); paths resolve relative to this tsconfig,
          // so point straight at the real source with an absolute path.
          paths: { "@embabel/runtime-types": [join(packageRoot, "src", "index.ts")] },
        },
        include: ["gateway.d.ts", "handlers.ts"],
      },
      null,
      2,
    ),
  );
  return dir;
}

function tsc(dir: string): { status: number | null; output: string } {
  const run = spawnSync(tscBin, ["-p", dir], { encoding: "utf8" });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

test("emitted realm surface compiles clean: both handler shapes against the real runtime-types", () => {
  assert.ok(existsSync(fixture), `fixture missing: ${fixture}`);
  assert.ok(existsSync(tscBin), `tsc missing at ${tscBin} — run npm ci first`);
  const dir = stage(handlers);
  try {
    const { status, output } = tsc(dir);
    assert.equal(status, 0, `tsc rejected the emitted surface:\n${output}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GatewayContext is a real type, not any: a bogus assignment fails to compile", () => {
  const dir = stage(handlers + "\nconst bad: GatewayContext = 42;\n");
  try {
    const { status, output } = tsc(dir);
    assert.notEqual(status, 0, "tsc accepted `const bad: GatewayContext = 42;` — GatewayContext degraded to any");
    assert.match(output, /TS2322/, `expected an assignability error, got:\n${output}`);
    assert.match(output, /GatewayContext/, `expected the error to name GatewayContext, got:\n${output}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
