import { describe, expect, it } from "vitest";
import { type Owner, ownersOf, targetOf } from "./picker.js";

const known = new Set(["Button", "Card", "Page"]);
const node = (props: object = {}) => ({ parentElement: null, ...props }) as unknown as Element;
const page = { name: "Page", file: "src/Page.tsx" };
const none = () => false;

describe("what's around an element", () => {
  it("names React's components, only the project's, with their outermost element", () => {
    const button = node({ nodeType: 1 });
    const card = node({ nodeType: 1 });
    const cardFiber = {
      type: "section",
      stateNode: card,
      return: { type: { displayName: "Card" }, return: null },
    };
    const slotFiber = {
      type: { render: { name: "Slot" } },
      return: { type: { type: { name: "Unused", displayName: "Button" } }, return: cardFiber },
    };
    const fiber = {
      type: "span",
      return: { type: "button", stateNode: button, return: slotFiber },
    };
    expect(ownersOf(node({ __reactFiber$x: fiber }), known)).toEqual([
      { name: "Button", root: button },
      { name: "Card", root: card },
    ]);
  });

  it("finds Svelte's components from source files, leaving packages out", () => {
    const at = (file: string, line: number) => ({ __svelte_meta: { loc: { file, line } } });
    const section = node(at("src/Page.svelte", 2));
    const lib = node({ ...at("node_modules/ui/Box.svelte", 1), parentElement: section });
    const chip = node({ ...at("src/Chip.svelte", 3), parentElement: lib });
    const text = node({ ...at("src/Chip.svelte", 4), parentElement: chip });
    expect(ownersOf(text, known)).toEqual([
      { name: "Chip", file: "src/Chip.svelte", line: 3, root: chip },
      { name: "Page", file: "src/Page.svelte", line: 2, root: section },
    ]);
  });

  it("finds Vue's components from their instances", () => {
    const outer = { type: { __file: "/app/src/Page.vue" }, parent: null };
    const inner = { type: { __file: "/app/src/Chip.vue", __name: "Chip" }, parent: outer };
    const section = node({ __vueParentComponent: outer });
    const chip = node({ __vueParentComponent: inner, parentElement: section });
    const text = node({ __vueParentComponent: inner, parentElement: chip });
    const owners = ownersOf(text, known);
    expect(owners.map((o) => [o.name, o.root === chip, o.root === section])).toEqual([
      ["Chip", true, false],
      ["Page", false, true],
    ]);
  });
});

describe("what a click picks", () => {
  const el = node();
  const owner = (name: string, root = node(), file?: string): Owner => ({
    name,
    root,
    ...(file ? { file } : {}),
  });

  it("is the component the element is in", () => {
    const button = owner("Button");
    const target = targetOf(el, [button, owner("Page")], page, none);
    expect(target.el).toBe(button.root);
    expect(target.owner).toBe(button);
  });

  it("is the element, in the frame's own component or one that fills the frame", () => {
    const element = (owners: Owner[], fills = none) => {
      const target = targetOf(el, owners, page, fills);
      return target.el === el && target.owner === undefined;
    };
    expect(element([])).toBe(true);
    expect(element([owner("Page")])).toBe(true);
    expect(element([owner("+page", node(), "/app/src/Page.tsx")])).toBe(true);
    expect(element([owner("Card")], () => true)).toBe(true);
    // The outermost element of the frame's component is the component.
    expect(targetOf(el, [owner("Page", el)], page, none).owner?.name).toBe("Page");
  });

  it("goes inside a component that's picked already", () => {
    const button = owner("Button");
    const target = targetOf(el, [button], page, none, button.root);
    expect(target.el).toBe(el);
    expect(target.owner).toBeUndefined();
  });
});
