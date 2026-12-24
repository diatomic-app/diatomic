import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** What a turn changed, as two trees of the project's files. */
export interface TurnChanges {
  before: string;
  after: string;
  files: string[];
}

/**
 * Remembers the project's files around a turn, so the turn can be undone. Uses git
 * with an index and an object store of its own, so the person's repository is only ever read, and
 * files git ignores aren't covered. Without git there's no undo.
 */
export class Snapshots {
  private store: Promise<{ objects: string; shared: string }> | undefined;

  constructor(private cwd: string) {}

  /** A folder for new objects, next to the repository's own, which are read from where they are. */
  private objects() {
    this.store ??= (async () => ({
      shared: await this.path("objects"),
      objects: await mkdtemp(join(tmpdir(), "diatomic-undo-")),
    }))();
    return this.store;
  }

  private async path(name: string): Promise<string> {
    const { stdout } = await run(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-path", name],
      { cwd: this.cwd, timeout: 30_000 },
    );
    return stdout.trim();
  }

  private async git(args: string[], index?: string): Promise<string> {
    const { objects, shared } = await this.objects();
    const { stdout } = await run("git", ["-c", "core.quotePath=false", ...args], {
      cwd: this.cwd,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 30_000,
      env: {
        ...process.env,
        GIT_OBJECT_DIRECTORY: objects,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: shared,
        ...(index ? { GIT_INDEX_FILE: index } : {}),
      },
    });
    return stdout;
  }

  /**
   * Copy the index with its time kept. Git rereads files as new as their index, because a change
   * in the same second can leave a file's size and time as they were. A newer copy would hide it.
   */
  private async copyIndex(from: string, to: string): Promise<void> {
    const { atime, mtime } = await stat(from);
    await copyFile(from, to);
    await utimes(to, atime, mtime);
  }

  /** The project's files as they are now: a tree id, or undefined when git can't say. */
  async take(): Promise<string | undefined> {
    let dir: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), "diatomic-undo-"));
      const index = join(dir, "index");
      // Starting from the real index saves reading files that haven't changed.
      await this.copyIndex(await this.path("index"), index).catch(() => {});
      await this.git(["add", "--all", "--", "."], index);
      return (await this.git(["write-tree"], index)).trim();
    } catch {
      return undefined;
    } finally {
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  }

  /** The files under the project that differ between two trees, relative to it. */
  private async diff(a: string, b: string): Promise<string[]> {
    const out = await this.git(["diff", "--name-only", "--no-renames", "--relative", "-z", a, b]);
    return out.split("\0").filter(Boolean);
  }

  async changes(before: string | undefined): Promise<TurnChanges | undefined> {
    if (!before) return undefined;
    const after = await this.take();
    if (!after || after === before) return undefined;
    const files = await this.diff(before, after);
    return files.length ? { before, after, files } : undefined;
  }

  /**
   * Put the files a turn changed back as they were. A file that has changed again since is left
   * alone, so later work is never lost.
   */
  async undo(turn: TurnChanges): Promise<{ restored: string[]; skipped: string[] }> {
    const now = await this.take();
    if (!now) throw new Error("Couldn't read the project's files with git.");
    const touched = new Set(await this.diff(turn.after, now));
    const restored = turn.files.filter((f) => !touched.has(f));
    const skipped = turn.files.filter((f) => touched.has(f));
    if (restored.length) {
      const existed = new Set(
        (await this.git(["ls-tree", "-r", "-z", "--name-only", turn.before]))
          .split("\0")
          .filter(Boolean),
      );
      const back = restored.filter((f) => existed.has(f));
      const dir = await mkdtemp(join(tmpdir(), "diatomic-undo-"));
      try {
        const index = join(dir, "index");
        await this.git(["read-tree", turn.before], index);
        if (back.length) await this.git(["checkout-index", "--force", "--", ...back], index);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      // Files the turn created.
      for (const f of restored) if (!existed.has(f)) await rm(join(this.cwd, f), { force: true });
    }
    return { restored, skipped };
  }

  /** Forget every snapshot. */
  async close(): Promise<void> {
    const store = await this.store?.catch(() => undefined);
    this.store = undefined;
    if (store) await rm(store.objects, { recursive: true, force: true });
  }
}
