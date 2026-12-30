import {h,get,send,n,gl,glu,gdelta,unitLabel,fmtStamp,fmtDate,select,field,notice,addDays,grams} from "../lib.js";
import {clockAt} from "./insights.js";
import {getLang} from "../i18n.js";
import {icon} from "../panel.js";

const L=(nl,en)=>getLang()==="nl"?nl:en;
const small=(...text)=>h("p",{class:"small muted"},...text);
const btn=(text,action,attrs={})=>h("button",{type:"button",class:"btn secondary small",onclick:action,...attrs},text);
const link=(text,href)=>h("a",{href,class:"btn secondary small"},text);
const line=(name,value)=>h("div",{},h("dt",{},name),h("dd",{},value));
const fold=(label,...parts)=>h("details",{class:"review-details"},h("summary",{},label),...parts);
const percent=x=>x==null?"–":n(100*x,0)+"%";
const delta=x=>x==null?"–":gdelta(x)+" "+unitLabel();
function minutes(sec){
  const total=Math.round(sec/60),hours=Math.floor(total/60),rest=total%60;
  return [hours?hours+L(" u"," h"):"",rest||!hours?rest+" min":""].filter(Boolean).join(" ");
}
export const sessionHref=(id,mode="during",days=28)=>"#/trainingen?id="+id+"&view="+mode+"&days="+days;
export const readReview=(id,days=28)=>get("/api/v1/workout-review?id="+id+"&days="+days);
const source=w=>w.sourceResolution==="detail"?L("Detailmetingen","Detailed measurements"):L("Kwartierreeks","Quarter-hour series");
const points=w=>L("Detailpunten","Detailed readings")+" "+w.detailN+" · "+L("Kwartierpunten","Quarter-hour readings")+" "+w.quarterN;
const when=(t,zone)=>fmtStamp(Date.parse(t),"weekday",zone);
const skipKey="glidepath.review.dismissed";
function sleepLine(data){
  const night=data.night, base=data.baseline.sleepSeconds;
  if(!night)return L("Nog geen slaapgegevens voor deze nacht.","No sleep data for this night yet.");
  const diff=base.median==null?null:Math.round((night.seconds-base.median)/60);
  return L("Slaap","Sleep")+" · "+minutes(night.seconds)+(diff==null?"":diff===0?L(" · gelijk aan je mediaan"," · at your median"):
    " · "+minutes(Math.abs(diff)*60)+" "+(diff>0?L("langer","longer"):L("korter","shorter"))+L(" dan gewoonlijk"," than usual"));
}
function baselineText(b){
  const s=b.sleepSeconds;
  return fmtDate(b.from)+" – "+fmtDate(addDays(b.until,-1))+" · "+s.n+" "+L("nachten","nights")+
    (s.median==null?L(" · minimaal 7 nodig voor een vergelijking"," · at least 7 required to compare"):
      " · "+L("mediaan","median")+" "+minutes(s.median));
}
function question(d,refresh,home=false) {
  const w=d.session;
  if(!w)return null;
  const morning=w.nextRecovery==null && d.afterSession && w.date<d.date;
  const ask=morning?"nextRecovery":"snack";
  const key=d.date+"/"+w.id;
  if(home){
    try{if(localStorage.getItem(skipKey)===key)return null;}catch{}
    if(!morning&&(w.snack!=null||w.foodConflict))return null;
  }
  const msg=h("div",{role:"status"}), row=h("div",{class:"review-actions"});
  let busy=false;
  async function save(value,ref){
    if(busy)return;
    busy=true;
    for(const node of row.querySelectorAll("button,select"))node.disabled=true;
    try{
      await send("POST","/api/v1/workout-review?id="+w.id,{field:ask,value,link:ref,revision:d.revision});
      if(home)try{localStorage.setItem(skipKey,key);}catch{}
      box.replaceChildren(small(L("Opgeslagen bij deze training.","Saved with this workout.")),link(L("Evaluatie bekijken","View review"),"#/coach?workout="+w.id));
      refresh();
    }catch{
      busy=false;
      for(const node of row.querySelectorAll("button,select"))node.disabled=false;
      msg.replaceChildren(notice(L("Niet opgeslagen. Ververs eerst de training.","Not saved. Refresh the workout first."),"warn"),btn(L("Verversen","Refresh"),refresh));
    }
  }
  let title;
  if(morning){
    title=L("Hoe is je herstel na deze training?","How recovered do you feel after this workout?");
    const rating=select([["",L("Kies 1 t/m 10","Select 1–10")],...Array.from({length:10},(_,i)=>[String(i+1),String(i+1)])],"");
    const saveRating=btn(L("Bewaar","Save"),()=>save(Number(rating.value)),{disabled:true});
    rating.onchange=()=>{saveRating.disabled=!rating.value;};
    row.append(field(L("1 nauwelijks · 10 volledig","1 barely · 10 fully"),rating),saveRating);
  }else{
    title=L("Sportsnack in de twee uur vooraf?","Sports snack in the two hours before?");
    if(!home&&d.food?.length){
      const meal=select([["",L("Kies wat je al hebt gelogd","Select a logged item")],...d.food.map(m=>[m.ref,when(m.at,d.timeZone)+" · "+(m.carbsG==null?L("KH onbekend","Carbs unknown"):n(m.carbsG,1)+" g "+L("KH","carbs"))])],d.linked||"");
      const attach=btn(L("Koppel als snack","Link as snack"),()=>save("yes",meal.value),{disabled:!meal.value});
      meal.onchange=()=>{attach.disabled=!meal.value;};
      row.append(field(L("Bestaande maaltijd · telt één keer","Existing meal · counted once"),meal),attach);
    }
    if(home&&d.hasFood)row.append(link(L("Maaltijd kiezen","Choose meal"),sessionHref(w.id,"food")));
    row.append(btn(L("Ja","Yes"),()=>save("yes",d.linked||null)),btn(L("Nee","No"),()=>save("no",null)));
  }
  if(home)row.append(btn(L("Overslaan","Skip"),()=>{try{localStorage.setItem(skipKey,key);}catch{}box.remove();}));
  const box=home ? fold(title,row,msg) : h("div",{class:"review-question"},h("strong",{},title),row,msg);
  if(home)box.classList.add("review-question");
  return box;
}

// Make the entire summary tappable without nesting other controls inside it.
function briefRow(symbol,title,caption,metric,action,href){
  return h("a",{class:"brief-row",href},icon(symbol),
    h("span",{},h("b",{},title),caption?h("span",{class:"brief-sub"},caption):null),
    h("span",{class:"brief-end"},metric,h("span",{class:"brief-link"},action)),
    icon("next"));
}
export function startCard(){
  const host=h("section",{class:"card day-brief",hidden:true});
  let last=0,rev=0;
  async function reload(force=false){
    if(!force&&(Date.now()-last<5*60000||host.contains(document.activeElement)||host.querySelector("details[open]")))return;
    const seq=++rev; last=Date.now();
    try{
      const data=await get("/api/v1/day-start");
      if(seq!==rev||(!force&&host.contains(document.activeElement)))return;
      const w=data.session,b=data.baseline;
      host.hidden=false;
      host.replaceChildren(...[h("h2",{},L("Wat valt vandaag op?","What stands out today?")),
        data.night?h("div",{class:"brief-row"},icon("sleep"),h("span",{},sleepLine(data))):
          briefRow("sleep",L("Slaap","Sleep"),L("Nog geen gegevens","No data yet"),null,L("Bronnen","Sources"),"#/gegevens"),
        w?briefRow("sport",w.label,when(w.at,data.timeZone),w.usable?delta(w.change):L("Verloop onbekend","Change unknown"),
          data.afterSession?L("Bekijk training en nacht","Workout and night"):L("Bekijk training","View workout"),sessionHref(w.id,data.afterSession?"recovery":"during")):null,
        question(data,()=>reload(true),true),
        fold(L("Waarom zie ik dit?","Why am I seeing this?"),small(baselineText(b)),
          small(L("Slaap is een schatting van je horloge. Een verschil kan meerdere oorzaken hebben.","Sleep is a watch estimate. A difference may have several causes.")),
          data.latestWeight?small(link(L("Laatste gewicht","Latest weight")+" · "+n(data.latestWeight.kg,1)+" kg · "+fmtDate(data.latestWeight.date),"#/lichaam")):null,
          w?small(source(w)," · ",points(w)):null)].filter(Boolean));
    }catch{
      if(seq!==rev)return;
      host.hidden=false;
      host.replaceChildren(small(L("Dagstart niet bijgewerkt.","Daily overview unavailable.")),btn(L("Opnieuw","Retry"),()=>reload(true)));
    }
  }
  return {host,reload};
}
function recovery(d){
  const w=d.session,s=d.night,b=d.baseline;
  const value=(x,unit)=>x==null?"–":n(x,0)+" "+unit;
  return h("div",{class:"review-grid"},
    h("section",{class:"card"},h("h2",{},L("De nacht erna","The following night")),h("p",{},sleepLine(d)),
      s?h("div",{},small(L("Schatting van je horloge","Watch estimate")," · ",s.provider),
        h("dl",{class:"review-list"},
          line(L("Hartslag tijdens slaap","Sleeping heart rate"),value(s.hr,"bpm")),
          line(L("Hartslagvariatie (HRV)","Heart rate variability (HRV)"),value(s.hrv,"ms")),
          line(L("Glucose tijdens slaap · mediaan","Glucose during sleep · median"),glu(s.glucose.median))),
        small(s.glucose.measured+"/"+s.glucose.slots+" "+L("kwartieren gemeten","quarters measured")+" · "+percent(s.glucose.coverage)),
        fold(L("Slaapblokken en referentie","Sleep blocks and reference"),...s.blocks.map(x=>small(when(x.start,d.timeZone)," – ",when(x.end,d.timeZone))),
          small(baselineText(b)),small(L("Eigen medianen","Personal medians")," · ",value(b.hr.median,"bpm")," (n="+b.hr.n+") · ",value(b.hrv.median,"ms")," (n="+b.hrv.n+")"))):
        link(L("Controleer horloge","Check watch"),"#/gegevens")),
    h("section",{class:"card"},h("h2",{},L("Na de training","After exercise")),
      h("dl",{class:"review-list"},line(L("Verschil tijdens","Change during"),delta(w.change)),
        line(L("Trainingseffect (PTE)","Peak training effect (PTE)"),w.pte==null?"–":n(w.pte,1)),
        line(L("Hersteltijd · horlogeschatting","Recovery time · watch estimate"),w.recoveryHoursEstimate==null?"–":minutes(w.recoveryHoursEstimate*3600)),
        line(L("Trainingsbelasting (TSS)","Training stress score (TSS)"),w.tss==null?L("Niet beschikbaar","Not available"):n(w.tss,0)),
        line(L("Laagste in 4 uur erna","Lowest in next 4 h"),w.complete4h?glu(w.lower4h):L("Onvolledig","Incomplete")),
        line(L("Laagste tussen 00.00 en 06.00","Lowest between 00:00 and 06:00"),glu(w.night00to06Low)),
        line(L("Eigen herstel volgende ochtend","Self-reported recovery"),w.nextRecovery==null?"–":w.nextRecovery+"/10")),
      small(L("Het vaste tijdvak na de trainingsdag kan afwijken van de slaapblokken. Ook eten, ziekte en andere trainingen kunnen meespelen.","The fixed window after the training day may differ from actual sleep. Food, illness and other workouts may also contribute.")),
      link(L("Training evalueren","Review workout"),"#/coach?workout="+w.id)));
}
function splitView(d){
  if(!d.splits?.rows?.length)return null;
  const {rows,width}=d.splits;
  const window=ms=>clockAt(ms,d.timeZone);
  const usable=rows.filter(s=>s.delta!=null).length;
  const nutrition=s=>!s.meals?L("Niet gelogd","Not logged"):s.carbs==null?L("Onbekend","Unknown"):
    (s.partial?"≥ ":s.estimated?"≈ ":"")+grams(s.carbs)+" g";
  const tile=(title,value)=>h("span",{},h("small",{class:"muted"},title),h("b",{},value));
  const intensity={low:L("Licht","Low"),moderate:L("Matig","Moderate"),high:L("Zwaar","High")};
  function coverage(s){
    // The API returns the unrounded fraction of occupied minute buckets.
    const total=Math.ceil((s.end-s.start)/60000);
    return L("Glucose","Glucose")+" · "+Math.round(s.coverage*total)+"/"+total+" min ("+percent(s.coverage)+")";
  }
  function missingDelta(s){
    if(s.delta!=null)return null;
    if(!s.n)return small(L("Geen glucosemetingen in dit blok.","No glucose readings in this block."));
    if(s.n===1)return small(L("Eén meting is te weinig om de verandering te bepalen.","One reading is too few to calculate the change."));
    if(s.coverage<.8)return small(L("Geen verschil berekend. Minder dan 80% van de minuten is gemeten.",
      "No change calculated. Fewer than 80% of minutes have readings."));
    return small(L("Voor een verschil zijn minstens drie gemeten minuten nodig, met metingen bij de randen en zonder groot meetgat.",
      "Change requires at least three measured minutes, readings near both ends and no large gaps."));
  }
  return fold(L("Glucose, hartslag en voeding per ","Glucose, heart rate and food per ")+width+" min",
    small(L("Geschatte intensiteit van de training","Estimated session intensity")," · ",intensity[d.intensity]??L("Onbekend","Unknown")),
    small(L("Koolhydraten in de twee uur vooraf","Carbs in the preceding two hours")," · ",nutrition(d.splits.before),
      L(" · Tijdens de training"," · During exercise")," · ",nutrition(d.splits.during)),
    small(usable," / ",rows.length," ",
      L("blokken met voldoende glucosemetingen","blocks with sufficient glucose readings")),
    h("ol",{class:"gp-splits"},rows.map(s=>h("li",{},
      h("div",{class:"fc-flex"},h("strong",{},window(s.start)+" – "+window(s.end)),
        h("span",{class:"muted small"},coverage(s))),
      h("div",{class:"gp-split-data"},
        tile(unitLabel(),s.delta==null?"–":gl(s.from)+" → "+gl(s.to)),
        tile(L("Verschil","Change"),s.delta==null?"–":gdelta(s.delta)),
        tile(L("Hartslag","Heart rate"),s.heart==null?"–":s.heart+" bpm"),
        tile(L("Koolhydraten","Carbs"),nutrition(s))),
      small(s.n," ",s.n===1?L("glucosemeting","glucose reading"):L("glucosemetingen","glucose readings"),
        " · ",L("Dekking hartslag","Heart rate coverage")," ",percent(s.hrCoverage)),
      missingDelta(s)))),
    small(L("Elk blok telt vanaf de start, inclusief pauzes. Het laatste blok kan korter zijn. Het verschil gebruikt de eerste en laatste meting binnen elk blok. De hartslag is het gemiddelde van de gemeten minuutgemiddelden.",
      "Blocks start at the workout start, including pauses. The last may be shorter. Change uses the first and last reading in each block. Heart rate averages the measured minute means.")),
    small(L("Voor de dekking telt elke minuut één keer, ook bij meerdere metingen. Minimaal 80% moet gemeten zijn. Voeding omvat alle gelogde koolhydraten. Samenloop bewijst geen oorzaak.",
      "Each minute counts once for coverage, even with multiple readings. At least 80% of minutes need readings. Food includes all recorded carbohydrates. Overlap does not imply causation.")),
    link(L("Nauwkeurigheid per sport","Accuracy by sport"),"#/experiment?sport=1"));
}
function comparison(d,days,change){
  const c=d.compare;
  return h("section",{class:"card"},h("h2",{},L("Vergelijkbare trainingen","Similar workouts")),
    h("div",{class:"review-actions"},[7,28,90].map(x=>btn(x+L(" dagen"," days"),()=>change(x),{"aria-pressed":String(days===x)}))),
    small(fmtDate(c.from)," – ",fmtDate(addDays(c.until,-1))," · ",L("zonder de gekozen dag","excluding the selected day")),
    h("h3",{},c.matched+" / "+c.total+" "+L("eerdere trainingen passen","earlier workouts match")),
    c.median!=null?h("dl",{class:"review-list"},line(L("Deze training","Selected workout"),delta(d.session.change)),
      line(L("Mediaan eerder","Earlier median"),delta(c.median)),line(L("Spreiding","Range"),delta(c.min)+" – "+delta(c.max))):
      small(d.session.eligible?L("Minimaal drie eerdere vergelijkbare sessies nodig.","At least three similar earlier workouts needed."):L("Deze sessie blijft buiten de vergelijking.","This session is excluded.")),
    small(L("Zelfde sport en horlogemerk, vergelijkbare duur en dezelfde bekende intensiteitsgroep.","Same sport and watch brand, similar duration and same known intensity.")," ±",n(c.tolerance,1)," min"),
    fold(L("Waarom vallen trainingen af?","Why are workouts excluded?"),h("dl",{class:"review-list"},
      line(L("Andere training binnen 4 uur","Other workout within 4 hours"),c.reasons.nearby),
      line(L("Meetkwaliteit of sportlabel","Data quality or sport label"),c.reasons.quality),
      line(L("Andere duur","Different duration"),c.reasons.duration),line(L("Andere of onbekende intensiteit","Different or unknown intensity"),c.reasons.intensity))),
    c.examples.length?fold(L("Recente overeenkomsten","Recent matches"),...c.examples.map(s=>link(when(s.at,d.timeZone)+" · "+delta(s.change),sessionHref(Number(s.ref.split(":")[1]),"during",days)))):null,
    small(L("Dit beschrijft eerdere sessies en voorspelt geen uitkomst.","Historical observations only. This is not a forecast.")));
}

export function reviewView(params){
  let mode=params.get("view"),days=Number(params.get("days")),latest=null,id=null;
  if(!["during","recovery","compare","food"].includes(mode))mode="during";
  if(![7,28,90].includes(days))days=28;
  const tabs=h("nav",{class:"review-tabs","aria-label":L("Trainingsdetails","Workout details")});
  const body=h("div",{class:"review-body"}), during=h("div",{class:"stack review-during"});
  const evidence=h("div",{class:"review-evidence"}),food=h("div"),status=h("div");
  let generation=0, focusMeal=mode==="food";
  function setUrl(){history.replaceState(history.state,"",sessionHref(id,mode,days));}
  function show(next){
    mode=next;
    setUrl();render();
    tabs.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
  }
  const change=x=>{days=x;setUrl();void load(id);};
  function render(){
    const d=latest;
    tabs.replaceChildren(...[["during",L("Tijdens","During")],["recovery",L("Herstel","Recovery")],["compare",L("Vergelijk","Compare")]].map(([key,title])=>
      btn(title,()=>show(key),{"aria-pressed":String(key===mode||key==="during"&&mode==="food")})));
    during.hidden=mode==="compare"||mode==="recovery"; body.hidden=!during.hidden;
    if(!d)return;
    const w=d.session;
    evidence.replaceChildren(h("strong",{},w.usable?delta(w.change):L("Verloop onbekend","Change unknown"))," · ",source(w)," · ",percent(w.duringCoverage),
      small(points(w)," · ",L("Tijdens deze training","During this workout")),
      !w.usable?small(L("Onvoldoende bruikbare punten voor een verschil. Open de grafiek voor losse metingen.","Not enough usable readings to calculate change. See individual chart points.")):"");
    const group=d.sameDay.length>1?h("section",{class:"card"},h("h3",{},L("Hele sportdag","Training day")," · ",fmtDate(w.date)),
      ...d.sameDay.map(x=>h("p",{},link(x.label+" · "+when(x.at,d.timeZone)+" · "+n(x.durationMin,0)+" min",sessionHref(x.id,mode,days)))),
      small(d.sameDay.filter(x=>x.nearby).length+" "+L("buiten de vergelijking door een andere training binnen vier uur.","excluded due to another workout within four hours.")),
      small(L("Elke sessie blijft apart. Dicht op elkaar geplande sessies kunnen elkaar beïnvloeden.","Each session remains separate. Nearby workouts may affect each other."))):null;
    const excluded= !w.eligible ? h("p",{class:"small muted"},L("Buiten de vergelijking","Excluded from comparison")," · ",
      w.exclusions.map(k=>({nearby_session:L("andere training binnen 4 uur","another workout within four hours"),verify_sport:L("controleer sport","check sport"),manually_excluded:L("zelf uitgesloten","manually excluded"),missing_endpoint:L("begin of einde ontbreekt","missing endpoint"),insufficient_during:L("te weinig meetpunten","sparse readings")})[k]||k).join(" · ")):null;
    const correct=link(L("Deze vergelijking klopt niet","Review this comparison"),"#/coach?workout="+w.id);
    status.replaceChildren(...[excluded,w.needsReview?correct:null].filter(Boolean));
    const q=fold(L("Sportsnack vooraf","Pre-workout snack")+" · "+(w.foodConflict?L("controle nodig","check"):w.snack==="yes"?L("ja","yes"):w.snack==="no"?L("nee","no"):L("onbekend","unknown")),question(d,()=>load(id)));
    if(mode==="food")q.open=true;
    food.replaceChildren(...[splitView(d),q,!during.hidden?group:null].filter(Boolean));
    if(focusMeal && q.isConnected){focusMeal=false;requestAnimationFrame(()=>q.scrollIntoView({block:"center"}));}
    body.replaceChildren(...[mode==="compare"?comparison(d,days,change):mode==="recovery"?recovery(d):null,during.hidden?group:null,mode==="compare"&&!w.needsReview?correct:null].filter(Boolean));
  }
  async function load(nextId,live=false){
    if(live&&[food,body].some(el=>el.contains(document.activeElement)||el.querySelector("details[open]")))return;
    const seq=++generation;
    id=nextId;
    if(!live){
      latest=null;
      for(const node of [status,body,food,evidence])node.replaceChildren();
      status.textContent=L("Trainingsgegevens ophalen…","Loading workout…");
      render();
    }
    try{
      const data=await readReview(id,days);
      if(seq!==generation)return;
      if(!data)throw Error();
      latest=data;
      render();
    }catch{
      if(seq!==generation)return;
      latest=null;
      for(const node of [body,food,evidence])node.replaceChildren();
      status.replaceChildren(small(L("Geen evaluatie beschikbaar voor deze training.","Workout review unavailable.")),btn(L("Opnieuw","Retry"),()=>load(id)));
    }
  }
  return {tabs,body,during,evidence,food,status,load,setUrl};
}
