// Reads body composition values from text copied out of a scale app or a body analysis report (on iPhone:
// select the text in a screenshot with Live Text and copy it). Runs on the device only; nothing is sent.
// The result fills the form; you check it before saving.

/**
 * Label -> field. A string is one field; an object picks the field by the unit after the number
 * ("%" or "kg"). null means "known label without a field": it stops the value before it from running on
 * (for example BMI, which Glidepath computes from your height).
 */
const LABELS = {
  // weight
  "gewicht": "weightKg", "lichaamsgewicht": "weightKg", "weight": "weightKg", "body weight": "weightKg",
  "bmi": null, "body mass index": null,
  // fat
  "lichaamsvet": { "%": "fatPct", kg: "fatMassKg" }, "vetpercentage": "fatPct", "body fat": { "%": "fatPct", kg: "fatMassKg" },
  "lichaamsvet massa": "fatMassKg", "lichaamsvetmassa": "fatMassKg", "vetmassa": "fatMassKg", "fat mass": "fatMassKg",
  "onderhuids vet": "subcutaneousFatPct", "subcutaneous fat": "subcutaneousFatPct",
  "visceraal vet": "visceralFat", "visceral fat": "visceralFat",
  // muscle and bone
  "vetvrije massa": "fatFreeMassKg", "vetvrij lichaamsgewicht": "fatFreeMassKg", "vetvrij lichaams": "fatFreeMassKg",
  "fat-free mass": "fatFreeMassKg", "fat free mass": "fatFreeMassKg", "lean body mass": "fatFreeMassKg",
  "spiermassa": "muscleMassKg", "muscle mass": "muscleMassKg", "spieren": "muscleMassKg",
  "spiersnelheid": null, "muscle rate": null,
  "skeletspier": { "%": "skeletalMusclePct", kg: "skeletalMuscleKg" }, "skeletspiermassa": "skeletalMuscleKg",
  "skeletal muscle": { "%": "skeletalMusclePct", kg: "skeletalMuscleKg" }, "skeletal muscle mass": "skeletalMuscleKg",
  "botmassa": "boneMassKg", "bone mass": "boneMassKg",
  "eiwit": { "%": "proteinPct", kg: "proteinKg" }, "eiwitmassa": "proteinKg", "proteïne": { "%": "proteinPct", kg: "proteinKg" },
  "proteine": { "%": "proteinPct", kg: "proteinKg" }, "protein": { "%": "proteinPct", kg: "proteinKg" }, "protein mass": "proteinKg",
  // water
  "lichaamswater": { "%": "waterPct", kg: "waterKg" }, "lichaamsvocht": { "%": "waterPct", kg: "waterKg" },
  "body water": { "%": "waterPct", kg: "waterKg" }, "total body water": { "%": "waterPct", kg: "waterKg" },
  "ecw": "ecwKg", "icw": "icwKg", "ecw/tbw": null,
  // metabolism
  "bmr": "bmrKcal", "basaal metabolisme": "bmrKcal", "basaal metabolisme per dag": "bmrKcal", "basal metabolic rate": "bmrKcal",
  "lichaamsleeftijd": "metabolicAge", "metabolische leeftijd": "metabolicAge", "body age": "metabolicAge", "metabolic age": "metabolicAge",
  // heart
  "hartslag": "heartRateBpm", "heart rate": "heartRateBpm", "cardiale index": "cardiacIndex", "cardiac index": "cardiacIndex",
  // size
  "taille": "waistCm", "tailleomtrek": "waistCm", "buikomvang": "waistCm", "waist": "waistCm", "heupomtrek": "hipCm", "hip": "hipCm",
  // labels that only stop the value before them
  "ideaal lichaamsgewicht": null, "ideaal lichaams": null, "ideale waarde": null, "aanbevolen doelgewicht": null, "ideal body weight": null,
  "lengte": null, "leeftijd": null, "height": null, "age": null,
};

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Longest first, so "lichaamsvet massa" wins over "lichaamsvet" and "skeletspiermassa" over "skeletspier".
const ORDER = Object.keys(LABELS).sort((a, b) => b.length - a.length);
const LABEL_RE = new RegExp(`(?<![\\p{L}/])(${ORDER.map(esc).join("|")})(?![\\p{L}/])`, "giu");
const NUMBER_RE = /(\d+(?:[.,]\d+)?)\s*(kg|%|kcal|bpm|cm)?/i;

/**
 * Returns { values: {field: number}, found: number }. The first value per field wins (a report repeats
 * the weight in its header). Decimal commas are fine.
 */
export function parseBodyText(text) {
  const src = String(text ?? "").replace(/\u00a0/g, " ").replace(/…|\.\.\./g, " ");
  const hits = [];
  for (const m of src.matchAll(LABEL_RE)) hits.push({ label: m[1].toLowerCase(), start: m.index, end: m.index + m[0].length });
  const values = {};
  hits.forEach((hit, i) => {
    const target = LABELS[hit.label];
    if (target === null || target === undefined) return;
    const segment = src.slice(hit.end, hits[i + 1]?.start ?? src.length);
    const m = NUMBER_RE.exec(segment);
    if (!m) return;
    const unit = (m[2] ?? "").toLowerCase();
    const key = typeof target === "string" ? target : target[unit] ?? null;
    if (!key || key in values) return;
    const v = Number(m[1].replace(",", "."));
    if (Number.isFinite(v)) values[key] = v;
  });
  return { values, found: Object.keys(values).length };
}
