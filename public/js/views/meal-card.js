import {h,get,send,t,n,dayPartLabel,fmtDate} from "../lib.js";
import {invalidateRef} from "../ref.js";
import {openQuickLog, PART_MOMENT} from "./quicklog.js";
import {openMealForInjection} from "./meal-insulin.js";
import {savedMoment} from "./moment-actions.js";

const hiddenKey = "glidepath.hiddenMealLinks";
const linkKey = row => row.ref + "/" + row.updatedAt;
let hiddenLinks = new Set();

// The usual meal of this part of the day waits as a row in the inbox: one tap logs one portion now.
// Injections without a meal need a choice and keep their own card.
export function mealCard(refreshView, inbox, timeZone) {
  const host=h("div",{class:"meal-prompt"});
  const clock=new Intl.DateTimeFormat("en-GB",{timeZone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  let version=0, shown="", dismissed="";
  const hide=()=>{host.replaceChildren();shown="";inbox.set("meal",[]);};
  function showLinks(rows, today) {
    try { hiddenLinks = new Set(JSON.parse(localStorage.getItem(hiddenKey) || "[]")); } catch { /* Tab only. */ }
    const visible = rows.filter(row => !hiddenLinks.has(linkKey(row)));
    if (!visible.length) return false;
    const signature = JSON.stringify([today, visible]);
    if (signature === shown) return true;
    const card = row => {
      const logged = t("today.mealLink.logged", {
        product: row.product, time: row.time, units: String(row.units).replace(".", t("body.decimal")),
      });
      const label = row.date === today ? logged : fmtDate(row.date) + " · " + logged;
      const link = () => openMealForInjection(row, today, () => {
        version++;
        hide();
        savedMoment(t("today.mealLink.saved"));
        refreshView();
      }, refresh);
      const dismiss = () => {
        // Only keep references to dismissed suggestions that are still pending.
        hiddenLinks.add(linkKey(row));
        hiddenLinks = new Set(rows.map(linkKey).filter(key => hiddenLinks.has(key)));
        try { localStorage.setItem(hiddenKey, JSON.stringify([...hiddenLinks])); } catch { /* Tab only. */ }
        hide();
        void refresh();
      };
      return h("section", { class:"card fp-meal fp-link-meal", "aria-label":label },
        h("div", {}, h("h2", {}, label), h("div", { class:"small muted" }, t("today.mealLink.title"))),
        h("div", { class:"toolbar" },
          h("button", {type:"button",class:"btn",onclick:link}, t("today.mealLink.link")),
          h("button", {type:"button",class:"btn ghost",onclick:dismiss}, t("today.mealLink.hide"))));
    };
    const nodes = [card(visible[0])];
    if (visible.length > 1) nodes.push(h("details", {class:"fp-other-links"},
      h("summary", {}, t("today.mealLink.others", {count:visible.length-1})), visible.slice(1).map(card)));
    host.replaceChildren(...nodes);
    shown=signature;
    return true;
  }
  async function refresh(){
    if(!host.isConnected || document.hidden) return;
    const request=++version;
    try {
      const {suggestion:m,pending=[],today}=await get("/api/v1/meal-prompt");
      if (request!==version || !host.isConnected) return;
      if (showLinks(pending,today)) return inbox.set("meal",[]);
      if (!m) return hide();
      const key="glidepath.hideMeal."+m.part;
      try { dismissed=localStorage.getItem(key) || ""; } catch { /* Tab only. */ }
      if(dismissed===m.date+"-"+m.part) return hide();
      host.replaceChildren();
      shown="";
      const {time:_,...data}=m;
      const skip=()=>{
        dismissed=m.date+"-"+m.part;
        try { localStorage.setItem(key,dismissed); } catch { /* Tab only. */ }
      };
      inbox.set("meal",[{key:"meal:"+m.date+":"+m.part,data,title:m.name,
        facts:[dayPartLabel(m.part),t("today.prompt.portion",{carbs:(!m.complete?"≥ ":m.estimated?"≈ ":"")+n(m.carbs,1)})],
        accept:t("today.prompt.eaten"),reject:t("today.prompt.dismiss"),
        edit:h("button",{type:"button",class:"link small inbox-edit",onclick:()=>openQuickLog(refreshView,"meal",{date:m.date,time:clock.format(),meal:m})},t("today.basal.change")),
        decide:async yes=>{
          if(!yes)return skip();
          const time=clock.format();
          // The server refuses it when a meal was logged or this part of the day has passed.
          const saved=await send("POST","/api/v1/logbook",{date:m.date,time,moment:PART_MOMENT[m.part],mealId:m.id,portion:1,mealPrompt:m.part});
          invalidateRef();
          return {...saved,time};
        },
        saved:(yes,r)=>yes?{text:t("today.prompt.saved",{name:m.name,time:r.time}),target:{store:"logbook",...r},time:r.time}:{text:t("today.prompt.skipped",{name:m.name})},
        failed:e=>e.status===409?t("today.prompt.changed"):undefined,reload:refresh}]);
    } catch { if(request===version)hide(); }
  }
  const resume=()=>{
    if(!host.isConnected)document.removeEventListener("visibilitychange",resume);
    else if(document.hidden)version++;
    else void refresh();
  };
  function tick() {
    if(!host.isConnected){document.removeEventListener("visibilitychange",resume);return;}
    void refresh();
    setTimeout(tick,60000-Date.now()%60000+100);
  }
  return {host,refresh,start:()=>{document.addEventListener("visibilitychange",resume);tick();}};
}
