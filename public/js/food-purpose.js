import { select } from "./lib.js";
import { getLang } from "./i18n.js";
export const lang = (nl, en) => (getLang() === "nl" ? nl : en);
export const purposeLabel = () => lang("Doel van de voeding", "Food purpose");
export const purposeField = (value) =>
  select(
    [
      ["", "–"],
      ["regular", lang("Gewone maaltijd", "Regular meal")],
      ["sport", lang("Sportvoeding", "Sports nutrition")],
      ["prevention", lang("Daling voorkomen", "Prevent a drop")],
      ["correction", lang("Lage glucose corrigeren", "Correct low glucose")],
    ],
    value ?? "",
  );
