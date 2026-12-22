import { describe, expect, it } from "vitest";
import { compose } from "./compose.js";
import { dataHint } from "./runtime.js";

type Node = { type: string; props: Record<string, unknown>; kids: unknown[] };

/** A module that exports these components, each known by its name. */
const file = (...names: string[]) =>
  Object.fromEntries(names.map((n) => [n, Object.assign(() => null, { label: n })]));
const h = (type: { label: string }, props?: Record<string, unknown> | null, ...kids: unknown[]) =>
  ({ type: type.label, props: props ?? {}, kids }) as Node;
/** "DialogTrigger(Open dialog)": the tree as text. */
const show = (kids: unknown[]): string =>
  kids
    .map((k) => (typeof k === "string" ? k : `${(k as Node).type}(${show((k as Node).kids)})`))
    .join(" ");

describe("compose", () => {
  it("puts an overlay's trigger and content together", () => {
    const module = file(
      "Dialog",
      "DialogTrigger",
      "DialogContent",
      "DialogHeader",
      "DialogTitle",
      "DialogDescription",
    );
    expect(show(compose(h, module, "Dialog")?.children ?? [])).toBe(
      "DialogTrigger(Open dialog) DialogContent(DialogHeader(DialogTitle(Title) DialogDescription(A short description.)))",
    );
  });

  it("leaves out parts the file doesn't have, and keeps their children", () => {
    const module = file("Popover", "PopoverTrigger", "PopoverContent", "PopoverTitle");
    expect(show(compose(h, module, "Popover")?.children ?? [])).toBe(
      "PopoverTrigger(Open popover) PopoverContent(PopoverTitle(Title))",
    );
  });

  it("wraps a component in the provider its own file exports", () => {
    const module = file("Tooltip", "TooltipTrigger", "TooltipContent", "TooltipProvider");
    const wrapped = compose(h, module, "Tooltip")?.wrap("tooltip") as Node;
    expect(wrapped.type).toBe("TooltipProvider");
    expect(wrapped.kids).toEqual(["tooltip"]);
  });

  it("opens the first tab and accordion section", () => {
    const tabs = file("Tabs", "TabsList", "TabsTrigger", "TabsContent");
    expect(compose(h, tabs, "Tabs")?.props).toMatchObject({ defaultValue: "1" });
    const accordion = file("Accordion", "AccordionItem", "AccordionTrigger", "AccordionContent");
    expect(compose(h, accordion, "Accordion")?.props).toMatchObject({
      type: "single",
      defaultValue: "1",
    });
  });

  it("finds a panel group's parts by its prefix", () => {
    const module = file("ResizablePanelGroup", "ResizablePanel", "ResizableHandle");
    expect(show(compose(h, module, "ResizablePanelGroup")?.children ?? [])).toBe(
      "ResizablePanel(One) ResizableHandle() ResizablePanel(Two)",
    );
  });

  it("leaves a component without parts alone", () => {
    expect(compose(h, file("Button"), "Button")).toBeUndefined();
    expect(compose(h, { Button: () => null, ButtonContent: "text" }, "Button")).toBeUndefined();
  });
});

describe("dataHint", () => {
  it("says a component needs data when its props weren't passed", () => {
    expect(dataHint("Cannot read properties of undefined (reading 'map')")).toContain("needs data");
    expect(dataHint("useRouter must be used within a Router")).toBeUndefined();
  });
});
