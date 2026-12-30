import { h, t, get, send, fmtStamp } from "../lib.js";
import { I, clockAt } from "./insights.js";

const COOLDOWN = 60_000;

// iOS can suspend the app halfway a request, which then never answers. Without a limit the sheet would wait forever.
const within = (promise, ms = 15_000) => {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("timeout")), ms); })])
    .finally(() => clearTimeout(timer));
};

// Suunto first. With only a Garmin connected the same button syncs that one.
async function watchSync(run) {
  const all = await Promise.all(["suunto", "garmin"].map(async (brand) => ({ brand, ...(await within(get("/api/v1/" + brand + "-sync")).catch(() => null)) })));
  const on = all.filter((s) => s.connected);
  if (!on.length) {
    if (all[0].available === undefined) throw Error("offline");
    return all[0];
  }
  if (!run) return on[0];
  const done = await Promise.allSettled(on.map(async ({ brand }) => ({ brand, ...(await within(send("POST", "/api/v1/" + brand + "-sync/run"))) })));
  if (done[0].status === "rejected") throw done[0].reason;
  return done[0].value;
}

export function watchIcon() {
  return h("svg:svg", {class:"watch-icon", viewBox:"0 0 24 24", role:"img", "aria-label":I("watchRecorded")},
    h("svg:title", {}, I("watchRecorded")),
    h("svg:rect", {x:5,y:5,width:14,height:14,rx:4}),
    h("svg:path", {d:"M8 5 9 1h6l1 4M8 19l1 4h6l1-4M12 8v4l3 2"}));
}

// Sync time and measurement time are different. Only an explicit tap starts
// a sync. The status timer also notices the hourly import if glucose is idle.
// `alive` keeps the hourly check going on Today while the status itself is in a closed sheet.
export function watchStatus(pulse, refresh, alive) {
  const host = h("div", {class:"watch-status small"});
  const label = h("span");
  const help = h("span", {class:"muted", role:"status"});
  const enable = h("button", {type:"button",class:"btn ghost small",onclick:()=>pulse.click()}, I("showHeart"));
  const run = h("button", {type:"button",class:"btn secondary small",onclick:()=>check(true)});
  const settings = h("a", {href:"#/instellingen"}, t("nav.route.instellingen"));
  host.append(watchIcon(), label, enable, run, settings, help);
  let data, status, timer, coolTimer, error = false, pending = false, sequence = 0, message = "";
  function draw() {
    const on = pulse.checked;
    const zone = data.timeZone;
    const stamp = at => fmtStamp(at,"date",zone) === fmtStamp(Date.now(),"date",zone) ?
      clockAt(at,zone) : fmtStamp(at,"weekday",zone);
    const connected = !!status?.connected;
    const retry = ["login","account","storage","key"].includes(status?.error);
    const busy = pending || status?.busy;
    const wait = status?.lastAttempt ? status.lastAttempt + COOLDOWN - Date.now() : 0;
    const cooling = wait > 0 && wait <= COOLDOWN;
    clearTimeout(coolTimer);
    if (cooling) coolTimer = setTimeout(() => { if (alive()) draw(); }, wait + 100);
    label.textContent = !on ? I("heartOff") : status?.lastSuccess ? t("personal.syncLast") + " · " + stamp(status.lastSuccess) : "";
    enable.hidden = on;
    // Without a status yet the button stays: a tap checks the connection again.
    run.hidden = !on || retry || (!!status && !connected);
    run.disabled = !!(busy || cooling || status?.error === "limited");
    run.textContent = t(busy ? "personal.syncBusy" : "personal.syncRun");
    settings.hidden = !on || !status?.available || (connected && !retry);
    const note = error ? I("watchFailed") : !connected && status?.available ? I("watchConnect") :
      !busy && status?.error ? t((status.brand === "garmin" ? "watch.error." : "personal.sync_") + status.error) :
      message || (!busy && cooling ? t("personal.syncCooldown") : "");
    const next = !busy && status?.next && connected ? t("personal.syncNext") + " " + stamp(status.next) : "";
    const meta = [note, next].filter(Boolean).join(" · ");
    help.hidden = !on || !meta;
    if (help.textContent !== meta) help.textContent = meta;
  }
  async function check(manual = false) {
    clearTimeout(timer);
    if (!alive() || pending) return;
    if (!manual && document.hidden) { timer = setTimeout(check, 15000); return; }
    const id = ++sequence;
    const before = status;
    const last = data.heart?.latest?.t;
    if (manual) { pending = true; message = ""; draw(); }
    try {
      const result = await watchSync(manual);
      if (id !== sequence || !alive()) return;
      status = result;
      error = false;
      if (before && status.lastSuccess && status.lastSuccess !== before.lastSuccess) {
        message = "";
        await within(refresh()).catch(() => {});
        if (data.offline) error = true;
        else if (pulse.checked && last === data.heart?.latest?.t && before.busy) message = I("noNewHeart");
      }
    } catch { if (id === sequence) error = true; }
    finally {
      if (id === sequence && alive()) {
        pending = false;
        draw();
        if (status?.connected || error) timer = setTimeout(check, status?.busy ? 2000 : 30000);
      }
    }
  }
  return { host, start:()=>check(), update(d) {
    if (data && d.heart?.latest?.t !== data.heart?.latest?.t) message = "";
    data = d;
    draw();
  }};
}
