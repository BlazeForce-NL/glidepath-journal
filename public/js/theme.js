// Run before the stylesheet so a saved choice also applies to the first paint.
(() => {
  const key = "glidepath.theme";
  const root = document.documentElement;
  const chrome = document.querySelector('meta[name="theme-color"]');
  const system = matchMedia("(prefers-color-scheme: dark)");
  const resolve = () => {
    const mode = root.dataset.appearance;
    root.dataset.theme = mode === "auto" ? (system.matches ? "dark" : "light") : mode;
    if (chrome) chrome.content = root.dataset.theme === "dark" ? "#101d2b" : "#f5f8fa";
  };
  function apply(value) {
    const mode = value === "dark" || value === "light" ? value : "auto";
    root.dataset.appearance = mode;
    resolve();
    for (const button of document.querySelectorAll("button[data-appearance]")) {
      button.setAttribute("aria-pressed", String(button.dataset.appearance === mode));
    }
  }
  let initial;
  try { initial = localStorage.getItem(key); } catch { /* Storage is optional. */ }
  apply(initial);
  system.addEventListener("change", resolve);
  window.addEventListener("pageshow", resolve);
  window.addEventListener("storage", event => {
    if (event.key === key || event.key === null) apply(event.newValue);
  });
  document.addEventListener("click", event => {
    const button = event.target.closest("button[data-appearance]");
    if (!button) return;
    apply(button.dataset.appearance);
    try { localStorage.setItem(key, root.dataset.appearance); } catch { /* Use for this page only. */ }
  });
})();
