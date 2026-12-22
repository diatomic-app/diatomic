/**
 * The Markdown in an agent's reply, as HTML for the preview's chat: paragraphs, headings, lists,
 * quotes, code, tables, bold, italic, strikethrough and web links. Line breaks are kept.
 *
 * Everything else, HTML included, comes out as escaped text, and only http(s) addresses become
 * links, so a reply can't put markup or scripts in the page. Images become links, so a reply
 * can't make the page fetch anything either.
 *
 * The preview page runs this function from its source text (see canvas-client.ts), so it must not
 * use anything declared outside it.
 */
export function chatMarkdown(source: string): string {
  // Marks where finished HTML goes back in, so later rules don't read it as Markdown.
  const HOLD = "\uE000";
  const MAX_DEPTH = 8;
  const FENCE = /^ {0,3}(`{3,}|~{3,})/;
  const HEADING = /^ {0,3}#{1,6}\s+(.*?)(?:\s+#+)?\s*$/;
  const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^ {0,3}>\s?/;
  const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(?=\S)/;
  const DIVIDER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

  const esc = (s: string) =>
    s
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");

  const inline = (text: string): string => {
    const held: string[] = [];
    const hold = (html: string) => `${HOLD}${held.push(html) - 1}${HOLD}`;
    const open = (url: string) =>
      hold(`<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">`);
    const marked = text
      .replace(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/gs, (_, _ticks, code: string) =>
        hold(`<code>${esc(/^ .*\S.* $/s.test(code) ? code.slice(1, -1) : code)}</code>`),
      )
      .replace(/\\([\\`*_{}[\]()#+\-.!~|<>])/g, (_, char: string) => hold(esc(char)))
      .replace(
        /!?\[([^[\]]+)\]\(\s*([^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+"[^"]*")?\s*\)/g,
        (whole, label: string, url: string) => {
          if (url.includes(HOLD)) return whole;
          // A path in the project has nowhere to go from here, so only its name shows.
          return /^https?:\/\//i.test(url) ? open(url) + label + hold("</a>") : label;
        },
      )
      .replace(/\bhttps?:\/\/[^\s<>"'`*\uE000]+/gi, (found) => {
        const url = found.replace(/[.,;:!?)\]]+$/, "");
        return open(url) + hold(esc(url)) + hold("</a>") + found.slice(url.length);
      });
    return esc(marked)
      .replace(/\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*/gs, "<strong><em>$1</em></strong>")
      .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/gs, "<strong>$1</strong>")
      .replace(/(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)/gs, "<strong>$1</strong>")
      .replace(/(?<![\w*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\w*])/gs, "<em>$1</em>")
      .replace(/(?<!\w)_(?=[^\s_])(.+?)(?<=[^\s_])_(?!\w)/gs, "<em>$1</em>")
      .replace(/~~(?=\S)(.+?)(?<=\S)~~/gs, "<del>$1</del>")
      .replace(/\uE000(\d+)\uE000/g, (_, i: string) => held[Number(i)] ?? "")
      .replaceAll("\n", "<br>");
  };

  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\||(?<!\\)\|$/g, "")
      .split(/(?<!\\)\|/)
      .map((cell) => inline(cell.trim().replaceAll("\\|", "|")));

  const blocks = (lines: string[], depth: number): string => {
    if (depth > MAX_DEPTH) return `<p>${inline(lines.join("\n"))}</p>`;
    const at = (i: number) => lines[i] ?? "";
    const isTable = (i: number) =>
      at(i).includes("|") && at(i + 1).includes("|") && DIVIDER.test(at(i + 1));
    const startsBlock = (i: number) =>
      FENCE.test(at(i)) ||
      HEADING.test(at(i)) ||
      RULE.test(at(i)) ||
      QUOTE.test(at(i)) ||
      ITEM.test(at(i)) ||
      isTable(i);
    let html = "";
    let i = 0;
    while (i < lines.length) {
      const line = at(i);
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = FENCE.exec(line)?.[1];
      if (fence) {
        const body: string[] = [];
        // A fence that isn't closed yet, as while the reply streams in, runs to the end.
        for (i++; i < lines.length; i++) {
          const end = at(i).trim();
          if (end.startsWith(fence) && !end.replaceAll(fence.charAt(0), "")) break;
          body.push(at(i));
        }
        i++;
        html += `<pre tabindex="0"><code>${esc(body.join("\n"))}</code></pre>`;
        continue;
      }
      const heading = HEADING.exec(line);
      if (heading) {
        html += `<h4>${inline(heading[1] ?? "")}</h4>`;
        i++;
        continue;
      }
      if (RULE.test(line)) {
        html += "<hr>";
        i++;
        continue;
      }
      if (QUOTE.test(line)) {
        const body: string[] = [];
        while (i < lines.length && QUOTE.test(at(i))) body.push(at(i++).replace(QUOTE, ""));
        html += `<blockquote>${blocks(body, depth + 1)}</blockquote>`;
        continue;
      }
      if (isTable(i)) {
        const row = (tag: string, line: string) =>
          `<tr>${cells(line)
            .map((cell) => `<${tag}>${cell}</${tag}>`)
            .join("")}</tr>`;
        html += `<div class="md-table" tabindex="0"><table><thead>${row("th", line)}</thead><tbody>`;
        for (i += 2; i < lines.length && at(i).includes("|"); i++) html += row("td", at(i));
        html += "</tbody></table></div>";
        continue;
      }
      const first = ITEM.exec(line);
      if (first) {
        const ordered = /\d/.test(first[2] ?? "");
        const indent = (first[1] ?? "").length;
        html += ordered ? `<ol start="${Number.parseInt(first[2] ?? "1", 10)}">` : "<ul>";
        while (i < lines.length) {
          const item = ITEM.exec(at(i));
          if (!item || RULE.test(at(i)) || /\d/.test(item[2] ?? "") !== ordered) break;
          if ((item[1] ?? "").length < indent) break;
          const own = (item[1] ?? "").length;
          const body = [at(i++).slice(item[0].length)];
          while (i < lines.length) {
            const next = at(i);
            // Only indented text belongs to the item. Agents put the next label right under a list,
            // so unlike in standard Markdown, an unindented line ends it.
            if ((next.trim() ? next : at(i + 1)).search(/\S/) <= own) break;
            body.push(next.slice(Math.min(item[0].length, Math.max(0, next.search(/\S/)))));
            i++;
          }
          html += `<li>${blocks(body, depth + 1)}</li>`;
          // Blank lines between items don't end the list.
          let next = i;
          while (next < lines.length && !at(next).trim()) next++;
          if (next > i && ITEM.test(at(next))) i = next;
        }
        html += ordered ? "</ol>" : "</ul>";
        continue;
      }
      const body = [line.trim()];
      for (i++; i < lines.length && at(i).trim() && !startsBlock(i); i++) body.push(at(i).trim());
      html += `<p>${inline(body.join("\n"))}</p>`;
    }
    return html;
  };

  return blocks(
    source.replaceAll(HOLD, "").replace(/\r\n?/g, "\n").replaceAll("\t", "    ").split("\n"),
    0,
  );
}
