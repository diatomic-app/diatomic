/**
 * What's under the pointer in a live frame: the project's own component there, or the element
 * when the pointer is on something the frame's own component draws. The canvas asks (its Select
 * and Comment tools), and a right-click in the frame offers. The canvas draws the outline; this
 * only answers, and keeps saying where the picked element is while it moves.
 *
 * Components are found from what each framework's dev build leaves on its elements: React's
 * fibers, Vue's component instances and Svelte's source locations. Solid and Preact leave
 * nothing, so there it's always the element.
 */

/** One component around an element. */
export interface Owner {
  name: string;
  file?: string;
  line?: number;
  /** The component's outermost element around the one it was found from. */
  root: Element;
}

/** What the canvas is told about a picked component or element. */
export interface Pick {
  kind: "component" | "element";
  /** The component's name, or the element's tag. */
  name: string;
  file?: string;
  line?: number;
  /** The element's label or text, shortened. */
  text: string;
  /** Finds the element again after the frame reloads. */
  selector: string;
  /** Where it is in the frame's window. */
  rect: { x: number; y: number; width: number; height: number };
}

/** The frame's component, and the names that count as the project's components. */
export interface PickContext {
  name: string;
  file: string;
  known: ReadonlySet<string>;
}

// biome-ignore lint/suspicious/noExplicitAny: framework internals, untyped here.
type Any = any;

const nameOfType = (type: Any): string => {
  if (typeof type === "function") return type.displayName || type.name || "";
  if (type && typeof type === "object")
    return type.displayName || nameOfType(type.type ?? type.render);
  return "";
};

/** React names its components but not their files, so only names the canvas knows count. */
function reactOwners(el: Element, known: ReadonlySet<string>): Owner[] {
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
  const out: Owner[] = [];
  let root = el;
  for (let fiber = key ? (el as Any)[key] : undefined; fiber; fiber = fiber.return) {
    if (typeof fiber.type === "string") {
      if (fiber.stateNode?.nodeType === 1) root = fiber.stateNode;
      continue;
    }
    const name = nameOfType(fiber.type);
    if (name && known.has(name)) out.push({ name, root });
  }
  return out;
}

const fromProject = (file: unknown): file is string =>
  typeof file === "string" && file !== "" && !/[\\/]node_modules[\\/]|^node_modules/.test(file);

const nameOfFile = (file: string): string =>
  (file.split(/[\\/]/).pop() ?? file).replace(/\.\w+$/, "");

function vueOwners(el: Element): Owner[] {
  const out: Owner[] = [];
  const within = (node: Any, instance: Any): boolean => {
    for (let i = node?.__vueParentComponent; i; i = i.parent) if (i === instance) return true;
    return false;
  };
  for (let i = (el as Any).__vueParentComponent; i; i = i.parent) {
    const file = i.type?.__file;
    if (!fromProject(file)) continue;
    let root = el;
    while (root.parentElement && within(root.parentElement, i)) root = root.parentElement;
    out.push({ name: i.type.name || i.type.__name || nameOfFile(file), file, root });
  }
  return out;
}

function svelteOwners(el: Element): Owner[] {
  const out = new Map<string, Owner>();
  for (let node: Element | null = el; node; node = node.parentElement) {
    const loc = (node as Any).__svelte_meta?.loc;
    if (!fromProject(loc?.file)) continue;
    // Each file's outermost element: a later one replaces it.
    const owner = out.get(loc.file);
    if (owner) Object.assign(owner, { root: node, line: loc.line });
    else
      out.set(loc.file, { name: nameOfFile(loc.file), file: loc.file, line: loc.line, root: node });
  }
  return [...out.values()];
}

/** The project's components around an element, innermost first. */
export function ownersOf(el: Element, known: ReadonlySet<string>): Owner[] {
  const react = reactOwners(el, known);
  if (react.length) return react;
  const vue = vueOwners(el);
  return vue.length ? vue : svelteOwners(el);
}

const sameFile = (a: string | undefined, b: string): boolean => {
  const path = (a ?? "").replace(/\\/g, "/");
  return b !== "" && (path === b || path.endsWith(`/${b}`) || b.endsWith(`/${path}`));
};

/**
 * What a click on an element picks. The component it's in, unless that's the frame's own
 * component or fills the frame: picking those would always give the whole frame, so it's the
 * element. `inside` goes past the component to the element, for a second click on it.
 */
export function targetOf(
  el: Element,
  owners: Owner[],
  context: { name: string; file: string },
  fills: (root: Element) => boolean,
  inside?: Element,
): { el: Element; owner?: Owner } {
  const owner = owners[0];
  if (!owner) return { el };
  if (owner.root === el) return { el, owner };
  const own = owner.name === context.name || sameFile(owner.file, context.file);
  if (own || owner.root === inside || fills(owner.root)) return { el };
  return { el: owner.root, owner };
}

function shorten(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Where an element is, as a path of child positions from the page's body. */
export function selectorOf(el: Element): string {
  const path: string[] = [];
  for (let node: Element | null = el; node && node.tagName !== "BODY"; node = node.parentElement) {
    const parent: Element | null = node.parentElement;
    if (!parent) break;
    const at = Array.from(parent.children).indexOf(node) + 1;
    path.unshift(`${node.tagName.toLowerCase()}:nth-child(${at})`);
  }
  return `body > ${path.join(" > ")}`;
}

/** Answer the canvas's questions about this frame. Does nothing until the canvas says hello. */
export function startPicking(): void {
  let context: PickContext | undefined;
  let current: { el: Element; owner?: Owner } | undefined;
  let following = 0;
  let last = "";
  let place = { selector: "", name: "" };
  let finding = 0;

  const describe = ({ el, owner }: { el: Element; owner?: Owner }): Pick => {
    const box = el.getBoundingClientRect();
    // An element is described by the nearest source line, when the framework has one.
    const loc = (el as Any).__svelte_meta?.loc;
    const near = owner ?? ownersOf(el, context?.known ?? new Set())[0];
    const file = near?.file;
    const line = loc && loc.file === file ? loc.line : near?.line;
    return {
      kind: owner ? "component" : "element",
      name: owner ? owner.name : el.tagName.toLowerCase(),
      ...(file ? { file } : {}),
      ...(line ? { line } : {}),
      text: shorten(
        // biome-ignore lint/performance/useDomNodeTextContent: textContent runs separate lines together.
        el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.textContent || "",
        60,
      ),
      selector: selectorOf(el),
      rect: { x: box.x, y: box.y, width: box.width, height: box.height },
    };
  };
  const answer = (how: string, target: typeof current, extra: object = {}) =>
    parent.postMessage(
      { type: "diatomic:picked", how, pick: target ? describe(target) : null, ...extra },
      "*",
    );

  // The example's own content, or an overlay it opened: not the frame's captions and spacing.
  const pickable = (el: Element): boolean =>
    el !== document.body &&
    el !== document.documentElement &&
    !el.matches(".dt-slot,.dt-page,.dt-error") &&
    (!document.getElementById("root")?.contains(el) || Boolean(el.closest(".dt-slot,.dt-page")));

  const at = (x: number, y: number, deeper: boolean): typeof current => {
    let el = document.elementFromPoint(x, y);
    if (!el || !context) return undefined;
    // An icon is one thing, whichever of its lines the pointer is on.
    el = el.closest("svg") ?? el;
    if (!pickable(el)) return undefined;
    const fills = (root: Element) => {
      const box = root.getBoundingClientRect();
      // A component's window is larger than the part that shows, which is its examples.
      const shown = document.querySelector<HTMLElement>(".dt-grid");
      const area = shown
        ? shown.offsetWidth * shown.offsetHeight
        : window.innerWidth * window.innerHeight;
      return box.width * box.height > area * 0.9;
    };
    return targetOf(
      el,
      ownersOf(el, context.known),
      context,
      fills,
      deeper ? current?.el : undefined,
    );
  };

  // Say where the picked element is whenever it moves: a scroll, an animation, a new size.
  const follow = () => {
    cancelAnimationFrame(following);
    if (!current) return;
    if (!current.el.isConnected) {
      // Replaced in place (hot reload, a new key): look for what took its place.
      current = undefined;
      find(place.selector, place.name);
      return;
    }
    const box = current.el.getBoundingClientRect();
    const now = `${box.x} ${box.y} ${box.width} ${box.height}`;
    if (now !== last) {
      if (last) answer("move", current);
      last = now;
    }
    following = requestAnimationFrame(follow);
  };
  const choose = (target: typeof current) => {
    current = target;
    last = "";
    clearInterval(finding);
    if (target)
      place = {
        selector: selectorOf(target.el),
        name: target.owner?.name ?? target.el.tagName.toLowerCase(),
      };
    follow();
  };
  // Pick what's at a place again. Its component may take a moment to render.
  const find = (selector: string, name: string) => {
    let tries = 0;
    clearInterval(finding);
    finding = window.setInterval(() => {
      const el = document.querySelector(selector);
      const owner =
        el && context ? ownersOf(el, context.known).find((o) => o.root === el) : undefined;
      if (el && pickable(el) && (owner?.name === name || el.tagName.toLowerCase() === name)) {
        choose(owner?.name === name ? { el, owner } : { el });
        answer("move", current);
      } else if (++tries > 30) {
        clearInterval(finding);
        answer("gone", undefined);
      }
    }, 100);
  };

  window.addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const msg = e.data as Any;
    if (msg?.type === "diatomic:pick-start") {
      context = {
        name: String(msg.name ?? ""),
        file: String(msg.file ?? ""),
        known: new Set(Array.isArray(msg.known) ? msg.known : []),
      };
    } else if (msg?.type === "diatomic:pick" && context) {
      const target = at(msg.x, msg.y, msg.how === "hover" || msg.how === "select");
      if (msg.how !== "hover") choose(target);
      answer(msg.how, target);
    } else if (msg?.type === "diatomic:pick-parent" && context && current) {
      const up = current.el.parentElement;
      if (!up || !pickable(up)) return;
      const owner = ownersOf(up, context.known).find((o) => o.root === up);
      choose(owner ? { el: up, owner } : { el: up });
      answer("parent", current);
    } else if (msg?.type === "diatomic:pick-clear") {
      choose(undefined);
    } else if (msg?.type === "diatomic:pick-find" && context) {
      find(String(msg.selector), String(msg.name));
    }
  });

  // A component with its own context menu keeps it, and Shift gives the browser's.
  window.addEventListener("contextmenu", (e) => {
    if (!context || e.defaultPrevented || e.shiftKey) return;
    e.preventDefault();
    const target = at(e.clientX, e.clientY, false);
    choose(target);
    answer("menu", target, { x: e.clientX, y: e.clientY });
  });

  parent.postMessage({ type: "diatomic:pick-ready" }, "*");
}
