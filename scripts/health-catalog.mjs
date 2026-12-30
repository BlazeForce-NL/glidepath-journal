import { registry, schema, outputSchema } from "../src/mcp/health.ts";
import { HEALTH } from "../src/analytics/health/access.ts";
import { readFileSync, writeFileSync } from "node:fs";

const catalog = Object.entries(registry).map(([name, [description, permissions, mode]]) => ({
  name,
  description,
  permissions,
  inputSchema: schema(mode,undefined,name),
  outputSchema: outputSchema(name),
}));
if (process.argv.includes("--json")) {
  console.log(JSON.stringify(catalog, null, 2));
} else {
  const path = "docs/health-mcp-catalog.md";
  const list = [
    "# GlidePath MCP-toolcatalogus",
    "",
    "De " +
      catalog.length +
      " functies in dit profiel zijn alleen-lezen. De [handleiding](health-mcp.md) beschrijft de velden, eenheden en grenzen.",
    "De bestaande functie `get_glidepath_weekly_summary` staat apart in de [handleiding voor ChatGPT](mcp.md).",
    "",
    "De tabellen zijn gegenereerd met `node scripts/health-catalog.mjs`. Voeg `--json` toe voor de volledige invoer- en uitvoerschema’s met geneste typen.",
    "De bron van de uitvoerschema’s is [Rows](../src/analytics/health/operations.ts). De gegenereerde [veldschema’s](../src/mcp/health-shapes.ts) worden ook via `tools/list` aangeboden.",
    "",
    "## Rechten",
    "",
    "| Recht | Betekenis |",
    "|---|---|",
    ...Object.entries(HEALTH).map(([key, title]) => "| `" + key + "` | " + title + " |"),
    "",
    "## Aanroepen",
    "",
    "Iedere aanroep accepteert ook `limit` en `cursor`. Vierkante haken geven optionele parameters aan. Alle genoemde rechten zijn vereist. Bij de tijdlijn gelden daarbovenop de gekozen bronrechten.",
    "",
    "| Naam | Doel | Parameters | Rechten |",
    "|---|---|---|---|",
  ];
  for (const { name, description, permissions, inputSchema: s } of catalog) {
    const params = Object.keys(s.properties)
      .filter((k) => k !== "limit" && k !== "cursor")
      .map((k) => (s.required.includes(k) ? k : "[" + k + "]"));
    list.push(
      "| `" + name + "` | " + description + " | " + (params.join(", ") || "—") + " | " + permissions.join(", ") + " |",
    );
  }
  list.push(
    "",
    "## Velden per resultaatrij",
    "",
    "Varianten staan op afzonderlijke regels. Een leeg resultaat heeft een lege lijst in `data`.",
    "",
  );
  for (const { name, outputSchema: s } of catalog) {
    const row = s.properties.data.items;
    list.push(
      "### `" + name + "`",
      "",
      "" +
        (row.anyOf ?? [row])
          .map(
            (o) =>
              "- " +
              Object.keys(o.properties)
                .map((k) => "`" + k + "`")
                .join(", "),
          )
          .join("\n"),
      "",
    );
  }
  const doc = list.join("\n");
  if (process.argv.includes("--check")) {
    if (readFileSync(path, "utf8").replaceAll("\r", "") !== doc) throw Error("Regenerate health catalog");
  } else writeFileSync(path, doc);
}
