import { field, h, t, todayLocal } from "../lib.js";

// Both quick notes and the journal use the same local calendar dates.
export function dayFields(date, time, timeField = time, data = {}) {
  const whole = h("input", {type:"checkbox", checked:!!data.allDay});
  const toggle = h("label", {class:"check day-mode"}, whole, t("journal.allDay"));
  const until = h("input", {type:"date", value:data.until ?? "", max:todayLocal(), "aria-label":t("personal.until")});
  const ongoing = h("input", {type:"checkbox", checked:!!data.ongoing});
  const hint = h("small", {class:"muted wide"}, t("journal.oneDay"));
  const period = h("div", {class:"form-grid wide day-period"},
    field(t("personal.until"),until), h("label", {class:"check"}, ongoing, t("personal.ongoing")), hint);
  let allowed = false, timedPeriod = false;
  const active = () => allowed && whole.checked;
  const sync = () => {
    toggle.hidden = !allowed;
    timeField.hidden = time.disabled = active();
    time.required = !active();
    period.hidden = !active() && !timedPeriod;
    until.min = date.value;
    until.disabled = period.hidden || ongoing.checked;
    ongoing.disabled = period.hidden;
    hint.hidden = !active() || ongoing.checked || !!until.value;
    date.max = active() ? todayLocal() : "";
  };
  for (const el of [date,whole,ongoing,until]) el.addEventListener("change",sync);
  return {toggle, period, active,
    show(enabled, symptom, checked) {
      allowed = enabled;
      timedPeriod = symptom;
      if (checked != null) whole.checked = checked;
      sync();
    },
    values() {
      return {
        ...(active() ? {allDay:true} : {time:time.value,...(data.allDay ? {allDay:false} : {})}),
        ...(period.hidden ? {} : ongoing.checked ? {ongoing:1} : until.value ? {until:until.value} : {}),
      };
    },
  };
}
