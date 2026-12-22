/**
 * A first example for components made of parts. Dialog, Tabs or Select render nothing useful on
 * their own: they need DialogTrigger and DialogContent, TabsList and TabsTrigger, and so on.
 * Libraries in the style of shadcn/ui and Radix name those parts after the component, so the
 * exports alone say how to put a working one together. A saved example (diatomic/examples/) or a
 * story always wins, and the frame falls back to the bare component if a composition throws.
 *
 * It knows nothing about React: `h` is the project's createElement.
 */

// biome-ignore lint/suspicious/noExplicitAny: components come from the project, untyped here.
type AnyComponent = any;
type H = (
  type: AnyComponent,
  props?: Record<string, unknown> | null,
  ...kids: unknown[]
) => unknown;

export interface Composition {
  /** Props the component itself needs, such as Tabs' defaultValue. */
  props: Record<string, unknown>;
  children: unknown[];
  /** Wrap the element in the provider its own file exports, such as TooltipProvider. */
  wrap: (element: unknown) => unknown;
}

const isComponent = (v: unknown): boolean =>
  typeof v === "function" || (typeof v === "object" && v !== null && "$$typeof" in v);

/** Overlay triggers are often unstyled buttons (apps pass their own), so give them an edge. */
const TRIGGER = {
  padding: "6px 12px",
  border: "1px solid rgba(128,128,128,.4)",
  borderRadius: "6px",
};

export function compose(
  h: H,
  module: Record<string, unknown>,
  name: string,
): Composition | undefined {
  // ResizablePanelGroup's parts are ResizablePanel and ResizableHandle.
  const prefix = name.endsWith("PanelGroup") ? name.slice(0, -"PanelGroup".length) : name;
  const has = (...parts: string[]) => parts.every((p) => isComponent(module[prefix + p]));
  /** A part with its children; the children alone when the file doesn't have that part. */
  const part = (suffix: string, props: Record<string, unknown> | null, ...kids: unknown[]) =>
    has(suffix) ? [h(module[prefix + suffix], { key: suffix, ...props }, ...kids)] : kids;
  /** A part that's left out when the file doesn't have it. */
  const maybe = (suffix: string, props: Record<string, unknown> | null, ...kids: unknown[]) =>
    has(suffix) ? part(suffix, props, ...kids) : [];
  const each = (suffix: string, texts: string[], more: Record<string, unknown> = {}) =>
    texts.flatMap((text, i) =>
      part(suffix, { ...more, key: `${suffix}-${text}`, value: String(i + 1) }, text),
    );

  const wrap = (element: unknown) =>
    has("Provider") ? h(module[`${prefix}Provider`], null, element) : element;
  const made = (props: Record<string, unknown>, ...children: unknown[]): Composition => ({
    props,
    children,
    wrap,
  });
  const words = prefix.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const heading = () => [
    ...maybe("Title", null, "Title"),
    ...maybe("Description", null, "A short description."),
  ];

  if (name.endsWith("PanelGroup") && has("Panel"))
    return made(
      { orientation: "horizontal", direction: "horizontal", style: { width: 320, height: 120 } },
      ...part("Panel", { key: "a", defaultSize: "50%" }, "One"),
      ...maybe("Handle", null),
      ...part("Panel", { key: "b", defaultSize: "50%" }, "Two"),
    );
  if (has("Provider", "Content", "Menu", "MenuItem", "MenuButton"))
    return made(
      { collapsible: "none" },
      ...maybe("Header", null, "Header"),
      ...part(
        "Content",
        null,
        ...part(
          "Group",
          null,
          ...maybe("GroupLabel", null, "Group"),
          ...part(
            "Menu",
            null,
            ...["One", "Two", "Three"].flatMap((text, i) =>
              part("MenuItem", { key: text }, ...part("MenuButton", { isActive: i === 0 }, text)),
            ),
          ),
        ),
      ),
    );
  if (has("Menu", "Trigger", "Content", "Item"))
    return made(
      {},
      ...["File", "Edit"].flatMap((text) =>
        part(
          "Menu",
          { key: text },
          ...part("Trigger", null, text),
          ...part("Content", null, ...each("Item", ["New", "Open", "Share"])),
        ),
      ),
    );
  if (has("List", "Item", "Link", "Page"))
    return made(
      {},
      ...part(
        "List",
        null,
        ...part("Item", { key: "a" }, ...part("Link", { href: "#" }, "Home")),
        ...maybe("Separator", null),
        ...part("Item", { key: "b" }, ...part("Page", null, "Settings")),
      ),
    );
  if (has("List", "Item", "Trigger", "Content", "Link"))
    return made(
      {},
      ...part(
        "List",
        null,
        ...part(
          "Item",
          { key: "a" },
          ...part("Trigger", null, "Products"),
          ...part("Content", null, ...part("Link", { href: "#" }, "Overview")),
        ),
        ...part("Item", { key: "b" }, ...part("Link", { href: "#" }, "Docs")),
      ),
    );
  if (has("Input", "List", "Item"))
    return made(
      {},
      ...part("Input", { placeholder: "Search…" }),
      ...part(
        "Content",
        null,
        ...part("List", null, ...each("Item", ["Calendar", "Settings", "Profile"])),
      ),
    );
  if (has("List", "Trigger", "Content"))
    return made(
      { defaultValue: "1" },
      ...part("List", null, ...each("Trigger", ["Account", "Billing"])),
      ...each("Content", ["Account settings.", "Billing settings."]),
    );
  if (has("Header", "Body", "Row", "Head", "Cell")) {
    const row = (key: string, cell: string, texts: string[]) =>
      part("Row", { key }, ...texts.flatMap((t) => part(cell, { key: t }, t)));
    return made(
      {},
      ...part("Header", null, ...row("head", "Head", ["Name", "Status"])),
      ...part(
        "Body",
        null,
        ...row("a", "Cell", ["First", "Active"]),
        ...row("b", "Cell", ["Second", "Paused"]),
      ),
    );
  }
  if (has("Trigger", "Value", "Content", "Item"))
    return made(
      {},
      ...part("Trigger", null, ...part("Value", { placeholder: "Choose one" })),
      ...part("Content", null, ...each("Item", ["One", "Two", "Three"])),
    );
  if (has("Group", "Slot"))
    return made(
      { maxLength: 4 },
      ...part(
        "Group",
        null,
        ...[0, 1, 2, 3].flatMap((index) => part("Slot", { key: index, index })),
      ),
    );
  if (has("Content", "Item", "Link"))
    return made(
      {},
      ...part(
        "Content",
        null,
        ...["1", "2", "3"].flatMap((text, i) =>
          part("Item", { key: text }, ...part("Link", { href: "#", isActive: i === 0 }, text)),
        ),
      ),
    );
  if (/Accordion$/.test(name) && has("Item", "Trigger", "Content"))
    return made(
      { type: "single", collapsible: true, defaultValue: "1", style: { width: 280 } },
      ...["First section", "Second section"].flatMap((text, i) =>
        part(
          "Item",
          { key: text, value: String(i + 1) },
          ...part("Trigger", null, text),
          ...part("Content", null, "What this section says."),
        ),
      ),
    );
  // Rows and cards with actions at the end (Item, Attachment): a trigger here covers the whole row.
  if (has("Actions", "Content", "Title")) return made({}, ...part("Content", null, ...heading()));
  if (has("Trigger", "Content")) {
    const context = /ContextMenu$/.test(name);
    const trigger = context
      ? part(
          "Trigger",
          { style: { ...TRIGGER, display: "block", padding: "24px 32px" } },
          "Right-click here",
        )
      : part("Trigger", { style: TRIGGER }, `Open ${words}`);
    if (has("Item"))
      return made(
        {},
        ...trigger,
        ...part(
          "Content",
          null,
          ...maybe("Label", null, "Label"),
          ...each("Item", ["Edit", "Duplicate", "Delete"]),
        ),
      );
    const actions = [...maybe("Cancel", null, "Cancel"), ...maybe("Action", null, "Continue")];
    return made(
      {},
      ...trigger,
      ...part(
        "Content",
        null,
        ...(has("Title") ? part("Header", null, ...heading()) : [`What the ${words} shows.`]),
        ...(actions.length ? part("Footer", null, ...actions) : []),
      ),
    );
  }
  if (/ToggleGroup$/.test(name) && has("Item"))
    return made({ type: "single", defaultValue: "1" }, ...each("Item", ["One", "Two", "Three"]));
  if (/RadioGroup$/.test(name) && has("Item"))
    return made(
      { defaultValue: "1" },
      ...["1", "2"].flatMap((value) =>
        part("Item", { key: value, value, "aria-label": `Option ${value}` }),
      ),
    );
  if (has("Content", "Item") && has("Next"))
    return made(
      { style: { width: 200, margin: "0 48px" } },
      ...part("Content", null, ...each("Item", ["Slide one", "Slide two"])),
      ...maybe("Previous", null),
      ...maybe("Next", null),
    );
  if (has("Fallback")) return made({}, ...part("Fallback", null, "AB"));
  if (has("Title"))
    return made(
      {},
      ...part("Header", null, ...heading()),
      ...maybe("Content", null, "Content"),
      ...maybe("Footer", null, "Footer"),
    );
  if (has("Input", "Addon"))
    return made(
      {},
      ...part("Input", { placeholder: "Type here" }),
      ...part("Addon", null, ...part("Text", null, "Unit")),
    );
  if (has("Option")) return made({}, ...each("Option", ["One", "Two", "Three"]));
  if (has("Content")) return made({}, ...part("Content", null, `What the ${words} says.`));
  if (/Skeleton$/.test(name)) return made({ style: { height: 20 } });
  // Its file has a provider for it, but no parts this knows how to put together.
  if (has("Provider")) return made({}, words);
  return undefined;
}
