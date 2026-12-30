// Coordinates in the central square. The 16 overlapping views vote for distinct
// cells, the four wider views supply context and never contribute extra area.
export function plateRegions(width, height) {
  const side = Math.min(width, height);
  const regions = [[0, 0, width, height]];
  for (const [grid, ratio] of [[4, 0.34], [2, 0.56]]) {
    const size = side * ratio;
    for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
      regions.push([(width - side) / 2 + (side - size) * x / (grid - 1),
        (height - side) / 2 + (side - size) * y / (grid - 1), size, size]);
    }
  }
  return regions;
}

// Coarse foreground mask on the centre of each crop. Count only the part inside
// the assumed plate. A plain rim or empty background adds little or no weight.
export function cellArea(rgba, cell) {
  const col = cell % 4, row = Math.floor(cell / 4);
  let occupied = 0;
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    const u = (col + (x + 0.5) / 16) / 4;
    const v = (row + (y + 0.5) / 16) / 4;
    if ((u - 0.5) ** 2 + (v - 0.5) ** 2 > 0.25) continue;
    const px = Math.max(4, Math.min(219, Math.floor((u - col * 0.22) * 224 / 0.34)));
    const py = Math.max(4, Math.min(219, Math.floor((v - row * 0.22) * 224 / 0.34)));
    const p = (py * 224 + px) * 4;
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    const chroma = Math.max(r, g, b) - Math.min(r, g, b);
    const down = 4 * 224 * 4;
    const detail = Math.abs(rgba[p - 16] - rgba[p + 16]) + Math.abs(rgba[p - down] - rgba[p + down]);
    if (chroma > 27 || detail > 14) occupied++;
  }
  return occupied / (16 * 16 * 16);
}

// Closely related preparations compete for one photo row. Explicit text wins.
const families = [[71, 72], [658, 1014], [1392, 1633, 1635], [1610, 1096], [84, 1314, 5321],
  [246, 2351, 236], [659, 2157], [982, 1457, 121], [305, 1502, 5271], [207, 204, 198, 206]];
export const foodFamily = (code) => families.find((group) => group.includes(code))?.[0] ?? code;
const compound = new Set([5432, 5355, 5363, 5360, 5531, 5393, 1491, 471, 5358, 5532, 5062]);
const extras = new Set([601, 310, 443, 455, 644, 645, 390, 286, 2476]);

export function detectPlate(rankings, areas) {
  const full = rankings[0];
  const main = full[0];
  const mainKey = foodFamily(main.code);
  const clear = main.code && main.score >= 0.24 && main.score - full[1].score >= 0.009;
  const groups = new Map(), suggestions = new Map();
  for (const [i, ranking] of rankings.entries()) {
    for (const { code, score } of ranking.slice(0, i ? 1 : 4)) {
      if (code && score > 0.23) suggestions.set(code, Math.max(suggestions.get(code) ?? 0, score));
    }
    if (i < 1 || i > 16) continue;
    const cell = i - 1;
    const best = ranking[0];
    if (!best.code || best.score < 0.25 || areas[cell] < 0.003) continue;
    const key = foodFamily(best.code);
    const region = rankings[17 + Math.floor(cell / 8) * 2 + Math.floor((cell % 4) / 2)];
    const margin = best.score - ranking[1].score;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ cell, area: areas[cell], code: best.code, score: best.score, margin,
      agrees: foodFamily(region[0].code) === key, supported: region.slice(0, 3).some((v) => foodFamily(v.code) === key) });
  }
  const candidates = [];
  for (const [key, hits] of groups) {
    const peak = hits.reduce((a, b) => a.score >= b.score ? a : b);
    const adjacent = hits.some((a) => hits.some((b) =>
      Math.abs(a.cell % 4 - b.cell % 4) + Math.abs(Math.floor(a.cell / 4) - Math.floor(b.cell / 4)) === 1));
    const local = hits.filter((h) => h.margin >= 0.01 && h.score >= 0.275).length >= 2;
    const context = hits.some((h) => h.agrees);
    // Similarity margins are heuristics, never probabilities. A weak or isolated
    // match remains a suggestion instead of adding to the nutritional totals.
    const wholeSupport = full.slice(0, 3).some((h) => foodFamily(h.code) === key);
    const reliable = adjacent && peak.score >= 0.27 &&
      ((context && hits.some((h) => h.margin >= 0.006)) ||
        ((local || (wholeSupport && peak.margin >= 0.015)) && hits.some((h) => h.supported)));
    const distinct = peak.margin >= 0.022 && peak.score >= 0.30 && peak.supported;
    if (!reliable && !distinct) continue;
    if ((extras.has(key) || compound.has(key)) && key !== mainKey) continue;
    const area = hits.reduce((sum, h) => sum + h.area, 0);
    candidates.push({ code: peak.code, cell: peak.cell, area, strength: peak.score + (context ? 0.01 : 0) });
  }
  // Avoid counting a meal and its components twice, or nearby toppings on a single dish.
  const dominant = (groups.get(mainKey)?.length ?? 0) >= 10;
  let items = candidates.sort((a, b) => b.strength - a.strength).slice(0, 6);
  if (clear && (dominant || compound.has(mainKey) || items.length === 0)) {
    const area = (groups.get(mainKey) ?? []).reduce((sum, h) => sum + h.area, 0);
    items = [{ code: main.code, area, cell: null }];
  } else if (items.length > 1) {
    items = items.filter((item) => !compound.has(item.code));
  }
  const choices = [...suggestions].filter(([code]) => !items.some((item) => item.code === code))
    .sort((a, b) => b[1] - a[1]).slice(0, 5).map(([code]) => {
      const hits = groups.get(foodFamily(code)) ?? [];
      const peak = hits.reduce((best, hit) => !best || hit.score > best.score ? hit : best, null);
      return { code, cell: peak?.cell, area: hits.reduce((sum, h) => sum + h.area, 0) };
    });
  return { items, choices };
}

// Approximate mass for a quarter of a 26 cm plate. These are deliberately
// coarse serving assumptions, not measured densities or NEVO nutrient values.
function referenceGrams(food) {
  const code = food.code;
  const ladle = food.measures.find((m) => /^(groentelepel|opscheplepel)\b/i.test(m.label));
  if (ladle) return ladle.grams * (/^groente/i.test(ladle.label) ? 2 : 3);
  if ([1399, 1391, 513, 246, 236, 2351, 227, 229, 3325, 122].includes(code)) return 50;
  if ([1314, 5321, 84, 60, 2739, 148, 152, 161, 884, 1096].includes(code)) return 85;
  if ([198, 206, 204, 207, 2809, 5593, 213, 431].includes(code)) return 45;
  if ([305, 1502, 5271, 3050, 1491, 197].includes(code)) return 175;
  if (code === 5432) return 95;
  return 135;
}

export function estimateGrams(food, area, diameter) {
  if (!(area > 0 && area <= 1 && diameter >= 15 && diameter <= 40) || extras.has(food.code)) return null;
  const fraction = Math.min(1, area / (Math.PI / 4));
  const grams = referenceGrams(food) * fraction * 4 * (diameter / 26) ** 2;
  return Math.max(5, Math.round(grams / 5) * 5);
}
