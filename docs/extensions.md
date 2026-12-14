# Extensions: trust and sandboxing policy

Diatomic runs inside an agent that can read files and run commands. Anything people can share
and install into it, such as rule sets, components or tools, is a way for someone else's work
to reach your machine. This policy says what each kind of extension may do, so sharing stays safe.

## 1. Data before code

Extensions ship as **data** first: JSON that Diatomic validates against a fixed schema and then
reads. Data extensions can't run anything, so they need no sandbox and no permission prompt.

| Extension | Format | Status |
|---|---|---|
| Rule sets | `diatomic/rules/*.json` | Shipped (0.6.0) |
| Component specs | `diatomic/components/*.json` | Shipped |
| Component examples | `diatomic/examples/*.json` | Shipped |
| Themes and tokens | `diatomic/theme.json`, DTCG token files | Shipped |

Every data format:

- is versioned (`version` or `specVersion`) and validated strictly: unknown fields are refused,
  so a file can't smuggle in behaviour a later version might act on;
- has size limits;
- reports a broken file next to the others instead of failing the whole workspace;
- can't make accessibility checks looser than WCAG 2.2 AA. Rule sets may only raise thresholds.

## 2. Code extensions run isolated, with nothing by default

Custom tools and renderers are code. None ship yet. When they do:

- **In the preview**, code runs in a sandboxed iframe or a Web Worker on a separate origin, with
  no access to the canvas, the workspace files or the network unless granted.
- **In the agent or MCP server**, code runs in a separate process with no filesystem, network or
  shell access by default.
- An extension declares the access it wants (`network`, `files`, `shell`) in its manifest.
  Diatomic shows a clear prompt naming the extension and each permission before the first run,
  and remembers the answer per project. Nothing is granted silently, and `--yolo` doesn't grant
  extension permissions.
- An extension that asks for nothing runs with nothing.

## 3. Your project's own code is yours

The live preview runs your project's components with Vite, the same as your dev server. That is
your code, in your folder, so it isn't treated as an extension. The static scans (`project_scan`,
`project_context`, `component_data`) only read source text and never run it.

## 4. Agent skills

`diatomic setup` writes a `diatomic` skill for your agent. Skills are instructions for the agent,
and the agent's own permission rules apply to what it does with them. Read a third-party skill
before adding it, as you would a script.

## 5. Later

- A vetted list of community rule sets and components on diatomic.app.
- Signed packages for code extensions, checked before install.

## Reporting

If an extension or a data file can escape these limits, report it privately as described in
[SECURITY.md](../SECURITY.md).
