import { h } from "./lib.js";

/** Brand names are names: the same in every language. */
export const BRANDS = { suunto: "Suunto", garmin: "Garmin" };
export const watchLabel = (provider) => BRANDS[provider] ?? provider ?? "";
export const watchPill = (provider) => h("span", { class: "pill" }, watchLabel(provider));
