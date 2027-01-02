import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  dataSources,
  describeDataNeeds,
  inferDataNeeds,
  propsOf,
  routeReads,
  usagesIn,
} from "./data-needs.js";
import { saveExamples } from "./examples.js";

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-data-"));
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  return root;
}

describe("propsOf", () => {
  it("reads a React props interface and destructuring defaults", () => {
    const src = `
      interface Photo { src: string }
      interface GalleryProps {
        title: string; // heading
        photos: Photo[];
        columns?: number;
        layout: "grid" | "masonry";
      }
      export default function Gallery({ title, photos, columns = 3, layout }: GalleryProps) {}`;
    expect(propsOf(src, "Gallery")).toEqual([
      { name: "title", optional: false, type: "string" },
      { name: "photos", optional: false, type: "Photo[]" },
      { name: "columns", optional: true, type: "number", hasDefault: true },
      { name: "layout", optional: false, type: '"grid" | "masonry"' },
    ]);
  });

  it("reads inline types, arrow components and FC generics", () => {
    expect(propsOf("const Card = ({ a }: { a: string; b?: number }) => null", "Card")).toEqual([
      { name: "a", optional: false, type: "string" },
      { name: "b", optional: true, type: "number" },
    ]);
    expect(
      propsOf(
        "type BadgeProps = { tone: string }\nconst Badge: React.FC<BadgeProps> = (p) => null",
        "Badge",
      ),
    ).toEqual([{ name: "tone", optional: false, type: "string" }]);
  });

  it("reads Vue defineProps, typed and runtime", () => {
    expect(
      propsOf(
        '<script setup lang="ts">defineProps<{ title: string; items?: string[] }>()</script>',
        "X",
      ),
    ).toEqual([
      { name: "title", optional: false, type: "string" },
      { name: "items", optional: true, type: "string[]" },
    ]);
    expect(
      propsOf("defineProps({ title: { type: String, required: true }, count: Number })", "X"),
    ).toEqual([
      { name: "title", optional: false, type: "string" },
      { name: "count", optional: true, type: "number" },
    ]);
  });

  it("reads Svelte 5 $props and Svelte 4 export let", () => {
    expect(
      propsOf("let { title, size = 2 }: { title: string; size?: number } = $props();", "X"),
    ).toEqual([
      { name: "title", optional: false, type: "string" },
      { name: "size", optional: true, type: "number", hasDefault: true },
    ]);
    expect(propsOf("export let name: string;\nexport let open = false;", "X")).toEqual([
      { name: "name", optional: false, type: "string" },
      { name: "open", optional: true, hasDefault: true },
    ]);
  });
});

describe("routeReads and dataSources", () => {
  it("finds params, query values, fetches, query hooks and loaders", () => {
    const src = `
      const { album } = useParams();
      const page = searchParams.get("page");
      const { sort } = Route.useSearch();
      const q = useQuery({ queryKey: ["album", album], queryFn: () => fetch(\`/api/albums\`) });
      const res = await fetch("/api/photos");
      export async function loader() {}
      import photos from "../data/photos.json";
      import { getAlbum } from "@/lib/api";`;
    expect(routeReads(src)).toEqual({ params: ["album"], query: ["sort", "page"] });
    expect(dataSources(src).map((s) => [s.kind, s.detail, s.needsMock])).toEqual([
      ["fetch", "/api/albums", true],
      ["fetch", "/api/photos", true],
      ["query", 'queryKey ["album", album]', true],
      ["loader", "loader", true],
      ["import", 'photos from "../data/photos.json"', false],
      ["import", '{ getAlbum } from "@/lib/api"', true],
    ]);
  });
});

describe("usagesIn", () => {
  it("reads literal and expression attributes, Vue bindings, and skips handlers", () => {
    const src = `
      <Gallery title="Vancouver" columns={4} wide photos={album.photos} onClick={() => go("/")} />
      <Gallery :title="'Tokyo'" :photos="photos" @select="pick" />`;
    expect(usagesIn(src, "Gallery")).toEqual([
      {
        line: 2,
        props: {
          title: "Vancouver",
          columns: 4,
          wide: true,
          photos: { expression: "album.photos" },
        },
      },
      { line: 3, props: { title: "Tokyo", photos: { expression: "photos" } } },
    ]);
  });
});

describe("inferDataNeeds", () => {
  it("drafts an example from how the app uses the component and its data files", async () => {
    const root = await project({
      "src/components/Gallery.tsx": `
        import photos from "../data/photos.json";
        interface Props { title: string; photos: { src: string }[]; columns?: number }
        export default function Gallery({ title, photos, columns = 3 }: Props) { return null }`,
      "src/data/photos.json": JSON.stringify([
        { src: "/a.jpg" },
        { src: "/b.jpg" },
        { src: "/c.jpg" },
      ]),
      "src/pages/home.tsx": `import Gallery from "../components/Gallery";
        export default function Home() { return <Gallery title="Vancouver" photos={photos} /> }`,
    });
    const workspace = join(root, "diatomic");
    await saveExamples(workspace, {
      file: "src/components/Gallery.tsx",
      examples: [{ name: "Old" }],
    });
    const needs = await inferDataNeeds(root, "src/components/Gallery.tsx", { workspace });
    expect(needs.component).toBe("Gallery");
    expect(needs.usages).toEqual([
      {
        at: "src/pages/home.tsx:2",
        props: { title: "Vancouver", photos: { expression: "photos" } },
      },
    ]);
    expect(needs.sources[0]?.sample).toEqual([{ src: "/a.jpg" }, { src: "/b.jpg" }]);
    expect(needs.draft).toEqual({
      name: "Sample data",
      props: { title: "Vancouver", photos: [{ src: "/a.jpg" }, { src: "/b.jpg" }], columns: 3 },
    });
    expect(needs.saved.map((e) => e.name)).toEqual(["Old"]);
    expect(needs.missing).toEqual([]);
    expect(describeDataNeeds(needs)).toContain("component_examples_save");
  });

  it("follows a prop the app passes from a data file", async () => {
    const root = await project({
      "src/components/TasksTable.tsx":
        "export function TasksTable({ data }: { data: Task[] }) { return null }",
      "src/features/tasks/index.tsx": `import { TasksTable } from "../../components/TasksTable";
        import tasks from "./data/tasks.json";
        import { users } from "./data/users";
        export default () => <><TasksTable data={tasks} /><TasksTable data={users.list} /></>`,
      "src/features/tasks/data/tasks.json": JSON.stringify([
        { id: "T-1" },
        { id: "T-2" },
        { id: "T-3" },
      ]),
      "src/features/tasks/data/users.ts": "export const users = { list: [{ name: 'Ada' }] }",
    });
    const needs = await inferDataNeeds(root, "src/components/TasksTable.tsx", {
      component: "TasksTable",
    });
    expect(needs.usages.map((u) => u.from?.data?.import)).toEqual([
      "./data/tasks.json",
      "./data/users",
    ]);
    expect(needs.draft.props).toEqual({ data: [{ id: "T-1" }, { id: "T-2" }] });
    expect(describeDataNeeds(needs)).toContain('data from "./data/users"');
  });

  it("fills a page's route params and lists what needs a mock", async () => {
    const root = await project({
      "src/app/album/[slug]/page.tsx": `
        export default async function Album({ params }: { params: { slug: string } }) {
          const res = await fetch("https://api.example.com/albums");
          return null
        }`,
    });
    const needs = await inferDataNeeds(root, "src/app/album/[slug]/page.tsx");
    expect(needs.route).toBe("/album/[slug]");
    expect(needs.params).toEqual(["slug"]);
    expect(needs.draft.route).toEqual({
      path: "/album/example-slug",
      params: { slug: "example-slug" },
    });
    expect(needs.missing.join("\n")).toMatch(/route params slug/);
    expect(needs.missing.join("\n")).toMatch(/fetch https:\/\/api.example.com\/albums/);
  });

  it("resolves imported TypeScript types into draft props", async () => {
    const root = await project({
      "src/types.ts": `
        export interface Author {
          name: string;
          verified: boolean;
        }`,
      "src/components/Byline.tsx": `
        import type { Author } from "../types";
        export function Byline({ author, count }: { author: Author; count: number }) {
          return null;
        }`,
    });
    const needs = await inferDataNeeds(root, "src/components/Byline.tsx");
    expect(needs.draft.props).toEqual({
      author: { name: "Sample name", verified: false },
      count: 3,
    });
  });

  it("refuses paths outside the project", async () => {
    const root = await project({});
    await expect(inferDataNeeds(root, "../etc/passwd")).rejects.toThrow(/inside it/);
  });
});
