import { describe, expect, it } from "vitest";
import { CANVAS_SCRIPT } from "./canvas-client.js";
import { chatMarkdown } from "./chat-markdown.js";

describe("chat markdown", () => {
  it("formats bold, italic, strikethrough and code", () => {
    expect(chatMarkdown("**Not done:** run `npm --prefix * test` *now*, ~~later~~")).toBe(
      "<p><strong>Not done:</strong> run <code>npm --prefix * test</code> <em>now</em>, <del>later</del></p>",
    );
    expect(chatMarkdown("***both***")).toBe("<p><strong><em>both</em></strong></p>");
  });

  it("leaves names, sums and unfinished marks alone", () => {
    for (const text of ["use snake_case_names", "2 * 3 * 4", "**still typ", "a `half"]) {
      expect(chatMarkdown(text)).toBe(`<p>${text}</p>`);
    }
    expect(chatMarkdown("\\*plain\\*")).toBe("<p>*plain*</p>");
  });

  it("keeps line breaks and splits paragraphs", () => {
    expect(chatMarkdown("one\ntwo\n\nthree")).toBe("<p>one<br>two</p><p>three</p>");
  });

  it("renders lists, nested and numbered", () => {
    expect(chatMarkdown("**Pick:**\n- a\n  1. x\n  2. y\n- b\n\nEnd")).toBe(
      '<p><strong>Pick:</strong></p><ul><li><p>a</p><ol start="1"><li><p>x</p></li><li><p>y</p></li></ol></li><li><p>b</p></li></ul><p>End</p>',
    );
    expect(chatMarkdown("3. c\n\n4. d")).toBe(
      '<ol start="3"><li><p>c</p></li><li><p>d</p></li></ol>',
    );
  });

  it("ends a list at the next label", () => {
    expect(chatMarkdown("**In:**\n- a\n  more\n**Out:**\n- b")).toBe(
      "<p><strong>In:</strong></p><ul><li><p>a<br>more</p></li></ul><p><strong>Out:</strong></p><ul><li><p>b</p></li></ul>",
    );
  });

  it("renders blocks inside a quote", () => {
    expect(chatMarkdown("> **Goal:** softer\n> - one\n>\n> OK?")).toBe(
      "<blockquote><p><strong>Goal:</strong> softer</p><ul><li><p>one</p></li></ul><p>OK?</p></blockquote>",
    );
  });

  it("renders code blocks as they are, closed or still streaming", () => {
    const code = '<pre tabindex="0"><code>a **b**\n  &lt;i&gt;</code></pre>';
    expect(chatMarkdown("```html\na **b**\n  <i>\n```")).toBe(code);
    expect(chatMarkdown("```html\na **b**\n  <i>")).toBe(code);
  });

  it("renders headings, rules and tables", () => {
    expect(chatMarkdown("## Next\n---")).toBe("<h4>Next</h4><hr>");
    expect(chatMarkdown("| a | b |\n|---|:-:|\n| `1` | 2 |")).toBe(
      '<div class="md-table" tabindex="0"><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td><code>1</code></td><td>2</td></tr></tbody></table></div>',
    );
  });

  it("links web addresses only", () => {
    const a = (url: string, label: string) =>
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    expect(chatMarkdown("[docs](https://a.dev/x_y_z) and https://b.dev/?a=1&b=2.")).toBe(
      `<p>${a("https://a.dev/x_y_z", "docs")} and ${a("https://b.dev/?a=1&amp;b=2", "https://b.dev/?a=1&amp;b=2")}.</p>`,
    );
    expect(chatMarkdown("[x](javascript:alert(1)) [Card](src/Card.svelte)")).toBe("<p>x Card</p>");
    expect(chatMarkdown("![shot](https://a.dev/s.png)")).toBe(
      `<p>${a("https://a.dev/s.png", "shot")}</p>`,
    );
  });

  it("never lets a reply add markup", () => {
    for (const text of [
      "<img src=x onerror=alert(1)>",
      "`<script>`",
      "- <b onclick=x>",
      "```\n</code><script>\n```",
      '[a](https://x.dev/"onmouseover="alert(1))',
      'https://x.dev/"onmouseover="alert(1)',
      "\uE0000\uE000<i>",
    ]) {
      const html = chatMarkdown(text);
      expect(html).not.toMatch(/<(img|script|b|i)\b/);
      expect(html).not.toMatch(/<a [^>]*"onmouseover/);
    }
  });

  it("copes with deep nesting", () => {
    expect(chatMarkdown(`${"> ".repeat(5000)}x`)).toContain("x");
  });

  it("works from its source text, as the preview page runs it", () => {
    const run = new Function(`return (${chatMarkdown.toString()})`)() as typeof chatMarkdown;
    expect(run("**a** `b`")).toBe(chatMarkdown("**a** `b`"));
    expect(CANVAS_SCRIPT).toContain(chatMarkdown.toString());
    expect(CANVAS_SCRIPT).not.toMatch(/<\/script/i);
    expect(() => new Function(CANVAS_SCRIPT)).not.toThrow();
  });
});
