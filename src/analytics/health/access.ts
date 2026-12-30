export const HEALTH = {
  "glucose:read": "Sensorglucose en doelbereik",
  "nutrition:read": "Maaltijden, voedingsmiddelen en alcohol",
  "medication:read": "Medicatie en geregistreerde wijzigingen",
  "insulin:read": "Insuline en eigen planning",
  "workouts:read": "Trainingen en dagelijkse beweging",
  "heart_rate:read": "Hartslag en zones",
  "sleep:read": "Slaap en onderbrekingen",
  "recovery:read": "HRV en herstelschattingen",
  "symptoms:read": "Klachten, bijwerkingen en welzijn",
  "logbook:read": "Dagcontext, werkplek en logboek",
  "notes:read": "Vrije tekst binnen gekozen categorieën, kan ook andere gevoelige informatie bevatten",
  "weight:read": "Gewicht",
  "insights:read": "Gecombineerde analyses van toegestane gegevens",
  "reports:read": "Gezondheidsoverzichten voor persoonlijk gebruik en gesprekken met je behandelaar",
  "athlete:read": "Uitgebreid sportprofiel, beperkingen, training en metingen binnen toegestane categorieën",
  "coaching:read": "Coachdoelen, afspraken, ervaren inspanning en terugblikken (ook vrije tekst vereist)",
  "quality:read": "Bronnen, importmomenten en datakwaliteit",
} as const;
export type Permission = keyof typeof HEALTH;
export const permissions = Object.keys(HEALTH) as Permission[];
export const isPermission = (key: string): key is Permission => Object.hasOwn(HEALTH, key);
