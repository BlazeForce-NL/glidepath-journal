import { h, notice, t } from "../lib.js";

const U = (key) => t("library.mealUi." + key);

// Load the catalogue and vision labels only when this feature is requested.
export function assistantButton(onSave, fromLog = false) {
  const button = h("button", { type: "button", class: fromLog ? "btn secondary small" : "btn" },
    fromLog ? U("fromLogButton") : U("describeButton"));
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const { openAssistant } = await import("./meal-assistant.js");
      if (button.isConnected) openAssistant(onSave, fromLog);
    } catch {
      button.after(notice(U("loadFailed"), "error"));
    } finally { button.disabled = false; }
  });
  return button;
}
