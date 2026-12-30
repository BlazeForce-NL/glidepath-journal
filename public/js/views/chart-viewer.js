import { h, unitLabel, fmtStamp } from "../lib.js";
import { icon, panel } from "../panel.js";
import { I } from "./insights.js";
import { selectionWindow } from "../chart-interval.js";
import { intervalCaption } from "./interval-note.js";

const F = (key, values) => I("fullChart." + key, values);
const button = (label, action, ...content) => h("button", {
  type: "button", class: "btn secondary gp-chart-action", "aria-label": label, title: label, onclick: action
}, ...content);
const clamp = (x, max) => Math.max(0, Math.min(max, x));

// Keep the scale labels next to the visible window. The scrolling SVG itself
// remains the coordinate system for taps, event hits and interval drags.
function pinScales(track, svg, focused = false) {
  const {width,height} = svg.viewBox.baseVal;
  const labels = [...svg.querySelectorAll(":scope > text:not(.tl-tick)")];
  const rightAxis = labels.some(el => el.classList.contains("sg-heart-text") && !el.classList.contains("tl-heading") && el.getAttribute("text-anchor") !== "end");
  function edge(start, end) {
    const cover = h("svg:rect",{x:start,y:27,width:end-start,height:height-50,fill:"var(--card)"});
    const group = h("svg:g", {class:"gp-chart-axis"},cover);
    for (const label of labels) {
      const x = Number(label.getAttribute("x"));
      if ((x >= start && x <= end) || (start > 0 && x >= width - 18 && label.getAttribute("text-anchor")==="end")) group.append(label);
    }
    svg.append(group);
    return group;
  }
  const left = edge(0,33), right = edge(width-(rightAxis ? 32 : focused ? 12 : 0),width);
  if (focused) return;
  const ticks = [...svg.querySelectorAll(".tl-tick")];
  function position(){
    const from = track.scrollLeft, to = from+track.clientWidth;
    left.setAttribute("transform","translate("+from+" 0)");
    right.setAttribute("transform","translate("+(to-width)+" 0)");
    for(const tick of ticks){
      const x=Number(tick.getAttribute("x"));
      tick.classList.toggle("gp-tick-cropped",x<from+20 || x>to-20);
    }
    svg.dispatchEvent(new Event("gp-pan"));
  }
  track.addEventListener("scroll",position);
  position();
}

// Zoom changes only the drawing surface. The original sensor samples, breaks,
// readings under the cursor and interval calculations keep the same time axis.
export function chartViewer({ host, plot, options, status, draw, busy }) {
  const expand = button(F("open"), () => open(), icon("expand", 19), h("span", {}, F("open")));
  expand.classList.add("gp-chart-expand");
  expand.setAttribute("aria-haspopup", "dialog");
  let view = null;
  let opening = false;

  function zoomInterval(native = true) {
    if (!view) return open(true, native);
    view.fit(true);
  }

  async function open(fitted = false, native = true) {
    if (view || opening) return;
    const origin = window.scrollY, home = location.hash, originalWidth = innerWidth;
    // Let the browser put the root in its top layer FIRST. Otherwise desktop
    // WebKit can paint it over the modal, leaving an invisible, inert chart.
    // Unsupported or denied requests still get the full app viewport.
    const root = document.documentElement;
    let ownsFullscreen = false;
    if (native && document.fullscreenEnabled && !document.fullscreenElement && root.requestFullscreen) {
      opening = true;
      try {
        await root.requestFullscreen();
        ownsFullscreen = document.fullscreenElement === root;
      } catch { /* The full-viewport dialog does not require this permission. */ }
      finally { opening = false; }
    }
    const leave = () => {
      if (ownsFullscreen && document.fullscreenElement === root) void document.exitFullscreen().catch(() => {});
    };
    if (location.hash !== home || !host.isConnected || host.hidden) { leave(); return; }
    const sheet = panel(F("title", { unit: unitLabel() }), "gp-chart-full");
    const { dialog, head, heading, content } = sheet;
    const exit = head.querySelector("button");
    exit.setAttribute("aria-label", F("close"));
    exit.title = F("close");
    const name = h("span", {class:"gp-chart-name"}, heading.textContent);
    const caption = h("span", { class: "gp-chart-period" });
    heading.replaceChildren(name, caption);
    const hint = h("p", { class:"muted small" }, F("hint"));
    const menu = h("section", { class:"gp-chart-options", "aria-label":F("options"), hidden:true });
    const layers = button(F("options"), () => {
      menu.hidden = !menu.hidden;
      layers.setAttribute("aria-expanded", String(!menu.hidden));
      if (!menu.hidden) menu.scrollTop = 0;
    }, icon("layers",18), h("span", {}, I("layers")));
    layers.setAttribute("aria-expanded","false");
    const details = button(F("detail"), () => {
      menu.hidden = true;
      layers.setAttribute("aria-expanded","false");
      if (content.scrollTop > 12) { content.scrollTop = 0; return; }
      const target = plot.querySelector(".ti-panel:not([hidden])") ??
        plot.querySelector(".tl-info.on, .sg-readout") ?? plot.querySelector(".ti-tools");
      if (target) {
        target.tabIndex = -1;
        target.focus({preventScroll:true});
        content.scrollTop += target.getBoundingClientRect().top - content.getBoundingClientRect().top;
      }
    }, icon("down",18), h("span", {}, F("detail")));
    content.addEventListener("scroll", () => {
      const scrolled = content.scrollTop > 12;
      const label = scrolled ? F("back") : F("detail");
      details.setAttribute("aria-label",label);
      details.title = label;
      details.querySelector("span").textContent = label;
      details.querySelector("svg").classList.toggle("gp-chart-up",scrolled);
    });
    const pick = h("div", { class:"gp-chart-pick" });
    const factor = h("span");
    const zoom = button("", () => {
      const current = view;
      if (current.fitted) { current.fit(false); return; }
      // Anchor the new window at a selected interval, a reading or the visible centre.
      const indicator = plot.querySelector(".ti-bounds .ti-area, svg.tl-inspecting:not(.ti-selecting) .tl-guide") ??
        (current.zoom === 1 ? plot.querySelector(".moment-start, .tl-probe[visibility=visible] .tl-guide") ?? plot.querySelector(".curve-last") : null);
      const track = plot.querySelector(".gp-chart-track");
      if (indicator && track && indicator.getBoundingClientRect().height > 0) {
        const pos = indicator.getBoundingClientRect(), box = track.getBoundingClientRect();
        const mid = pos.left + pos.width / 2 - box.left;
        if (mid >= 0 && mid <= box.width) current.center = (track.scrollLeft + mid) / track.scrollWidth;
      }
      current.zoom = current.zoom === 4 ? 1 : current.zoom * 2;
      labelZoom();
      content.scrollTop = 0;
      draw();
    }, icon("find",18), factor);
    const bar = h("div", { class:"gp-chart-actions" }, zoom, pick, layers, details);
    head.insertBefore(bar, exit);
    const pan = h("input", { type:"range", min:0, max:1000, step:1, "aria-label":F("pan"),
      oninput:() => move(pan.valueAsNumber / 1000) });
    const step = direction => move(pan.valueAsNumber / 1000 + direction * .75 / (view.zoom - 1));
    const earlier = button(F("earlier"), () => step(-1), icon("back",19));
    const later = button(F("later"), () => step(1), icon("next",19));
    const panning = h("div", { class:"gp-chart-pan" }, earlier, pan, later);
    content.before(menu, panning);
    // Keep each live card in the router. Borrow the existing controls and plot
    // instead of making a second chart with a second refresh cycle.
    const restore = [];
    function take(node, target) {
      if (!node?.parentNode) return;
      const slot = h("div", { class:"gp-chart-placeholder", "aria-hidden":"true" });
      slot.style.height = node.offsetHeight + "px";
      node.replaceWith(slot);
      target.append(node);
      restore.push(() => slot.replaceWith(node));
    }
    const body = h("div",{ class:host.matches(".sg-timeline") ? "sg-timeline" : "gp-history" });
    content.append(body);
    for (const node of options) take(node, menu);
    take(status, body);
    take(plot, body);
    menu.append(hint);
    const current = view = { body, content, name, caption, pick, pan, earlier, later, zoom:1, center:.5, details, zoomButton:zoom, panning, fitted, fit, labelZoom };
    function fit(on) {
      current.fitted = on;
      current.zoom = 1;
      current.center = .5;
      menu.hidden = true;
      layers.setAttribute("aria-expanded","false");
      labelZoom();
      draw();
      // Focusing a preset below the fold may have scrolled the dialog too.
      dialog.scrollTop = 0;
      content.scrollTop = 0;
      zoom.focus({preventScroll:true});
    }
    // The sample slider, extreme buttons and keyboard navigation can select
    // a point that was off screen. Keep it visible without moving a drag.
    const reveal = event => {
      if (current.zoom === 1 || !event.target.closest(".gp-scrub, .gp-extreme, .sg-jump, .sg-record, .tl-mark, .ti-preset")) return;
      const { track } = current;
      const point = track?.querySelector(".ti-bounds .ti-area, svg:not(.ti-selecting) .tl-probe .tl-guide");
      if (!point) return;
      const at = point.getBoundingClientRect(), box = track.getBoundingClientRect();
      const offset = at.left + at.width/2 - box.left;
      if (offset < 36 || offset > box.width - 36) move((track.scrollLeft + offset - box.width/2)/(track.scrollWidth - track.clientWidth));
    };
    for (const event of ["click","input","focusin"]) body.addEventListener(event,reveal);
    function labelZoom() {
      const z = current.zoom;
      const label = current.fitted ? I("selection.overview") : F("zoom", {zoom:z, next:z === 4 ? 1 : z * 2});
      zoom.title = label;
      zoom.setAttribute("aria-label", label);
      factor.textContent = current.fitted ? label : z + "×";
      dialog.classList.toggle("gp-chart-fitted", current.fitted);
      hint.textContent = current.fitted ? I("selection.zoomHint") : F("hint");
      panning.hidden = z === 1;
    }
    labelZoom();
    let pending = 0;
    const resize = () => {
      if (view !== current || !dialog.open) return;
      if (!host.isConnected || host.hidden) { sheet.close(); return; }
      if (!pending) pending = requestAnimationFrame(() => {
        pending = 0;
        if (view !== current || !dialog.open) return;
        if (busy()) { resize(); return; }
        const { width, height } = current;
        const next = size();
        if (width !== next.width || height !== next.height) draw();
      });
    };
    const observer = new ResizeObserver(resize);
    const changed = () => {
      if (document.fullscreenElement !== root) sheet.close();
    };
    if (ownsFullscreen) document.addEventListener("fullscreenchange", changed);
    dialog.addEventListener("close", () => {
      observer.disconnect();
      cancelAnimationFrame(pending);
      document.removeEventListener("fullscreenchange", changed);
      leave();
      view = null;
      for (const putBack of restore) putBack();
      if (!host.isConnected || host.hidden) return;
      draw();
      if (location.hash !== home) return;
      const trigger = fitted ? plot.querySelector(".ti-zoom:not([hidden])") ?? expand : expand;
      trigger.focus({ preventScroll:true });
      if (originalWidth === innerWidth) window.scrollTo({top:origin, behavior:"instant"});
      else expand.scrollIntoView({block:"center", behavior:"instant"});
    }, {once:true});
    sheet.open(fitted ? zoom : exit);
    observer.observe(content);
    observer.observe(host);
    draw();
  }

  function size(data, interval) {
    if (!view) return null;
    if (data) {
      view.window = view.fitted && selectionWindow(data, interval);
      if (view.fitted && !view.window) {
        view.fitted = false;
        view.labelZoom();
      }
    }
    const {content, zoom} = view;
    const width = Math.max(150, plot.clientWidth);
    const height = Math.max(195, content.clientHeight - (content.clientHeight < 405 ? 10 : 94));
    Object.assign(view,{width,height});
    return {width,height,zoom,focus:view.window};
  }

  function move(fraction) {
    const {track, zoom} = view;
    if (!track || zoom === 1) return;
    track.scrollLeft = Math.round((track.scrollWidth - track.clientWidth) * clamp(fraction, 1));
    syncPan();
  }

  function syncPan() {
    if (!view?.track) return;
    const {track, pan, earlier, later} = view;
    const portion = track.scrollLeft / Math.max(1,track.scrollWidth-track.clientWidth);
    pan.value = String(Math.round(portion * 1000));
    earlier.disabled = portion === 0;
    later.disabled = portion === 1;
    view.center = (track.scrollLeft + track.clientWidth / 2) / track.scrollWidth;
  }

  function update(data) {
    const tools = plot.querySelector(".ti-tools");
    if (!view) {
      tools?.append(expand);
      return;
    }
    const {body, caption, pick, details, zoom} = view;
    body.classList.toggle("sg-overlay",host.classList.contains("sg-overlay"));
    const stamp = at => fmtStamp(at, "weekday", data.timeZone);
    const focus = view.window;
    caption.textContent = focus ? intervalCaption(focus.start, focus.end, data.timeZone)
      : stamp(data.from) + " – " + stamp(data.to);
    const name = focus && plot.querySelector(".ti-entry strong")?.textContent;
    view.name.textContent = [F("title", {unit:unitLabel()}), name].filter(Boolean).join(" · ");
    const toggle = tools?.querySelector(".ti-toggle");
    const focused = pick.contains(document.activeElement);
    pick.replaceChildren(...(toggle ? [toggle] : []));
    if (focused && toggle) toggle.focus({preventScroll:true});
    const svg = plot.querySelector(".tl-probe")?.ownerSVGElement;
    details.disabled = view.zoomButton.disabled = !svg;
    view.panning.hidden = !svg || zoom===1;
    if (!svg) return;
    const tube = svg.parentElement.matches(".rc-with-tube");
    const track = view.track = h("div", {class:"gp-chart-track"});
    if (tube) track.style.flexGrow = String(svg.viewBox.baseVal.width / zoom);
    svg.replaceWith(track);
    track.append(svg);
    svg.style.width = (100 * zoom) + "%";
    if (focus) { pinScales(track, svg, true); return; }
    if (zoom === 1) { view.center = .5; return; }
    track.addEventListener("scroll", syncPan);
    move((view.center * zoom - .5) / (zoom - 1));
    pinScales(track,svg);
  }
  return { size, update, zoomInterval };
}
