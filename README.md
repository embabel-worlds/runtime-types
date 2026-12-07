# @embabel/runtime-types

Base class, types, test helpers, and the `embabel-build-manifest` CLI for Embabel packs that ship hand-authored types and methods.

Consumed as a **git dependency**, pinned to a tag — packs declare it in their `package.json` as:

```json
{
  "devDependencies": {
    "@embabel/runtime-types": "github:embabel-worlds/runtime-types#v0.0.2"
  }
}
```

The built output in `dist/` is committed, so installing from git runs no build step.

## What's in here

- `Entity` — the base class every pack type extends. Fields are the type's shape; async methods are its affordances. `this` is the object, `this.gateway` is the injected context. Brings `id`, the protected `gateway`, and `neighbors()` (graph navigation) for free.
- `entityForTest(ctor, fields, gateway)` — build a pack entity for a unit test: a real instance with its fields set and a mock gateway injected, exactly as the host does at runtime. Pair with `mockGateway`.
- `mockGateway<T>(impl)` — typed test stub factory. Realm authors pass their generated `WorldTools` shape and a partial implementation of the methods their type exercises.
- `DeepPartial<T>` — utility type used by `mockGateway`.
- `GenericGatewayContext` — base alias for the gateway surface when the pack-specific shape isn't relevant.
- `@embabel/runtime-types/decorators` — `@Node`, `@Id`, `@Property`, `@Relationship`, `@Population`, `@Retrieval`, `@VirtualJoin`: a realm's types declared in TypeScript instead of `types/*.yml`. They never run; the CLI below reads them. A field's own type carries cardinality (`T[]`), closed sets (string-literal unions) and optionality, its JSDoc is its description, `@Property({ validation })` takes the YAML's rules, and `@Node({ projected: true })` declares a type for `ai.fromText`. See [Declaring Types](https://github.com/embabel-worlds/realm-spec/blob/main/DECLARING_TYPES.md) in the realm spec.
- `embabel-build-manifest` — the CLI (run from a pack's build) that scans `src/api/*.ts` for `Entity` subclasses (and legacy handler functions), emits `dist/manifest.json`, and vendors this package's CommonJS build into the pack's `dist/node_modules/` so the sandbox can `require` the base class.

## Build

`npm run build` emits two module formats: the ESM `dist/` (authoring/types + the `embabel-build-manifest` CLI) and `dist/cjs/` (the CommonJS `Entity` that packs vendor for the sandbox runtime).

`dist/` is committed. A change to `src/` commits the rebuilt `dist/` with it; the checks fail when the two disagree.

Each new tag is installed into a realm on a clean runner, and the realm's own checks run against it (`.github/workflows/install-check.yml`). That job runs only once this repository is public: reading it while private takes a credential that the realm's own scripts, running in the same job, could read.

## What's NOT in here

The realm-specific `WorldTools` interface. It is generated per realm into `.embabel/gateway.d.ts` by `RealmTypeEmitterCli` on the host side, which reads the realm's `apis/apis.yml` and the OpenAPI specs it vendors, and writes the namespaces those APIs produce plus the universal host ops. This package stays generic so it doesn't need re-publishing when a realm changes its API surface.

