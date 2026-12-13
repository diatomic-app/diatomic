# @diatomic-app/design

Component specs, a deterministic renderer, accessibility checks, design-token exports and a live browser preview for [Diatomic](https://diatomic.app).

```ts
import { checkComponent, normalizeSpec, startPreview, tokensFor } from "@diatomic-app/design";

const spec = normalizeSpec({ name: "Save button", kind: "button", label: "Save" });
console.log(checkComponent(spec, tokensFor({ seed: "#0f766e" })));

const preview = await startPreview({ root: "./diatomic" });
console.log(preview.url);
```

MIT licensed.
