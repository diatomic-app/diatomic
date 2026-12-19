import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const MAX_HISTORY = 200;

/** ~/.config/diatomic/history, or under $XDG_CONFIG_HOME. */
export function historyPath(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "diatomic", "history");
}

/**
 * Load saved prompt history, most-recent-first (matching Node readline's `history` option).
 * Single-line entries are stored one per line; multiline prompts are JSON-encoded.
 */
export async function loadHistory(path = historyPath()): Promise<string[]> {
  try {
    const raw = await readFile(path, "utf8");
    const lines = raw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        if (line.startsWith('"') && line.endsWith('"')) {
          try {
            const parsed: unknown = JSON.parse(line);
            if (typeof parsed === "string") return parsed;
          } catch {
            // Fall through to raw line.
          }
        }
        return line;
      });
    return lines.slice(-MAX_HISTORY).reverse();
  } catch {
    return [];
  }
}

/** Append one prompt to persistent history, deduplicating consecutive repeats. */
export async function appendHistory(entry: string, path = historyPath()): Promise<void> {
  const trimmed = entry.trim();
  if (!trimmed) return;
  const existing = (await loadHistory(path)).reverse(); // oldest-first
  if (existing.at(-1) === trimmed) return;
  existing.push(trimmed);
  const kept = existing.slice(-MAX_HISTORY);
  const encoded = kept.map((item) => (item.includes("\n") ? JSON.stringify(item) : item));
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${encoded.join("\n")}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}
