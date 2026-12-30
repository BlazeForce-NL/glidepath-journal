import { fold } from "./combobox.js";
import { parseMeal } from "./food-text.js";

// Recipe quantities refer to the state in which the food was weighed.
// Accept cutting instructions, but never drop a preparation or other food.
const clean = value => fold(value).replace(/['’]/g,"").replace(/[^a-z0-9%]+/g," ").trim();
const trimmed = name => name
  .replace(/\b(?:(?:fijn|grof) ?(?:gesneden|gehakt|gesnipperd)e?|gesneden|gesnipperd|geschild|gewassen|panklaar|panklare|in (?:dunne |kleine )?(?:ringen|ringetjes|blokjes|stukjes|plakjes|reepjes))\b/g," ")
  .replace(/\s+/g," ").trim();

// Only whole product labels match. An unlisted variety of the same product
// is a visible approximation, never an implicit replacement of a mixed dish.
function recipeFood(label, foods) {
  const match = (code, approximate = false) => ({food:foods.find(f=>f.code===code),approximate});
  const name = trimmed(label);
  const exact = foods.find(f=>f.names.includes(label)) ?? foods.find(f=>f.names.includes(name));
  if (exact) return {food:exact};
  if (/^(?:vers(?:e)? )?(?:geperst(?:e)? )?citroensap(?: vers| vers geperst)?$/.test(name)) return match(1127);
  if (/^(?:(?:verse?|gehakte?) )?peterselie(?: vers| gehakt)?$/.test(name)) return match(128);
  if (/^(?:gemalen |versgemalen )?(?:(?:zwarte|witte) )?peper(?: zwart| wit| gemalen)?$/.test(name)) return match(823);
  if (/^(?:keuken)?zout$/.test(name)) return match(2819,true);
  if (/^(?:extra (?:vierge|virgin) )?olijfolie(?: extra (?:vierge|virgin))?$/.test(name)) return match(601);
  if (/^(?:ongezouten )?(?:room)?boter(?: gesmolten)?$/.test(name)) return match(310);
  if (/^gezouten (?:room)?boter$/.test(name)) return match(879);
  if (/^(?:gedroogde )?italiaanse (?:keuken)?kruiden(?: gedroogd)?(?: zonder zout)?$/.test(name)) return match(1228,true);
  if (/^(?:verse )?italiaanse (?:keuken)?kruiden vers$/.test(name) || /^verse italiaanse kruiden$/.test(name)) return match(5415,true);

  // Match the whole label, including preparation. A loose word search for
  // "plantaardige olie" can otherwise pick fried onions.
  const canned = /^(.*?)(?: (?:uit |in )?(?:blik|blikje|glas|pot)(?: uitgelekt)?| uitgelekt)$/.exec(name);
  if (canned) {
    const product = canned[1];
    const inferred = !/blik|glas|pot/.test(name);
    if (/^(?:rode )?kidney ?bonen$/.test(product)) return match(3184,inferred);
    if (product==="bruine bonen") return match(660,inferred);
    if (/^(?:suiker)?mais(?:korrels)?$/.test(product)) return match(2900,inferred);
    if (/^(?:tomaat|tomaten)(?:blokjes|stukjes)?$/.test(product)) return match(2293,true);
  }
  if (/^(?:tomaat|tomaten)(?:blokjes|stukjes)$/.test(name)) return match(2293,true);
  if (/^(?:(?:tomaat|tomaten) ?passata|passata(?: di pomodoro)?|gezeefde tomaten)$/.test(name)) return match(2498);
  if (name==="tomatenpuree") return match(141);
  if (/^(?:plantaardige )?olie$/.test(name)) return match(5041,true);
  if (/^(?:komijn(?:poeder|zaad)?(?: gemalen)?|gemalen komijn(?:zaad)?)$/.test(name)) return match(827,true);
  if (/^(?:chili(?: con carne)? ?kruiden(?:mix)?|mexicaanse kruiden(?:mix)?|kruidenmix (?:voor )?chili(?: con carne)?)$/.test(name)) return match(2613,true);

  const states = name.match(/\b(?:rauwe?|onbereid|ongekookt|droog|droge|gedroogde?|voorgekookte?|gekookte?|gebakken|bereide?|gestoomde?|gesmoorde?|gestoofde?|gegaarde?|gegrilde?)\b/g) ?? [];
  if (states.length > 1) return {};
  const state = states[0]?.replace(/e$/,"") ?? "";
  const term = name.replace(states[0] ?? "", "").replace(/\s+/g," ").trim();
  const raw = /^(rauw|onbereid|ongekookt)$/.test(state);
  const dry = raw || /^(droog|drog|gedroogd)$/.test(state);
  const cooked = /^(gekookt|gestoomd|gestoofd|gesmoord|gegaard|bereid)$/.test(state);
  const staple = (dryCode,cookedCode) => dry ? match(dryCode) : cooked ? match(cookedCode) : {};
  if (/^(?:rode )?kidney ?bonen$/.test(term)) return state ? staple(1894,5173) : match(5173,true);
  if (/^(?:mager )?rundergehakt(?: rul)?$/.test(term)) {
    const lean = term.startsWith("mager");
    if (raw || !state) return match(lean ? 3034 : 1405,!state);
    if (cooked || state==="gebakken") return match(lean ? 3035 : 1540,state!=="gebakken");
    return {};
  }
  if (cooked || state==="gebakken") {
    if (term==="knoflook") return match(5330,true);
    if (term==="paprika" || term==="rode paprika") return match(term==="paprika" ? 2743 : 885,state!=="gekookt");
    if (state==="gebakken" && /^ui(?:en)?$/.test(term)) return match(1393,true);
  }
  if (/^(?:witte )?rijst$/.test(term) && state) return staple(5,658);
  if (term==="zilvervliesrijst" && state) return staple(712,1014);
  if (/^(?:witte )?(?:pasta|macaroni|spaghetti|penne|fusilli|tagliatelle)$/.test(term) && state) return staple(4,659);
  if (/^volkoren ?(?:pasta|macaroni|spaghetti|penne|fusilli)$/.test(term) && state) return staple(811,2157);
  if (term==="bruine bonen") return staple(117,5168);
  if (/^(?:diepvries |ontdooide |verse )?(?:alaska ?|atlantische )?koolvis(?:filets?)?(?: alaska| atlantisch)?(?: diepvries| ontdooid| vers)?$/.test(term)) {
    const alaska=term.includes("alaska");
    if (raw || !state) return match(alaska ? 3318 : 2296, !state || (!alaska && !term.includes("atlantisch")));
    if (cooked) return match(alaska ? 3319 : 919, alaska ? state!=="gestoomd" : !term.includes("atlantisch") || state!=="gekookt");
    return {};
  }
  if (/^(?:fijne |kleine )?(?:aardappel(?:s|en|tjes|blokjes|schijfjes)?|krieltjes)$/.test(term)) {
    if (raw) return match(1);
    if (state==="gebakken") return match(1457);
    if (state==="voorgekookt") return match(3333);
    if (cooked) return match(982,state!=="gekookt");
    if (!state) return match(3333,true);
  }
  if (/^zoete aardappel(?:s|en|blokjes)?$/.test(term) && state) {
    if (raw) return match(671);
    if (cooked) return match(2112,state!=="gekookt");
    return {};
  }
  if (/^(?:verse )?(?:prei|preiringen|preiringetjes|preien)(?: vers)?$/.test(term)) {
    if (raw || !state) return match(562);
    if (cooked || state==="gebakken") return match(37,state!=="gekookt");
  }
  if (/^kipfilet(?:blokjes|reepjes|s)?$/.test(term)) {
    if (raw) return match(1634);
    if (cooked || state==="gebakken" || state==="gegrild") return match(1392);
  }
  if (/^zalm(?:filets?)?$/.test(term) && raw) return match(1587,true);
  if (/^kabeljauw(?:filets?)?$/.test(term) && raw) return match(820);
  if (/^(?:broccoli(?:roosjes)?|sperziebonen|knolselderij|wortel(?:s|en)?|rode ui(?:en)?|ui(?:en)?|ei(?:eren)?)$/.test(term)) {
    const pair = term.startsWith("broccoli") ? [921,920] : term.startsWith("sperzie") ? [50,951] :
      term==="knolselderij" ? [558,26] : term.startsWith("wortel") ? [71,72] :
      term.startsWith("rode") ? [5459,5461] : term.startsWith("ui") ? [63,64] : [83,84];
    if (raw || (!state && /^(?:rode ui|knolselderij)/.test(term))) return match(pair[0]);
    if (cooked) return match(pair[1],state!=="gekookt");
  }
  if (/^(?:teentjes? )?knoflook(?:teentjes?)?$/.test(term) && (raw || !state)) return match(830);
  const [parsed, other] = parseMeal(name,foods);
  if (!parsed?.food || other) return {};
  if (name==="water") return match(1885);
  // A word in a longer compound is not evidence that the foods are the same.
  const first = clean(parsed.food.name).split(" ")[0];
  return name.split(" ").includes(first) ? {food:parsed.food} : {};
}

// Only convert quantities that are actually present. Never assume one packet,
// one piece or one spoonful when the source has supplied no amount.
function measureGrams(food, label, servings) {
  if (!food || !label || !Number.isInteger(servings) || servings < 1) return;
  const qty=/^(\d+(?:[.,]\d+)?)\s*(g|gram|el|tl|eetlepels?|theelepels?|teentjes?|zak(?:ken)?|stuks?)\.?$/.exec(fold(label));
  if (!qty) return;
  const count=Number(qty[1].replace(",","."));
  const unit=qty[2].replace(/s$/,"");
  const key=({el:"eetlepel",tl:"theelepel",stuk:"stuks"})[unit] ?? unit;
  const measures=food.measures.filter(m=>m.label===key || m.label.startsWith(key+" "));
  const measure=measures.find(m=>m.label===key) ?? measures.find(m=>/\b(middel|medium)\b/.test(m.label)) ??
    (measures.length===1 ? measures[0] : null);
  const mass=["g","gram"].includes(unit) ? 1 : measure?.grams;
  if (!mass) return;
  const grams=Math.round(count*mass*100/servings)/100;
  if (grams>=0.1 && grams<=5000) return grams;
}

export function matchIngredient(item,foods,servings) {
  const {product,recipeMeasure,estimated}=item;
  const {food,approximate}=recipeFood(clean(product).replace(/^\d+ (?:zak|pak|bakje|blikje) /,""),foods);
  const grams=item.grams ?? measureGrams(food,recipeMeasure,servings);
  return {food,grams,...(approximate ? {approximate:true} : {}),
    ...(estimated || (grams && item.grams==null) ? {estimatedGrams:true} : {}),
    ...(recipeMeasure ? {recipeMeasure} : {})};
}
