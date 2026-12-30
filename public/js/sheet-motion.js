// Only navigation pickers opt in. Forms, charts and the rest of the sheet keep
// their native gestures. Closing still goes through panel() and the native dialog.
export function draggablePicker({dialog, head, close}) {
  const phone = matchMedia("(max-width: 699px)");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  head.classList.add("gp-grip");
  let frame = 0, drag = null, offset = 0;

  function move(y) {
    offset = y;
    dialog.style.transform = y ? `translateY(${y}px)` : "";
  }

  // Analytic critically damped spring, in pixels and seconds. Use the actual
  // frame time so 60 and 120 Hz devices follow the same path.
  function settle(dismiss = false, velocity = 0) {
    cancelAnimationFrame(frame);
    const target = dismiss ? innerHeight - dialog.getBoundingClientRect().top + offset : 0;
    const start = performance.now(), displacement = offset - target;
    const rate = 24;
    function tick(now) {
      if (!dialog.open) return;
      const t = Math.max(0, now - start) / 1000;
      const y = target + (displacement + (velocity + rate * displacement) * t) * Math.exp(-rate * t);
      if (reduced.matches || !phone.matches || t > .45 ||
          (t > .08 && Math.abs(y - target) < .5)) {
        if (dismiss) close();
        move(0);
        return;
      }
      move(Math.max(0, y));
      frame = requestAnimationFrame(tick);
    }
    tick(start);
  }

  head.addEventListener("pointerdown", e => {
    if (!phone.matches || !e.isPrimary || e.button !== 0 || e.target.closest("button")) return;
    cancelAnimationFrame(frame);
    head.setPointerCapture(e.pointerId);
    drag = { id:e.pointerId, origin:e.clientY - offset, height:dialog.offsetHeight, samples:[] };
    sample(e);
  });

  function sample(e) {
    const y = Math.max(0, e.clientY - drag.origin);
    const points = drag.samples;
    points.push({ y, time:e.timeStamp });
    while (points.length > 1 && e.timeStamp - points[0].time > 90) points.shift();
    return y;
  }
  head.addEventListener("pointermove", e => {
    if (drag?.id === e.pointerId) move(sample(e));
  });
  head.addEventListener("pointerup", e => {
    if (drag?.id !== e.pointerId) return;
    const y = sample(e), first = drag.samples[0];
    const dt = e.timeStamp - first.time;
    const speed = dt < 8 ? 0 : Math.max(-3200, Math.min(3200, (y - first.y) * 1000 / dt));
    // A flick can finish a dismissal. A tap, pause or upward reversal cannot.
    const dismiss = y > 24 && y + speed * .20 > drag.height * .45;
    move(y);
    drag = null;
    settle(dismiss, speed);
  });
  function reset() {
    drag = null;
    cancelAnimationFrame(frame);
    move(0);
  }
  function cancel(e) {
    if (drag?.id !== e.pointerId) return;
    drag = null;
    settle();
  }
  head.addEventListener("pointercancel", cancel);
  head.addEventListener("lostpointercapture", cancel);
  phone.addEventListener("change", reset);
  dialog.addEventListener("close", () => {
    reset();
    phone.removeEventListener("change", reset);
  }, { once:true });
  if (phone.matches && !reduced.matches) {
    move(28);
    settle();
  }
}
