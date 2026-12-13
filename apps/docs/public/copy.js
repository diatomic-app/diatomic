// Adds a Copy button to every code block. The async Clipboard API fails in some places
// (embedded webviews, frames, browsers that deny clipboard-write), so fall back to a selected
// textarea and execCommand("copy"), and if that fails too, select the code for Cmd/Ctrl+C.

function legacyCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "0";
  area.style.left = "0";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  area.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

async function copy(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to the legacy path
    }
  }
  return legacyCopy(text);
}

function select(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);

for (const pre of document.querySelectorAll("pre")) {
  const code = pre.querySelector("code") ?? pre;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy";
  button.textContent = "Copy";
  let timer;
  button.addEventListener("click", async () => {
    // Lines starting with "# " are comments for the reader, not commands.
    const text = code.textContent
      .split("\n")
      .filter((line) => !line.startsWith("# "))
      .join("\n")
      .trim();
    const ok = await copy(text);
    if (!ok) select(code);
    button.textContent = ok ? "Copied" : mac ? "Press ⌘C" : "Press Ctrl+C";
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.textContent = "Copy";
    }, 1800);
  });
  // The button sits in a wrapper, not in the pre, so it stays put when long lines scroll.
  const wrap = document.createElement("div");
  wrap.className = "code";
  pre.replaceWith(wrap);
  wrap.append(pre, button);
}
