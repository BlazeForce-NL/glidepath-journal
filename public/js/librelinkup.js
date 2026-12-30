import { h, t, field, fmtStamp, notice } from "./lib.js";
import { has } from "./i18n.js";

const label = (key, vars) => t(`data.live.${key}`, vars);
const button = (text, click) => h("button", { class: "btn secondary", type: "button", onclick: click }, label(text));

// Never put credentials in the URL or browser storage, or replay a POST to a login redirect.
async function update(method, payload) {
  const response = await fetch("/api/v1/librelinkup", {
    method, mode: "same-origin", credentials: "same-origin", redirect: "error", cache: "no-store",
    headers: { "Content-Type": "application/json", "X-Glidepath-Action": "1" },
    body: payload && JSON.stringify(payload),
  });
  const result = await response.json();
  if (response.ok && result.ok) return null;
  const code = has(`data.live.error.${result.error}`) ? result.error : "unavailable";
  return label(`error.${code}`) + (result.retryAt ? " " + label("retry", { time: fmtStamp(result.retryAt, "weekday") }) : "");
}

export function libreCard(connection, lastAt, refresh) {
  const status = h("div", { "aria-live": "polite" });
  const card = h("section", { class: "card llu-card", "aria-labelledby": "llu-title" },
    h("h2", { id: "llu-title" }, label("title")), status);
  const secure = window.isSecureContext && connection?.canSetup;
  const run = async (method, payload) => {
    const controls = card.querySelectorAll("button,input");
    controls.forEach(el => { el.disabled = true; });
    status.replaceChildren(notice(label("checking")));
    try {
      const error = await update(method, payload);
      if (error) status.replaceChildren(notice(error, "error"));
      else {
        status.replaceChildren(notice(label(method === "POST" ? "connected" : "disconnected")));
        await refresh();
      }
    } catch { status.replaceChildren(notice(label("error.unavailable"), "error")); }
    finally { controls.forEach(el => { el.disabled = false; }); }
  };

  if (connection?.enabled) {
    const poll = connection.state;
    const actions = h("div", { class: "toolbar" }, h("a", { class: "btn", href: "#/vandaag" }, label("today")),
      button("refresh", refresh));
    if (secure) actions.append(button("remove", () => { if (confirm(label("confirm"))) void run("DELETE"); }));
    card.append(h("p", {}, label("on", { count: connection.intervalMin, minutes: connection.intervalMin })),
      h("p", { class: "small" }, label("last", { time: fmtStamp(lastAt), check: fmtStamp(poll?.lastSuccessAt) })));
    if (poll?.lastError) card.append(notice(label("failed", { time: fmtStamp(poll.nextAttemptAt) }), "warn"));
    card.append(actions);
    return card;
  }
  if (!secure) return null;
  const email = h("input", { type: "email", autocomplete: "username", required: true, maxlength: "254", autocapitalize: "none", spellcheck: "false" });
  const password = h("input", { type: "password", autocomplete: "current-password", required: true, maxlength: "1024" });
  const open = button("open", () => { open.hidden = true; form.hidden = false; email.focus(); });
  const form = h("form", { hidden: true, method: "post", onsubmit: ev => {
    ev.preventDefault();
    void run("POST", { email: email.value.trim(), password: password.value });
    password.value = "";
  } },
    h("p", {}, label("account")),
    h("div", { class: "grid grid-2" }, field(label("email"), email), field(label("password"), password)),
    h("p", { class: "muted small" }, label("storage")),
    h("div", { class: "toolbar" }, h("button", { class: "btn", type: "submit" }, label("submit")),
      button("cancel", () => { form.reset(); form.hidden = true; open.hidden = false; status.replaceChildren(); open.focus(); })));
  if (connection.locked) card.append(notice(label("locked"), "warn"));
  card.append(h("p", {}, label("intro")), open, form);
  return card;
}
