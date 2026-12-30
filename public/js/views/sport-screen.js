import { h, get, send, t, n, gl, unitLabel, fmtStamp, notice } from "../lib.js";
import { getLang, fromMgdl, locale } from "../i18n.js";

const L=(nl,en)=>getLang()==="nl"?nl:en;
const line=(...s)=>h("p",{class:"small muted"},...s);
const button=(text,action,attrs={})=>h("button",{type:"button",class:"btn secondary small",onclick:action,...attrs},text);
const route="/api/v1/sport-screen";
const display="#/vandaag?mode=screen";
const minute=60000;
const time=(at,tz)=>new Intl.DateTimeFormat(locale(),
  {timeZone:tz,hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(at);
export function signalText(state) {
  const keys={
    current:L("Actueel","Current"),
    disabled:L("LibreLinkUp staat uit","LibreLinkUp is off"),
    waiting:L("Eerste controle loopt","Waiting for first check"),
    loading:L("Verbinding controleren…","Checking connection…"),
    offline:L("Dit apparaat is offline","This device is offline"),
    unreachable:L("GlidePath reageert niet","GlidePath is not responding"),
    login:L("Meld opnieuw aan bij GlidePath","Sign in to GlidePath again"),
    sync_failed:L("Ophalen bij LibreLinkUp mislukt","LibreLinkUp sync failed"),
    sync_late:L("Controle door GlidePath is te oud","GlidePath check overdue"),
    stale:L("LibreLinkUp reageert, maar de meting is te oud","LibreLinkUp responded but the reading is old"),
    missing:L("Geen recente minuutmetingen ontvangen","No recent minute readings"),
    conflict:L("Tegenstrijdige sensormetingen","Conflicting sensor readings"),
    clock:L("Controleer de klok van je toestel","Check the clock on your device"),
    closed:L("Tweede scherm staat uit","Second screen is off"),
    limited:L("Even wachten met verversen","Please wait before refreshing")
  };
  return keys[state]??keys.unreachable;
}

export function signalState(s,offline,now) {
  if(!navigator.onLine)return "offline";
  if(!s)return "loading";
  if(s.state!=="current")return s.state;
  if(offline)return "unreachable";
  if(now<s.now-minute || now<s.measured)return "clock";
  if(!s.latest||!s.validUntil||now>=s.validUntil)return "stale";
  return "current";
}

export function connectionPanel(refresh) {
  const head=h("summary"),meta=h("div");
  const box=h("details",{class:"gp-connection"},head,meta,
    h("div",{class:"review-actions"},button(L("Opnieuw controleren","Check again"),refresh),
      h("a",{href:"#/gegevens"},L("Gegevensbronnen","Data sources"))));
  return {box,update(s,state,zone){
    box.dataset.state=state;
    head.replaceChildren(h("span",{class:"gp-status-light","aria-hidden":true}),signalText(state),
      state==="current"?" · "+time(s.measured,zone):"");
    const timestamp=ms=>ms?fmtStamp(ms,"short",zone):"–";
    meta.replaceChildren(line(L("Metingen komen via LibreLinkUp. De oorzaak van een ontbrekende meting is onbekend.",
      "Readings come via LibreLinkUp. The cause of missing readings is unknown.")),
      line(L("Laatste minuutmeting","Last minute reading")," · ",timestamp(s?.measured)),
      line(L("Laatste geslaagde controle","Last successful check")," · ",timestamp(s?.checked)),
      line(L("Volgende geplande controle","Next scheduled check")," · ",s?.next>Date.now()?timestamp(s.next):"–"));
  }};
}

// One point per actual minute, no smoothing or connecting across a break.
export function liveCurve(points,now,windowMinutes,zone,limits,started) {
  const a=now-windowMinutes*minute;
  const rows=points.filter(([t])=>t>=a&&t<=now);
  if(!rows.length)return null;
  const low=Math.min(limits?.low??Infinity,...rows.map(p=>p[1]))-.5;
  const high=Math.max(limits?.high??-Infinity,...rows.map(p=>p[1]))+.5;
  const x=t=>32+302*(t-a)/(now-a), y=v=>9+75*(high-v)/(high-low);
  const el=(key,props,value)=>h("svg:"+key,props,value);
  const chart=el("svg",{viewBox:"0 0 344 108",role:"img","aria-label":L("Gemeten glucose","Measured glucose")+" · "+windowMinutes+" min · "+unitLabel()});
  if(limits){
    chart.append(el("rect",{x:32,width:302,y:y(limits.high),height:y(limits.low)-y(limits.high),fill:"var(--target)"}));
    for(const v of [limits.low,limits.high])chart.append(
      el("line",{x1:32,x2:334,y1:y(v),y2:y(v),stroke:"var(--muted)","stroke-dasharray":"3 4"}),
      el("text",{x:28,y:y(v)+4,"text-anchor":"end"},gl(v)));
  }else{
    for(const v of [high-.5,low+.5].filter((v,i)=>!i||high-low>1.3))
      chart.append(el("text",{x:28,y:y(v)+4,"text-anchor":"end"},gl(v)));
  }
  if(started>=a&&started<=now)chart.append(el("line",{x1:x(started),x2:x(started),y1:6,y2:88,stroke:"var(--pulse)","stroke-dasharray":"2 3"}));
  const path=rows.map(([t,v],i)=>(i&&t-rows[i-1][0]<=3*minute?"L":"M")+x(t)+" "+y(v)).join(" ");
  chart.append(el("path",{d:path,stroke:"var(--accent)","stroke-width":2.5,"stroke-linejoin":"round",fill:"none"}));
  rows.forEach(([t,v],i)=>{
    if(i===rows.length-1||!i||rows[i+1][0]-t>3*minute||t-rows[i-1][0]>3*minute)
      chart.append(el("circle",{cx:x(t),cy:y(v),r:i===rows.length-1?4:2.5,fill:"var(--accent)",stroke:"var(--card)"}));
  });
  for(const t of [a,(a+now)/2,now])chart.append(el("text",{x:x(t),y:103,"text-anchor":t===now?"end":t===a?"start":"middle"},time(t,zone)));
  return chart;
}

export function screenSettings(){
  const controls=h("div",{class:"review-actions"});
  const info=h("div",{role:"status"}),name=h("strong",{},L("Controleren…","Checking…"));
  let expiry;
  const stop=()=>clearTimeout(expiry);
  async function load(enabled) {
    stop();
    controls.replaceChildren();
    info.replaceChildren();
    try{
      const data=await (enabled==null?get(route):send("POST",route,{enabled}));
      if(typeof data.active!=="boolean")throw Error();
      name.textContent=data.active?L("Aan tot ","On until ")+time(data.expires):L("Uit","Off");
      if(data.active){
        info.replaceChildren(line(L("Laatste aanvraag","Last request")," · ",data.lastRead?time(data.lastRead):"–"));
        controls.append(button(L("Nu uitzetten","Turn off"),()=>load(false)),
          h("a",{class:"btn small",href:display},L("Open tweede scherm","Open second screen")),
          button(L("Kopieer schermlink","Copy screen link"),async()=>{
            const url=new URL(display,location.href);
            url.search="";
            try{await navigator.clipboard.writeText(url.href);info.replaceChildren(line(L("Link gekopieerd. Aanmelden blijft nodig.","Link copied. Sign-in is still required.")));}
            catch{info.replaceChildren(line(url.href));}
          }));
        expiry=setTimeout(()=>{if(controls.isConnected)void load();},Math.max(1000,data.expires-Date.now()+50));
      }else controls.append(button(L("Vier uur aanzetten","Enable for four hours"),()=>load(true)));
    }catch{
      name.textContent=L("Status onbekend","State unknown");
      info.append(line(L("Controleer je aanmelding en verbinding.","Check your login and connection.")));
      controls.append(button(L("Opnieuw","Retry"),()=>load()));
    }
  }
  const box=h("section",{class:"card gp-screen-settings"},
    h("div",{class:"fc-flex"},h("h2",{},L("Tweede glucosescherm","Second glucose screen")),name),
    line(L("Bekijk op een eigen, aangemeld apparaat de glucose, richting en maximaal drie uur aan metingen. Zet dit alleen aan op een vertrouwd apparaat.",
      "Show glucose, trend and up to three hours of readings on your own signed-in device. Use only a trusted device.")),
    info,controls,
    h("details",{},h("summary",{},L("Suunto en Nightscout","Suunto and Nightscout")),
      line(L("Je Suunto registreert je training. Gebruik Focus op je telefoon voor glucose. De eerste Suunto Vertical is niet getest met Glucose Trace.",
        "Your Suunto records your workout. Use Focus on your phone for glucose. Glucose Trace is unverified on the original Suunto Vertical.")),
      line(L("De leesfunctie gebruikt het Nightscout-formaat. Je gewone GlidePath-aanmelding blijft vereist. De schermlink geeft geen toegang. Deel geen wachtwoord of inlogcookie.",
        "Read access uses the Nightscout format. Your usual GlidePath login is required. The screen link grants no access. Never share passwords or sign-in cookies.")),
      h("code",{},"GET /api/v1/entries/sgv.json?count=12"),
      line(L("Geen automatische overdracht naar een horloge of andere dienst. Na het uitzetten verdwijnt de weergave bij de volgende controle.",
        "No automatic transfer to a watch or service. Turning it off clears the screen on the next check."))));
  void load();
  return box;
}

const arrows={Flat:"→",SingleUp:"↑",SingleDown:"↓",FortyFiveUp:"↗",FortyFiveDown:"↘"};
export async function secondScreen(root){
  const area=h("div",{class:"gp-screen-reading","aria-live":"polite"});
  const host=h("section",{class:"card gp-screen-panel"},
    h("div",{class:"fc-flex"},h("h1",{},L("Glucose","Glucose")),h("a",{href:"#/vandaag"},t("common.close"))),
    area,line(t("today.now.notAlarm")),h("a",{href:"#/instellingen?section=screen"},L("Scherm beheren","Manage display")));
  root.replaceChildren(host);
  let generation=0,refreshTimer,clearTimer,deadline=0;
  const blank=code=>area.replaceChildren(notice(signalText(code),"warn"));
  function reset(){
    generation++;
    clearTimeout(refreshTimer);clearTimeout(clearTimer);
    deadline=0;
    area.replaceChildren();
  }
  async function read(){
    if(!host.isConnected||document.hidden){reset();return;}
    if(!navigator.onLine){reset();blank("offline");return;}
    const seq=++generation;
    clearTimeout(refreshTimer);
    clearTimeout(clearTimer);
    clearTimer=setTimeout(()=>{if(seq===generation)blank("unreachable");},
      deadline?Math.max(0,Math.min(6000,deadline-Date.now())):6000);
    try{
      const response=await fetch("/api/v1/entries/sgv.json?count=240",{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(6000)});
      const rows=await response.json();
      if(seq!==generation||!host.isConnected)return;
      clearTimeout(clearTimer);
      if(!response.ok||!Array.isArray(rows)){
        blank(response.status===403?"closed":response.status===429?"limited":response.status===503?rows.error:"login");
        return;
      }
      const last=rows[0],now=Date.now();
      if(!last||!Number.isFinite(last.date)||last.date>now||last.date+5*minute<=now){blank("stale");return;}
      // Match the LibreLinkUp importer's single rounding step. Rounding first
      // to hundredths would for example turn 127 mg/dL into 7.1 instead of 7.0.
      const mg=unitLabel()==="mg/dL";
      const asMmol=sgv=>mg?fromMgdl(sgv):Math.round(sgv/18.0182*10)/10;
      const points=rows.map(p=>[p.date,asMmol(p.sgv)]).reverse();
      const val=mg?n(last.sgv,0):gl(asMmol(last.sgv));
      area.replaceChildren(h("div",{class:"gp-screen-glucose"},h("strong",{},val)," ",arrows[last.direction]??""),
        h("p",{},unitLabel()," · ",L("Gemeten om ","Measured at "),time(last.date)),
        liveCurve(points,now,180)??"",line(L("3 uur · lokale tijd van dit apparaat","3 hours · device local time")));
      deadline=Math.min(now+21000,last.date+5*minute);
      clearTimer=setTimeout(()=>blank("stale"),deadline-now);
    }catch{if(seq===generation)blank(navigator.onLine?"unreachable":"offline");}
    finally{if(seq===generation&&host.isConnected)refreshTimer=setTimeout(read,15000);}
  }
  const observer=new MutationObserver(()=>{
    if(host.isConnected)return;
    observer.disconnect();reset();
    for(const event of ["online","offline","pageshow"])window.removeEventListener(event,read);
    window.removeEventListener("pagehide",reset);
    document.removeEventListener("visibilitychange",read);
  });
  observer.observe(root.parentNode??root,{childList:true});
  for(const event of ["online","offline","pageshow"])window.addEventListener(event,read);
  window.addEventListener("pagehide",reset);
  document.addEventListener("visibilitychange",read);
  await read();
}
