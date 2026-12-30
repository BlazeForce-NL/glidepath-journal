// Which screens you really open: a count per day on your own server, shown and cleared here.
import { h, get, send, t, notice, fmtDate } from "../lib.js";

const U = (key, params) => t("plan.usage." + key, params);

export function screenUseCard() {
  const box = h("div", {}, h("p", { class:"muted" }, t("common.loading")));
  const status = h("div", { role:"status" });
  const change = async body => {
    status.replaceChildren();
    try { await send("POST", "/api/v1/usage", body); await draw(); }
    catch (err) { status.replaceChildren(notice(err.message, "error")); }
  };
  async function draw() {
    const d = await get("/api/v1/usage");
    const name = s => t("nav.route." + s.screen);
    const used = d.screens.filter(s => s.opens), unused = d.screens.filter(s => !s.opens);
    const on = h("input", { type:"checkbox", checked:d.enabled, onchange:() => change({ enabled:on.checked }) });
    box.replaceChildren(h("label", { class:"check" }, on, U("enabled")),
      used.length ? h("div", { class:"table-wrap" }, h("table", { class:"data" }, h("thead", {}, h("tr", {}, h("th", {}, U("screen")), h("th", { class:"num" }, U("days")), h("th", { class:"num" }, U("opens")), h("th", {}, U("last")))),
        h("tbody", {}, used.map(s => h("tr", {}, h("td", {}, name(s)), h("td", { class:"num" }, s.days), h("td", { class:"num" }, s.opens), h("td", {}, fmtDate(s.last))))))) : h("p", { class:"muted" }, U("empty")),
      used.length && unused.length ? h("p", { class:"small" }, h("strong", {}, U("unused")), " ", unused.map(name).join(", ")) : "",
      d.since ? h("p", { class:"small muted" }, U("since", { date:fmtDate(d.since) })) : "",
      d.since ? h("button", { type:"button", class:"btn ghost small", onclick:() => change({ clear:true }) }, U("clear")) : "");
  }
  const card = h("details", { class:"card", id:"screen-use", ontoggle:() => {
    if (card.open) draw().catch(err => box.replaceChildren(notice(err.message, "error")));
  } }, h("summary", {}, U("title")), h("p", { class:"small muted" }, U("hint")), box, status);
  return card;
}
