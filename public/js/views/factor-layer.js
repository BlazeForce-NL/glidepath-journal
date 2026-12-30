import {h,t,fmtStamp,addDays} from "../lib.js";
import {showFactors} from "./chart-layers.js";

export const F=(k,args)=>t("insights.factor."+k,args);
export function factorName(code,label) {
  if(label)return label;
  if(["shortSleep","intense"].includes(code))return F(code);
  if(["exercise","insulin","meal"].includes(code))return t("common.kind."+code);
  return t("personal."+code);
}
const tone=code=>["illness","symptom","sideEffect"].includes(code)?"fp-plum":
  ["stress","change","alcohol"].includes(code)?"fp-amber":"fp-blue";

export function drawFactors(svg, rows, x, top, bottom, now=Date.now(), shown=showFactors) {
  if(!shown || !rows?.length)return;
  const layer=h("svg:g",{class:"fp-layer","aria-hidden":"true","pointer-events":"none"});
  for(const f of rows){
    const a=x(f.start), b=x(Math.min(f.end??f.start,now));
    const mark=h("svg:g",{class:tone(f.code)});
    if(f.end && b>a){
      mark.append(h("svg:rect",{x:a,width:b-a,y:top,height:bottom-top,opacity:.09}),
        h("svg:rect",{x:a,width:Math.max(1,b-a),y:top,height:3}));
    }else{
      mark.append(h("svg:line",{x1:a,x2:a,y1:top,y2:bottom,"stroke-width":1.5,"stroke-dasharray":"3 4",stroke:"currentColor"}),
        h("svg:circle",{cx:a,cy:top+4,r:4}));
    }
    layer.append(mark);
  }
  svg.append(layer);
}

export function factorKeys(rows,zone,now=Date.now(), shown=showFactors){
  if(!shown || !rows?.length)return null;
  const date=t=>new Intl.DateTimeFormat("sv-SE",{timeZone:zone}).format(t);
  const links=rows.map(f=>{
    // Keep private labels out of the URL. Include a completed day after old events.
    const params=new URLSearchParams({tab:"context",focus:f.key});
    const day=date(f.start);
    if(day<addDays(date(now),-26))params.set("date",addDays(day,1));
    const stamp=fmtStamp(f.start,f.allDay?"dateLong":"weekday",zone);
    return h("a",{class:"fp-key "+tone(f.code),href:"#/inzichten?"+params},
      factorName(f.code,f.label)," · ",stamp);
  });
  return h("div",{class:"fp-keys"},links.slice(0,2),links.length>2?h("details",{},
    h("summary",{},F("more",{n:links.length-2})),links.slice(2)):null);
}
