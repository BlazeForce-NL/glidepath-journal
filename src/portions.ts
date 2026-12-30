import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PORTIE = {
  version: "2026/2.1",
  nevo: "2025/9.0",
  attribution: "Voedingseenheden en matenbestand, Portie-online versie 2026/2.1 Rijksinstituut voor Volksgezondheid en Milieu.",
  url: "https://portie-online.rivm.nl/",
  license: "https://creativecommons.org/licenses/by/4.0/deed.nl",
  changes: "Selectie van grammen per NEVO-code, ontdubbeld en omgerekend naar de gekozen hoeveelheid.",
};

export interface Measure {
  product: string;
  label: string;
  grams: number;
  note?: string;
}

export interface SavedMeasure extends Measure {
  version: string;
  count: number;
}

let catalogue: Record<string, Measure[]> | undefined;

export function readPortions(data: Buffer): Record<string, Measure[]> {
  if (createHash("sha256").update(data).digest("hex") !== "efb1cb7ff84d6e7ad4ec16bfd627fbf1cadd445770c22b425bdfa5e3e40f3e4e") {
    throw new Error("Onverwacht Portie-online bestand");
  }
  return JSON.parse(data.toString("utf8")) as Record<string, Measure[]>;
}

export function measuresFor(code: number, version: string): Measure[] {
  if (version !== PORTIE.nevo) return [];
  if (!catalogue) {
    try {
      catalogue = readPortions(readFileSync(join(import.meta.dirname, "../seed/portie-2026-2.1.json")));
    } catch {
      // Reject all measure-based writes but keep personal recipes and manual grams available.
      console.warn("Portie-online niet beschikbaar. Controleer het bronbestand en herstart de app.");
      catalogue = {};
    }
  }
  return catalogue[code] ?? [];
}
