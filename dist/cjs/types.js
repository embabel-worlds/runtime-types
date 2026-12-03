"use strict";
// The pure type surface of @embabel/runtime-types: the gateway context shapes
// and the universal host ops. Everything here is erasable — no classes, no
// parameter properties, no runtime code — so a realm authored under
// `erasableSyntaxOnly` (the wasm handlers.ts path) can resolve this module
// without dragging the Entity runtime into its program. index.ts re-exports
// all of it; importing from either spelling gives the same types.
Object.defineProperty(exports, "__esModule", { value: true });
//# sourceMappingURL=types.js.map