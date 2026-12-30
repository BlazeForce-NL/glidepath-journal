// A missing carbohydrate value means an incomplete total, not a missing
// ingredient. A product with zero carbohydrates is a complete row.
export function missingField(row) {
  const g=row.grams;
  const valid=Number.isFinite(g) && g>=0.1 && g<=5000 && Math.round(g*100)/100===g;
  if (!row.food) return valid ? "needProduct" : "needBothFields";
  return valid ? "" : g==null ? "needGrams" : "badGrams";
}

export function differentState(previous,next) {
  const state=f=>/\b(rauw|droog|gedroogd|ongekookt|onbereid)\b/i.test(f?.name) ? "raw" :
    /\b(voorgekookt|gekookt|gebakken|bereid|gestoomd|gegrild)\b/i.test(f?.name) ? "cooked" : "";
  return Boolean(state(previous) && state(next) && state(previous)!==state(next));
}

// Editable starting quantities for one adult serving, not dietary targets.
// A mix of starches or vegetables shares the allowance instead of counting
// one whole serving for every product. Raw and cooked codes remain separate.
const groups=[
  ["starch",200,[1,982,3333,1457,2112,671]],
  ["starch",180,[658,1014,659,2157]],
  ["starch",75,[4,5,712,811]],
  ["protein",120,[2296,3318,820,1587,1634,3035]],
  ["protein",100,[919,3319,1392,1536,1633,1540]],
  ["protein",80,[1405,3034]], // NEVO "portie gehakt rul"
  ["veg",150,[562,37,920,921,50,951,558,26,71,72]],
  ["onion",40,[63,64,5459,5461,1393]],
  ["fat",10,[310,879,601,5041,317]],["herb",1,[1228]],["herb",3,[128]],
  ["garlic",3,[830,5330]], // one medium clove
  ["cumin",1,[827]],["chilli",1,[1221]],["paprikaSpice",1,[1229]],
  ["juice",12,[1127]],["egg",50,[83,84,1314]],
  ["beans",75,[117,1894]],["beans",150,[5168,660,3184,5173]],
];
const measures=new Map(groups.flatMap(([group,grams,codes])=>codes.map(code=>[code,{group,grams}])));

function portion(food) {
  if (!food) return;
  const typical=measures.get(food.code);
  // Only an actual single-serving measure is a general-purpose fallback.
  // Never pick the first available package or turn ml into g.
  const unit=food.measures?.find(m=>/^(?:standaardportie|portie|portie gemiddeld|portie middel)$/i.test(m.label));
  if (unit && unit.grams>=1 && unit.grams<=1000) return {group:typical?.group ?? food.code,grams:unit.grams};
  return typical;
}

export function adultPortions(rows) {
  const totals=new Map();
  for(const row of rows) {
    const unit=portion(row.food);
    if (!unit) continue;
    const tally=totals.get(unit.group) ?? {used:0,missing:0};
    if (row.grams>0) tally.used+=row.grams/unit.grams;
    else if (!row.explicit && row.origin!=="typed") tally.missing++;
    totals.set(unit.group,tally);
  }
  return rows.map(row=>{
    if (row.grams!=null || row.explicit || row.origin==="typed" || row.main && !row.food) return row;
    const unit=portion(row.food);
    if (!unit) return row;
    const {used,missing}=totals.get(unit.group);
    const grams=Math.round(unit.grams*(1-used)/missing*10)/10;
    if (grams<0.1 || used>0.95) return row;
    return {...row,grams,adultEstimate:true,estimatedGrams:true};
  });
}
