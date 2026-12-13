// Copy buttons. The async Clipboard API fails in some places (embedded webviews, frames,
// browsers that deny clipboard-write), so fall back to a selected textarea and
// execCommand("copy"), and if that fails too, select the command so Cmd/Ctrl+C works.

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

function selectCode(button) {
  const code = button.parentElement?.querySelector("code");
  if (!code) return;
  const range = document.createRange();
  range.selectNodeContents(code);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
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

for (const button of document.querySelectorAll("button[data-copy]")) {
  const label = button.textContent.trim();
  let timer;
  button.addEventListener("click", async () => {
    const ok = await copy(button.dataset.copy);
    if (!ok) selectCode(button);
    button.textContent = ok
      ? "Copied"
      : /Mac|iPhone|iPad/.test(navigator.userAgent)
        ? "Press ⌘C"
        : "Press Ctrl+C";
    clearTimeout(timer);
    timer = setTimeout(() => {
      button.textContent = label;
    }, 1800);
  });
}
