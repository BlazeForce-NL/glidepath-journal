/**
 * Exercise library for strength training (docs/strength.md): equipment of an ordinary gym and the exercises on
 * it, with short cues in both languages. Written for Glidepath. General technique cues, not physiotherapy advice.
 * The moving drawings live in public/js/strength-figures.js under the same keys.
 */
import type { Lang } from "./i18n.ts";

export const MUSCLES = ["chest", "back", "shoulders", "biceps", "triceps", "quads", "hamstrings", "glutes", "calves", "core", "lower_back", "hips", "cardio"] as const;
export type Muscle = (typeof MUSCLES)[number];
export const EQUIPMENT_GROUPS = ["free", "machine", "cable", "body", "cardio"] as const;

type Text = readonly [nl: string, en: string];
export const MUSCLE_NAMES: Record<Muscle, Text> = {
  chest: ["Borst", "Chest"], back: ["Rug", "Back"], shoulders: ["Schouders", "Shoulders"], biceps: ["Biceps", "Biceps"], triceps: ["Triceps", "Triceps"],
  quads: ["Bovenbenen voor", "Quads"], hamstrings: ["Hamstrings", "Hamstrings"], glutes: ["Billen", "Glutes"], calves: ["Kuiten", "Calves"], core: ["Buik en romp", "Core"],
  lower_back: ["Onderrug", "Lower back"], hips: ["Heupen", "Hips"], cardio: ["Conditie", "Cardio"],
};

export const EQUIPMENT: Record<string, { group: (typeof EQUIPMENT_GROUPS)[number]; name: Text }> = {
  barbell: { group: "free", name: ["Halterstang met schijven", "Barbell and plates"] },
  rack: { group: "free", name: ["Squatrek", "Squat rack"] },
  bench: { group: "free", name: ["Verstelbare bank", "Adjustable bench"] },
  dumbbell: { group: "free", name: ["Dumbbells", "Dumbbells"] },
  kettlebell: { group: "free", name: ["Kettlebells", "Kettlebells"] },
  ezbar: { group: "free", name: ["EZ-stang", "EZ bar"] },
  trapbar: { group: "free", name: ["Trapbar", "Trap bar"] },
  smith: { group: "free", name: ["Smith-machine", "Smith machine"] },
  legpress: { group: "machine", name: ["Leg press", "Leg press"] },
  hacksquat: { group: "machine", name: ["Hacksquat", "Hack squat"] },
  legext: { group: "machine", name: ["Leg extension", "Leg extension"] },
  legcurl: { group: "machine", name: ["Leg curl zittend", "Seated leg curl"] },
  lyinglegcurl: { group: "machine", name: ["Leg curl liggend", "Lying leg curl"] },
  hipthrust: { group: "machine", name: ["Hipthrustmachine", "Hip thrust machine"] },
  hipmachine: { group: "machine", name: ["Abductor en adductor", "Abductor and adductor"] },
  calfmachine: { group: "machine", name: ["Kuitenmachine", "Calf machine"] },
  chestpress: { group: "machine", name: ["Chest press", "Chest press"] },
  pecdeck: { group: "machine", name: ["Pec deck (butterfly)", "Pec deck"] },
  shoulderpress: { group: "machine", name: ["Shoulder press", "Shoulder press"] },
  latpulldown: { group: "machine", name: ["Lat pulldown", "Lat pulldown"] },
  rowmachine: { group: "machine", name: ["Roeimachine met gewicht", "Row machine (weights)"] },
  assist: { group: "machine", name: ["Optrekmachine met hulp", "Assisted pull-up machine"] },
  abcrunch: { group: "machine", name: ["Buikspiermachine", "Ab crunch machine"] },
  backext: { group: "machine", name: ["Rugstrekbank", "Back extension bench"] },
  cable: { group: "cable", name: ["Kabelstation", "Cable station"] },
  cablerow: { group: "cable", name: ["Zittende kabelroei", "Seated cable row"] },
  pullupbar: { group: "body", name: ["Optrekstang of pull-up rek", "Pull-up bar or rack"] },
  box: { group: "body", name: ["Gym box (plyo box)", "Plyo box"] },
  bands: { group: "body", name: ["Elastieken (weerstandsbanden)", "Resistance bands"] },
  dipbars: { group: "body", name: ["Dipbrug", "Dip bars"] },
  mat: { group: "body", name: ["Mat", "Mat"] },
  abwheel: { group: "body", name: ["Buikspierwiel", "Ab wheel"] },
  rower: { group: "cardio", name: ["Roeimachine (conditie)", "Rowing machine (cardio)"] },
  bike: { group: "cardio", name: ["Fiets of spinningbike", "Exercise bike"] },
  treadmill: { group: "cardio", name: ["Loopband", "Treadmill"] },
};

/** kg: total weight; hand: kg per dumbbell; body: reps with optional extra kg; help: kg of assistance (less is harder); time: seconds. */
export const LOADS = ["kg", "hand", "body", "help", "time"] as const;
export type Load = (typeof LOADS)[number];
export interface Exercise {
  key: string; name: Text; muscle: Muscle; also: Muscle[]; needs: string[]; load: Load;
  /** Movement pattern: alternatives come from the same pattern first. */
  pattern: string;
  /** Smallest usual step in kg. */
  step: number;
  /** One arm or leg at a time: reps count per side. */
  side?: boolean;
  cues: { nl: string[]; en: string[] };
}

const list: Exercise[] = [];
const ex = (key: string, name: Text, muscle: Muscle, also: Muscle[], needs: string, load: Load, pattern: string, step: number, nl: string, en: string, side = false) =>
  list.push({ key, name, muscle, also, needs: needs.split(" ").filter(Boolean), load, pattern, step, ...(side ? { side } : {}), cues: { nl: nl.split("|"), en: en.split("|") } });

ex("back_squat", ["Squat met halterstang", "Barbell back squat"], "quads", ["glutes", "core"], "barbell rack", "kg", "squat", 2.5,
  "Zet je voeten op schouderbreedte en span je buik aan.|Zak alsof je gaat zitten, knieën in de richting van je tenen.|Houd je hele voet op de grond en duw jezelf omhoog.|Zet de veiligheidssteunen op de juiste hoogte.",
  "Feet shoulder-width apart, brace your core.|Sit down, knees in line with your toes.|Keep your whole foot on the floor and push up.|Set the safety bars at the right height.");
ex("goblet_squat", ["Goblet squat", "Goblet squat"], "quads", ["glutes", "core"], "dumbbell", "kg", "squat", 2,
  "Houd één dumbbell rechtop tegen je borst.|Zak tussen je knieën, borst omhoog.|Duw door je hele voet omhoog.", "Hold one dumbbell upright against your chest.|Sit down between your knees, chest up.|Push up through your whole foot.");
ex("smith_squat", ["Squat in Smith-machine", "Smith machine squat"], "quads", ["glutes"], "smith", "kg", "squat", 2.5,
  "Zet je voeten iets voor de stang.|Zak gecontroleerd tot je bovenbenen ongeveer vlak zijn.|Draai de haken terug na de laatste herhaling.", "Feet slightly in front of the bar.|Lower under control until your thighs are about level.|Rotate the hooks back after the last rep.");
ex("leg_press", ["Leg press", "Leg press"], "quads", ["glutes"], "legpress", "kg", "squat", 5,
  "Voeten op heupbreedte, midden op de plaat.|Laat zakken zolang je onderrug tegen de leuning blijft.|Duw uit zonder je knieën op slot te zetten.", "Feet hip-width apart, middle of the plate.|Lower as far as your lower back stays on the pad.|Push out without locking your knees.");
ex("hack_squat", ["Hacksquat", "Hack squat"], "quads", ["glutes"], "hacksquat", "kg", "squat", 5,
  "Rug en schouders tegen het kussen.|Zak rustig, knieën in lijn met je tenen.|Duw door je hele voet omhoog.", "Back and shoulders against the pad.|Lower slowly, knees in line with your toes.|Push up through your whole foot.");
ex("split_squat", ["Bulgaarse split squat", "Bulgarian split squat"], "quads", ["glutes"], "dumbbell bench", "hand", "lunge", 2,
  "Achterste voet op de bank, voorste voet ver genoeg naar voren.|Zak recht omlaag.|Duw vooral met je voorste been omhoog.", "Back foot on the bench, front foot far enough forward.|Lower straight down.|Push up mainly with your front leg.", true);
ex("lunge", ["Lunge met dumbbells", "Dumbbell lunge"], "quads", ["glutes", "hamstrings"], "dumbbell", "hand", "lunge", 2,
  "Stap ruim naar voren.|Zak tot je achterste knie bijna de grond raakt.|Houd je bovenlijf rechtop en stap terug.", "Take a long step forward.|Lower until your back knee almost touches the floor.|Keep your torso upright and step back.", true);
ex("step_up", ["Step-up met dumbbells", "Dumbbell step-up"], "quads", ["glutes"], "dumbbell bench", "hand", "lunge", 2,
  "Zet je hele voet op een stevige verhoging.|Duw met het bovenste been, zet niet af met het onderste.|Stap rustig terug.", "Whole foot on a stable platform.|Push with the top leg, do not jump off the bottom one.|Step down slowly.", true);
ex("leg_extension", ["Leg extension", "Leg extension"], "quads", [], "legext", "kg", "kneeext", 2.5,
  "Draaipunt van het apparaat naast je knie.|Strek rustig en houd bovenaan even vast.|Laat langzaam zakken.", "Line up the machine's pivot with your knee.|Extend smoothly and pause at the top.|Lower slowly.");
ex("deadlift", ["Deadlift", "Deadlift"], "glutes", ["hamstrings", "quads", "lower_back", "back"], "barbell", "kg", "hinge", 5,
  "Stang boven het midden van je voet.|Rug recht en buik aangespannen voordat de stang loskomt.|Duw de grond weg en houd de stang dicht bij je benen.|Stop de set als je rug bol wordt.", "Bar over the middle of your foot.|Back flat and core braced before the bar leaves the floor.|Push the floor away and keep the bar close to your legs.|End the set if your back starts to round.");
ex("trapbar_deadlift", ["Trapbar-deadlift", "Trap bar deadlift"], "glutes", ["quads", "hamstrings", "lower_back"], "trapbar", "kg", "hinge", 5,
  "Ga midden in de trapbar staan.|Borst omhoog, rug recht, armen gestrekt.|Sta op door de grond weg te duwen.", "Stand in the centre of the bar.|Chest up, back flat, arms straight.|Stand up by pushing the floor away.");
ex("rdl", ["Romanian deadlift", "Romanian deadlift"], "hamstrings", ["glutes", "lower_back"], "barbell", "kg", "hinge", 2.5,
  "Knieën licht gebogen en zo houden.|Schuif je heupen naar achteren, stang langs je benen.|Ga terug zodra je rek in je hamstrings voelt.", "Knees slightly bent and kept there.|Push your hips back, bar along your legs.|Come back up when you feel a stretch in your hamstrings.");
ex("db_rdl", ["Romanian deadlift met dumbbells", "Dumbbell Romanian deadlift"], "hamstrings", ["glutes", "lower_back"], "dumbbell", "hand", "hinge", 2,
  "Dumbbells dicht langs je bovenbenen.|Heupen naar achteren, rug recht.|Kom omhoog door je billen aan te spannen.", "Dumbbells close to your thighs.|Hips back, back flat.|Come up by squeezing your glutes.");
ex("kb_swing", ["Kettlebell swing", "Kettlebell swing"], "glutes", ["hamstrings", "core"], "kettlebell", "kg", "hinge", 4,
  "De kracht komt uit je heupen, niet uit je armen.|Laat de kettlebell tussen je benen door zwaaien, rug recht.|Sta bovenaan recht, hang niet naar achteren.", "The power comes from your hips, not your arms.|Swing the bell between your legs with a flat back.|Stand tall at the top, do not lean back.");
ex("hip_thrust", ["Hipthrust met halterstang", "Barbell hip thrust"], "glutes", ["hamstrings"], "barbell bench", "kg", "hip", 5,
  "Schouderbladen op de rand van de bank, kussen om de stang.|Duw je heupen omhoog tot je romp vlak is.|Houd je kin iets ingetrokken.", "Shoulder blades on the edge of the bench, pad on the bar.|Drive your hips up until your torso is level.|Keep your chin slightly tucked.");
ex("hip_thrust_machine", ["Hipthrustmachine", "Hip thrust machine"], "glutes", ["hamstrings"], "hipthrust", "kg", "hip", 5,
  "Rol over je heupen, voeten plat.|Strek je heupen volledig en houd even vast.|Laat rustig zakken.", "Pad across your hips, feet flat.|Extend your hips fully and pause.|Lower slowly.");
ex("leg_curl", ["Leg curl zittend", "Seated leg curl"], "hamstrings", [], "legcurl", "kg", "kneeflex", 2.5,
  "Draaipunt naast je knie, bovenbenen vastgezet.|Trek je hielen onder je.|Laat in ongeveer drie tellen terugkomen.", "Pivot next to your knee, thighs held down.|Pull your heels under you.|Return over about three counts.");
ex("lying_leg_curl", ["Leg curl liggend", "Lying leg curl"], "hamstrings", ["calves"], "lyinglegcurl", "kg", "kneeflex", 2.5,
  "Heupen tegen de bank gedrukt.|Trek je hielen richting je billen.|Laat langzaam zakken.", "Hips pressed into the bench.|Pull your heels towards your glutes.|Lower slowly.");
ex("back_extension", ["Rugstrekking", "Back extension"], "lower_back", ["glutes", "hamstrings"], "backext", "body", "backext", 2.5,
  "Kussen net onder je heupen.|Buig vanuit je heupen en kom omhoog tot je lichaam recht is.|Ga niet verder dan recht.", "Pad just below your hips.|Hinge at the hips and come up until your body is straight.|Do not go past straight.");
ex("calf_raise", ["Kuitheffen staand", "Standing calf raise"], "calves", [], "calfmachine", "kg", "calf", 5,
  "Bal van je voet op de rand.|Laat je hiel zakken zover dat prettig voelt.|Kom helemaal omhoog en houd even vast.", "Ball of your foot on the edge.|Lower your heel as far as feels comfortable.|Rise all the way and pause.");
ex("seated_calf_raise", ["Kuitheffen zittend", "Seated calf raise"], "calves", [], "calfmachine", "kg", "calf", 2.5,
  "Kussen net boven je knieën.|Laat je hielen zakken zover dat prettig voelt.|Kom hoog en houd even vast.", "Pad just above your knees.|Lower your heels as far as feels comfortable.|Rise high and pause.");
ex("reverse_lunge", ["Lunge naar achteren", "Reverse lunge"], "quads", ["glutes", "hamstrings"], "dumbbell", "hand", "lunge", 2,
  "Stap naar achteren en zak recht omlaag.|Houd je voorste voet plat.|Duw met je voorste been terug.", "Step back and lower straight down.|Keep your front foot flat.|Push back up with your front leg.", true);
ex("single_leg_rdl", ["Romanian deadlift op één been", "Single-leg Romanian deadlift"], "hamstrings", ["glutes", "hips"], "dumbbell", "hand", "hinge", 2,
  "Steun zo nodig met één hand.|Schuif je heup naar achteren, rug recht.|Houd je heupen recht naar voren.", "Hold on with one hand if needed.|Push your hip back, back flat.|Keep your hips square.", true);
ex("calf_press", ["Kuiten op de leg press", "Leg press calf press"], "calves", [], "legpress", "kg", "calf", 5,
  "Alleen de bal van je voet onderaan de plaat, veiligheid erop.|Knieën bijna gestrekt.|Duw met je voeten en laat rustig terugkomen, zover dat prettig voelt.", "Only the balls of your feet at the bottom of the plate, safety on.|Knees almost straight.|Push with your feet and return slowly, as far as feels comfortable.");
ex("hip_abduction", ["Benen spreiden (abductor)", "Hip abduction"], "glutes", ["hips"], "hipmachine", "kg", "hipabd", 5,
  "Zit rechtop, kussens aan de buitenkant van je knieën.|Duw rustig naar buiten.|Kom langzaam terug.", "Sit upright, pads on the outside of your knees.|Push out smoothly.|Return slowly.");
ex("hip_adduction", ["Benen sluiten (adductor)", "Hip adduction"], "hips", [], "hipmachine", "kg", "hipadd", 5,
  "Kussens aan de binnenkant van je knieën.|Knijp je benen rustig naar elkaar.|Laat gecontroleerd openen.", "Pads on the inside of your knees.|Squeeze your legs together.|Open under control.");
ex("bench_press", ["Bankdrukken", "Barbell bench press"], "chest", ["triceps", "shoulders"], "barbell bench rack", "kg", "hpush", 2.5,
  "Schouderbladen naar elkaar, voeten stevig op de grond.|Laat de stang naar het midden van je borst zakken.|Ellebogen schuin langs je lichaam, niet recht opzij.|Train je alleen? Zet veiligheidssteunen op borsthoogte of kies dumbbells.", "Shoulder blades together, feet firm on the floor.|Lower the bar to mid-chest.|Elbows at an angle to your body, not straight out.|Training alone? Set safety bars at chest height or use dumbbells.");
ex("db_bench", ["Bankdrukken met dumbbells", "Dumbbell bench press"], "chest", ["triceps", "shoulders"], "dumbbell bench", "hand", "hpush", 2,
  "Start met de dumbbells boven je schouders.|Laat zakken tot naast je borst.|Duw omhoog zonder ze tegen elkaar te slaan.", "Start with the dumbbells above your shoulders.|Lower to the sides of your chest.|Press up without banging them together.");
ex("incline_db_press", ["Schuin bankdrukken met dumbbells", "Incline dumbbell press"], "chest", ["shoulders", "triceps"], "dumbbell bench", "hand", "hpush", 2,
  "Zet de bank op ongeveer 30 graden.|Laat zakken tot naast je bovenborst.|Houd je schouderbladen tegen de bank.", "Set the bench to about 30 degrees.|Lower to the sides of your upper chest.|Keep your shoulder blades on the bench.");
ex("chest_press", ["Chest press", "Chest press machine"], "chest", ["triceps", "shoulders"], "chestpress", "kg", "hpush", 2.5,
  "Stel de stoel in zodat de handvatten op borsthoogte zitten.|Duw naar voren, schouders laag.|Kom langzaam terug.", "Set the seat so the handles are at chest height.|Press forward, shoulders down.|Return slowly.");
ex("push_up", ["Push-up", "Push-up"], "chest", ["triceps", "core"], "mat", "body", "hpush", 2.5,
  "Handen iets breder dan je schouders.|Houd je lichaam als een plank.|Te zwaar? Zet je handen op een bank.", "Hands slightly wider than your shoulders.|Keep your body like a plank.|Too hard? Put your hands on a bench.");
ex("dip", ["Dip", "Dip"], "chest", ["triceps", "shoulders"], "dipbars", "body", "hpush", 2.5,
  "Leun iets naar voren.|Zak tot je bovenarmen ongeveer vlak zijn, niet dieper.|Stop bij pijn aan de voorkant van je schouder.", "Lean slightly forward.|Lower until your upper arms are about level, no deeper.|Stop if the front of your shoulder hurts.");
ex("pec_deck", ["Butterfly", "Pec deck fly"], "chest", [], "pecdeck", "kg", "fly", 2.5,
  "Handvatten op borsthoogte, ellebogen licht gebogen.|Breng je handen rustig naar elkaar.|Ga niet verder terug dan prettig is voor je schouders.", "Handles at chest height, elbows slightly bent.|Bring your hands together smoothly.|Go back only as far as your shoulders like.");
ex("cable_fly", ["Kabelfly", "Cable fly"], "chest", ["shoulders"], "cable", "hand", "fly", 2.5,
  "Eén voet iets naar voren, ellebogen licht gebogen.|Breng je handen in een boog voor je lichaam.|Kom gecontroleerd terug.", "One foot slightly forward, elbows slightly bent.|Bring your hands in an arc in front of you.|Return under control.");
ex("overhead_press", ["Schouderdrukken met halterstang", "Barbell overhead press"], "shoulders", ["triceps", "core"], "barbell rack", "kg", "vpush", 2.5,
  "Span je buik en billen aan.|Duw de stang recht omhoog, hoofd even naar achteren.|Eindig met de stang boven je hoofd.", "Brace your core and glutes.|Press the bar straight up, moving your head back.|Finish with the bar over your head.");
ex("db_shoulder_press", ["Schouderdrukken met dumbbells", "Dumbbell shoulder press"], "shoulders", ["triceps"], "dumbbell bench", "hand", "vpush", 2,
  "Zit rechtop, onderrug tegen de leuning.|Start naast je oren en duw omhoog.|Laat rustig zakken.", "Sit upright, lower back on the pad.|Start beside your ears and press up.|Lower slowly.");
ex("shoulder_press_machine", ["Shoulder press", "Shoulder press machine"], "shoulders", ["triceps"], "shoulderpress", "kg", "vpush", 2.5,
  "Handvatten op schouderhoogte.|Duw omhoog zonder je rug hol te trekken.|Laat rustig zakken.", "Handles at shoulder height.|Press up without arching your back.|Lower slowly.");
ex("lateral_raise", ["Zijwaarts heffen", "Lateral raise"], "shoulders", [], "dumbbell", "hand", "raise", 1,
  "Licht gewicht, ellebogen iets gebogen.|Hef tot schouderhoogte.|Laat langzaam zakken, niet zwaaien.", "Light weight, elbows slightly bent.|Raise to shoulder height.|Lower slowly, no swinging.");
ex("rear_delt_fly", ["Reverse butterfly", "Reverse pec deck"], "shoulders", ["back"], "pecdeck", "kg", "reardelt", 2.5,
  "Zit met je borst tegen de leuning.|Beweeg je armen naar achteren tot naast je schouders.|Houd je schouders laag.", "Sit with your chest on the pad.|Move your arms back until level with your shoulders.|Keep your shoulders down.");
ex("face_pull", ["Face pull", "Face pull"], "shoulders", ["back"], "cable", "kg", "reardelt", 2.5,
  "Kabel op gezichtshoogte, touw vast.|Trek naar je voorhoofd, ellebogen hoog.|Draai je handen iets naar achteren.", "Cable at face height, hold the rope.|Pull towards your forehead, elbows high.|Rotate your hands slightly back.");
ex("lat_pulldown", ["Lat pulldown", "Lat pulldown"], "back", ["biceps"], "latpulldown", "kg", "vpull", 2.5,
  "Pak de stang iets breder dan je schouders.|Trek naar je bovenborst, ellebogen omlaag.|Laat helemaal strekken zonder je schouders op te trekken.", "Grip slightly wider than your shoulders.|Pull to your upper chest, elbows down.|Let your arms extend fully without shrugging.");
ex("pull_up", ["Optrekken", "Pull-up"], "back", ["biceps", "core"], "pullupbar", "body", "vpull", 2.5,
  "Start hangend met actieve schouders.|Trek je borst richting de stang.|Zak helemaal uit, zonder zwaaien.", "Start hanging with active shoulders.|Pull your chest towards the bar.|Lower all the way, no swinging.");
ex("assisted_pull_up", ["Optrekken met hulp", "Assisted pull-up"], "back", ["biceps"], "assist", "help", "vpull", 5,
  "Meer gewicht op dit apparaat betekent meer hulp.|Trek je borst richting de handvatten.|Laat rustig zakken.", "More weight on this machine means more help.|Pull your chest towards the handles.|Lower slowly.");
ex("cable_row", ["Zittend roeien aan de kabel", "Seated cable row"], "back", ["biceps"], "cablerow", "kg", "hpull", 2.5,
  "Zit rechtop, knieën licht gebogen.|Trek naar je navel, schouderbladen naar elkaar.|Leun niet mee naar achteren.", "Sit upright, knees slightly bent.|Pull to your navel, shoulder blades together.|Do not lean back with it.");
ex("row_machine", ["Roeien op apparaat", "Machine row"], "back", ["biceps"], "rowmachine", "kg", "hpull", 2.5,
  "Borst tegen het kussen.|Trek je ellebogen langs je lichaam naar achteren.|Laat helemaal strekken.", "Chest on the pad.|Pull your elbows back along your body.|Let your arms extend fully.");
ex("db_row", ["Roeien met dumbbell", "Dumbbell row"], "back", ["biceps"], "dumbbell bench", "hand", "hpull", 2,
  "Steun met één hand en knie op de bank.|Trek de dumbbell richting je heup.|Houd je rug recht en draai niet mee.", "Support one hand and knee on the bench.|Pull the dumbbell towards your hip.|Keep your back flat and do not twist.", true);
ex("barbell_row", ["Voorovergebogen roeien", "Barbell row"], "back", ["biceps", "lower_back"], "barbell", "kg", "hpull", 2.5,
  "Buig vanuit je heupen, rug recht.|Trek de stang naar je onderbuik.|Laat gecontroleerd zakken.", "Hinge at the hips, back flat.|Pull the bar to your lower belly.|Lower under control.");
ex("biceps_curl", ["Bicepscurl met dumbbells", "Dumbbell curl"], "biceps", [], "dumbbell", "hand", "curl", 1,
  "Ellebogen naast je lichaam.|Krul omhoog zonder te zwaaien.|Laat langzaam zakken.", "Elbows by your sides.|Curl up without swinging.|Lower slowly.");
ex("hammer_curl", ["Hammercurl", "Hammer curl"], "biceps", [], "dumbbell", "hand", "curl", 1,
  "Duimen omhoog, ellebogen stil.|Krul tot voor je schouder.|Laat langzaam zakken.", "Thumbs up, elbows still.|Curl to the front of your shoulder.|Lower slowly.");
ex("ez_curl", ["Bicepscurl met EZ-stang", "EZ bar curl"], "biceps", [], "ezbar", "kg", "curl", 2.5,
  "Pak de schuine delen van de stang.|Houd je bovenarmen stil.|Laat helemaal zakken.", "Grip the angled parts of the bar.|Keep your upper arms still.|Lower all the way.");
ex("cable_curl", ["Bicepscurl aan de kabel", "Cable curl"], "biceps", [], "cable", "kg", "curl", 2.5,
  "Kabel onderaan, ellebogen naast je lichaam.|Krul omhoog en houd even vast.|Laat langzaam zakken.", "Cable at the bottom, elbows by your sides.|Curl up and pause.|Lower slowly.");
ex("triceps_pushdown", ["Triceps pushdown", "Triceps pushdown"], "triceps", [], "cable", "kg", "ext", 2.5,
  "Ellebogen vast naast je lichaam.|Duw omlaag tot je armen gestrekt zijn.|Kom rustig terug tot borsthoogte.", "Elbows fixed by your sides.|Push down until your arms are straight.|Return slowly to chest height.");
ex("overhead_triceps", ["Triceps boven het hoofd", "Overhead triceps extension"], "triceps", [], "dumbbell", "kg", "ext", 2,
  "Houd één dumbbell met twee handen boven je hoofd.|Laat achter je hoofd zakken, ellebogen naar voren.|Strek je armen, buik aangespannen.", "Hold one dumbbell overhead with both hands.|Lower behind your head, elbows forward.|Extend your arms, core braced.");
ex("skullcrusher", ["Skullcrusher", "Skull crusher"], "triceps", [], "ezbar bench", "kg", "ext", 2.5,
  "Lig op de bank, bovenarmen stil.|Laat de stang rustig zakken tot vlak boven je voorhoofd.|Strek je armen rustig.", "Lie on the bench, upper arms still.|Lower the bar slowly to just above your forehead.|Extend your arms smoothly.");
ex("plank", ["Plank", "Plank"], "core", ["shoulders"], "mat", "time", "core", 0,
  "Ellebogen onder je schouders.|Billen en buik aanspannen, lichaam recht.|Stop als je onderrug doorzakt.", "Elbows under your shoulders.|Squeeze glutes and core, body straight.|Stop when your lower back sags.");
ex("side_plank", ["Zijplank", "Side plank"], "core", ["hips"], "mat", "time", "core", 0,
  "Elleboog onder je schouder.|Heupen omhoog tot je lichaam recht is.|Blijf rustig ademen.", "Elbow under your shoulder.|Hips up until your body is straight.|Keep breathing.", true);
ex("dead_bug", ["Dead bug", "Dead bug"], "core", [], "mat", "body", "core", 0,
  "Druk je onderrug tegen de grond.|Strek je tegenovergestelde arm en been.|Kom terug en wissel.", "Press your lower back into the floor.|Extend the opposite arm and leg.|Return and switch.", true);
ex("cable_crunch", ["Crunch aan de kabel", "Cable crunch"], "core", [], "cable", "kg", "core", 2.5,
  "Kniel met het touw naast je hoofd.|Rol je ribben naar je heupen.|Je heupen blijven stil.", "Kneel with the rope beside your head.|Curl your ribs towards your hips.|Keep your hips still.");
ex("ab_crunch", ["Crunch op apparaat", "Ab crunch machine"], "core", [], "abcrunch", "kg", "core", 2.5,
  "Rug tegen de leuning.|Rol naar voren met je buik, trek niet met je armen.|Kom langzaam terug.", "Back on the pad.|Curl forward with your abs, do not pull with your arms.|Return slowly.");
ex("knee_raise", ["Knieheffen hangend", "Hanging knee raise"], "core", ["hips"], "pullupbar", "body", "core", 0,
  "Hang met actieve schouders.|Trek je knieën op en kantel je bekken.|Laat zakken zonder te zwaaien.", "Hang with active shoulders.|Bring your knees up and tilt your pelvis.|Lower without swinging.");
ex("ab_wheel", ["Buikspierwiel", "Ab wheel rollout"], "core", ["shoulders", "back"], "abwheel mat", "body", "core", 0,
  "Start op je knieën, buik aangespannen.|Rol uit zolang je onderrug vlak blijft.|Trek terug met je buik.", "Start on your knees, core braced.|Roll out as far as your lower back stays flat.|Pull back with your abs.");
ex("pallof_press", ["Pallof press", "Pallof press"], "core", [], "cable", "kg", "core", 2.5,
  "Sta zijwaarts van de kabel, handen op je borst.|Duw recht naar voren zonder te draaien.|Houd twee tellen vast.", "Stand sideways to the cable, hands at your chest.|Press straight out without rotating.|Hold for two counts.", true);
ex("farmers_walk", ["Farmer's walk", "Farmer's walk"], "core", ["back", "hips"], "dumbbell", "time", "carry", 2,
  "Zware dumbbells langs je lichaam.|Loop rechtop met kleine passen.|Houd je schouders laag.", "Heavy dumbbells by your sides.|Walk tall with short steps.|Keep your shoulders down.");
ex("rower", ["Roeimachine", "Rowing machine"], "cardio", ["back", "quads"], "rower", "time", "cardio", 0,
  "Duw eerst met je benen, trek dan met je armen.|Kom terug in omgekeerde volgorde.|Geschikt als rustige warming-up.", "Push with your legs first, then pull with your arms.|Return in reverse order.|Works well as an easy warm-up.");
ex("bike", ["Fiets", "Exercise bike"], "cardio", ["quads"], "bike", "time", "cardio", 0,
  "Zadel op heuphoogte.|Been bijna gestrekt in de laagste stand.|Geschikt als rustige warming-up.", "Saddle at hip height.|Leg almost straight at the bottom.|Works well as an easy warm-up.");
ex("treadmill", ["Loopband", "Treadmill"], "cardio", ["quads", "calves"], "treadmill", "time", "cardio", 0,
  "Begin wandelend en bouw rustig op.|Kijk vooruit.|Gebruik de noodstop-clip.", "Start walking and build up gradually.|Look ahead.|Use the safety clip.");

// Second round: more choice for triceps, calves and lower back, at least two exercises per movement, and
// exercises for home that need nothing or only a mat.
ex("cable_overhead_triceps", ["Triceps boven het hoofd aan de kabel", "Cable overhead triceps extension"], "triceps", [], "cable", "kg", "ext", 2.5,
  "Sta met je rug naar de kabel, touw achter je hoofd.|Houd je ellebogen naar voren en stil.|Strek je armen en kom rustig terug.", "Stand with your back to the cable, rope behind your head.|Keep your elbows forward and still.|Extend your arms and return slowly.");
ex("triceps_kickback", ["Triceps kickback", "Triceps kickback"], "triceps", [], "dumbbell bench", "hand", "ext", 1,
  "Steun met één hand en knie op de bank.|Bovenarm langs je lichaam, elleboog stil.|Strek je arm naar achteren zonder te zwaaien.", "Support one hand and knee on the bench.|Upper arm along your body, elbow still.|Extend your arm back without swinging.", true);
ex("close_grip_bench", ["Smal bankdrukken", "Close-grip bench press"], "triceps", ["chest", "shoulders"], "barbell bench rack", "kg", "hpush", 2.5,
  "Handen op schouderbreedte, niet smaller.|Laat de stang naar je onderborst zakken, ellebogen langs je lichaam.|Train je alleen? Zet veiligheidssteunen op borsthoogte.", "Hands shoulder-width apart, no closer.|Lower the bar to your lower chest, elbows along your body.|Training alone? Set safety bars at chest height.");
ex("close_push_up", ["Smalle push-up", "Close-grip push-up"], "triceps", ["chest", "core"], "mat", "body", "hpush", 0,
  "Handen onder je schouders.|Ellebogen dicht langs je lichaam.|Te zwaar? Zet je handen op een tafel of je knieën op de grond.", "Hands under your shoulders.|Elbows close to your body.|Too hard? Put your hands on a table or your knees on the floor.");
ex("single_calf_raise", ["Kuitheffen op één been", "Single-leg calf raise"], "calves", [], "dumbbell", "hand", "calf", 2,
  "Bal van je voet op een rand, dumbbell aan dezelfde kant.|Houd je met je vrije hand vast.|Kom hoog en laat rustig zakken, zover dat prettig voelt.", "Ball of your foot on an edge, dumbbell on the same side.|Hold on with your free hand.|Rise high and lower slowly, as far as feels comfortable.", true);
ex("smith_calf_raise", ["Kuitheffen in Smith-machine", "Smith machine calf raise"], "calves", [], "smith", "kg", "calf", 5,
  "Stang op je bovenrug, bal van je voet op een lage verhoging.|Knieën bijna gestrekt.|Kom hoog, houd even vast en zak rustig.", "Bar on your upper back, balls of your feet on a low platform.|Knees almost straight.|Rise high, pause and lower slowly.");
ex("stair_calf_raise", ["Kuitheffen op de trap", "Calf raise on a step"], "calves", [], "", "body", "calf", 0,
  "Sta met de bal van je voeten op de onderste traptrede.|Houd de leuning vast.|Kom hoog en laat je hielen rustig zakken. Te licht? Doe het op één been.", "Stand with the balls of your feet on the bottom step.|Hold the handrail.|Rise high and lower your heels slowly. Too easy? Use one leg.");
ex("bird_dog", ["Bird dog", "Bird dog"], "lower_back", ["core", "glutes"], "mat", "body", "backext", 0,
  "Handen onder je schouders, knieën onder je heupen.|Strek je tegenovergestelde arm en been, niet hoger dan je rug.|Houd je heupen recht en wissel.", "Hands under your shoulders, knees under your hips.|Extend the opposite arm and leg, no higher than your back.|Keep your hips level and switch.", true);
ex("superman", ["Superman", "Superman"], "lower_back", ["glutes", "back"], "mat", "body", "backext", 0,
  "Lig op je buik, armen naar voren.|Til je armen en benen een klein stukje op en houd twee tellen vast.|Kijk naar de grond. Voelt je rug niet prettig? Kies bird dog.", "Lie face down, arms forward.|Lift your arms and legs slightly and hold for two counts.|Look at the floor. Uncomfortable for your back? Choose bird dog.");
ex("good_morning", ["Good morning", "Good morning"], "lower_back", ["hamstrings", "glutes"], "barbell rack", "kg", "hinge", 2.5,
  "Begin met alleen de stang op je bovenrug.|Knieën licht gebogen, schuif je heupen naar achteren met een rechte rug.|Ga niet verder dan je rug recht blijft.", "Start with just the bar on your upper back.|Knees slightly bent, push your hips back with a flat back.|Go no lower than you can keep your back flat.");
ex("single_leg_extension", ["Leg extension op één been", "Single-leg extension"], "quads", [], "legext", "kg", "kneeext", 2.5,
  "Draaipunt van het apparaat naast je knie.|Strek één been en houd even vast.|Laat langzaam zakken en doe links en rechts evenveel.", "Line up the machine's pivot with your knee.|Extend one leg and pause.|Lower slowly and do the same on both sides.", true);
ex("wall_sit", ["Muurzit", "Wall sit"], "quads", ["glutes"], "", "time", "kneeext", 0,
  "Rug tegen de muur, voeten een stap naar voren.|Zak tot je bovenbenen bijna vlak zijn.|Blijf ademen. Hoger zitten maakt het lichter.", "Back against the wall, feet one step forward.|Slide down until your thighs are almost level.|Keep breathing. Sitting higher makes it easier.");
ex("cable_hip_abduction", ["Been zijwaarts aan de kabel", "Cable hip abduction"], "glutes", ["hips"], "cable", "kg", "hipabd", 2.5,
  "Enkelband om het been dat het verst van de kabel is.|Houd je vast en blijf rechtop.|Beweeg je been rustig opzij en terug.", "Ankle strap on the leg furthest from the cable.|Hold on and stay upright.|Move your leg out to the side and back slowly.", true);
ex("side_leg_raise", ["Been heffen in zijlig", "Side-lying leg raise"], "glutes", ["hips"], "mat", "body", "hipabd", 0,
  "Lig op je zij, lichaam in één lijn.|Hef je bovenste been met je tenen naar voren.|Laat langzaam zakken en rol niet naar achteren.", "Lie on your side, body in one line.|Raise your top leg with your toes pointing forward.|Lower slowly and do not roll back.", true);
ex("cable_hip_adduction", ["Been naar binnen aan de kabel", "Cable hip adduction"], "hips", [], "cable", "kg", "hipadd", 2.5,
  "Enkelband om het been dat het dichtst bij de kabel is.|Houd je vast en blijf rechtop.|Trek je been rustig naar het andere toe.", "Ankle strap on the leg closest to the cable.|Hold on and stay upright.|Pull your leg slowly towards the other one.", true);
ex("side_lying_adduction", ["Onderste been heffen in zijlig", "Side-lying adduction"], "hips", [], "mat", "body", "hipadd", 0,
  "Lig op je zij en zet je bovenste voet voor je neer.|Hef je onderste been gestrekt een klein stukje.|Laat langzaam zakken.", "Lie on your side and place your top foot in front of you.|Raise your bottom leg a little, kept straight.|Lower slowly.", true);
ex("cable_lateral_raise", ["Zijwaarts heffen aan de kabel", "Cable lateral raise"], "shoulders", [], "cable", "hand", "raise", 1.25,
  "Kabel onderaan, handvat in de hand die het verst weg is.|Hef tot schouderhoogte, elleboog iets gebogen.|Laat langzaam zakken.", "Cable at the bottom, handle in the hand furthest away.|Raise to shoulder height, elbow slightly bent.|Lower slowly.", true);
ex("suitcase_carry", ["Lopen met één kettlebell", "Suitcase carry"], "core", ["hips", "back"], "kettlebell", "time", "carry", 4,
  "Eén kettlebell naast je lichaam.|Loop rechtop en leun niet opzij.|Wissel halverwege van hand.", "One kettlebell by your side.|Walk tall and do not lean sideways.|Switch hands halfway.");
ex("crunch", ["Crunch", "Crunch"], "core", [], "mat", "body", "core", 0,
  "Lig op je rug met gebogen knieën.|Rol je schouders van de grond, adem uit.|Trek niet aan je hoofd.", "Lie on your back with bent knees.|Curl your shoulders off the floor, breathe out.|Do not pull on your head.");
ex("bicycle_crunch", ["Fietscrunch", "Bicycle crunch"], "core", ["hips"], "mat", "body", "core", 0,
  "Schouders van de grond, onderrug tegen de mat.|Breng rustig één schouder naar je andere knie.|Wissel zonder haast.", "Shoulders off the floor, lower back on the mat.|Bring one shoulder towards the opposite knee slowly.|Switch without rushing.", true);
ex("reverse_crunch", ["Omgekeerde crunch", "Reverse crunch"], "core", ["hips"], "mat", "body", "core", 0,
  "Lig op je rug, knieën boven je heupen.|Rol je billen van de grond met je buik, zonder zwaai.|Laat langzaam terugrollen.", "Lie on your back, knees above your hips.|Curl your hips off the floor with your abs, no swinging.|Roll back slowly.");
ex("mountain_climber", ["Mountain climber", "Mountain climber"], "core", ["shoulders", "hips"], "mat", "time", "core", 0,
  "Start in de push-uphouding, handen onder je schouders.|Breng om en om je knie naar je borst.|Houd je heupen laag en kies een rustig tempo.", "Start in a push-up position, hands under your shoulders.|Bring your knees to your chest in turn.|Keep your hips low and pick an easy pace.");
ex("hollow_hold", ["Hollow hold", "Hollow hold"], "core", [], "mat", "time", "core", 0,
  "Druk je onderrug tegen de mat.|Til je schouders en gestrekte benen op en blijf ademen.|Komt je rug los? Houd je benen hoger of buig je knieën.", "Press your lower back into the mat.|Lift your shoulders and straight legs and keep breathing.|Back coming off? Keep your legs higher or bend your knees.");
ex("glute_bridge", ["Bruggetje", "Glute bridge"], "glutes", ["hamstrings", "core"], "mat", "body", "hip", 0,
  "Lig op je rug, voeten plat dicht bij je billen.|Duw je heupen omhoog en knijp je billen aan.|Laat rustig zakken. Te licht? Doe het op één been.", "Lie on your back, feet flat close to your glutes.|Push your hips up and squeeze your glutes.|Lower slowly. Too easy? Use one leg.");
ex("air_squat", ["Squat zonder gewicht", "Bodyweight squat"], "quads", ["glutes"], "", "body", "squat", 0,
  "Voeten op schouderbreedte, armen naar voren.|Zak alsof je gaat zitten, hielen op de grond.|Zet een stoel achter je als je twijfelt.", "Feet shoulder-width apart, arms forward.|Sit down, heels on the floor.|Put a chair behind you if you are unsure.");
ex("bodyweight_lunge", ["Lunge zonder gewicht", "Bodyweight lunge"], "quads", ["glutes", "hamstrings"], "", "body", "lunge", 0,
  "Stap naar achteren en zak recht omlaag.|Houd je voorste voet plat.|Steun zo nodig met één hand tegen de muur.", "Step back and lower straight down.|Keep your front foot flat.|Hold the wall with one hand if needed.", true);

// For a home gym without a bench or cables: a box, elastic bands and exercises with only dumbbells or a pull-up bar.
// Bands have no weight in kg, so they count repetitions; a stronger band is the next step.
ex("box_squat", ["Goblet squat naar box", "Goblet box squat"], "quads", ["glutes", "core"], "dumbbell box", "kg", "squat", 2,
  "Box achter je, dumbbell rechtop voor je borst.|Zak rustig tot je de box net raakt.|Blijf gespannen, plof niet neer.", "Box behind you, dumbbell upright at your chest.|Lower until you just touch the box.|Stay tight, do not drop down.");
ex("box_step_up", ["Step-up op box", "Box step-up"], "quads", ["glutes"], "dumbbell box", "hand", "lunge", 2,
  "Hele voet op de box, knie hooguit iets boven je heup.|Duw met het bovenste been, zet niet af met het onderste.|Stap rustig terug.", "Whole foot on the box, knee no more than slightly above your hip.|Push with the top leg, do not jump off the bottom one.|Step down slowly.", true);
ex("box_split_squat", ["Bulgaarse split squat met box", "Bulgarian split squat on a box"], "quads", ["glutes"], "dumbbell box", "hand", "lunge", 2,
  "Wreef van je achterste voet op de laagste kant van de box.|Zak recht naar beneden.|Oefen eerst zonder gewicht.", "Top of your back foot on the lowest side of the box.|Lower straight down.|Practise without weight first.", true);
ex("box_jump", ["Boxsprong", "Box jump"], "quads", ["glutes", "calves"], "box", "body", "jump", 0,
  "Begin met de laagste kant.|Land zacht met je hele voet op de box.|Stap terug, spring niet. Stop als je landing slordig wordt.", "Start with the lowest side.|Land softly with your whole foot on the box.|Step down, do not jump. Stop when your landing gets sloppy.");
ex("squat_jump", ["Squatsprong", "Squat jump"], "quads", ["glutes", "calves"], "", "body", "jump", 0,
  "Zak tot een halve squat.|Spring recht omhoog.|Land zacht en sta stil voor de volgende.", "Lower to a half squat.|Jump straight up.|Land softly and stand still before the next one.");
ex("incline_push_up", ["Push-up met handen op box", "Hands-elevated push-up"], "chest", ["triceps", "core"], "box", "body", "hpush", 0,
  "Box tegen de muur, zodat hij niet schuift.|Lichaam recht van hoofd tot hielen.|Makkelijker dan op de grond.", "Box against the wall so it cannot slide.|Body straight from head to heels.|Easier than on the floor.");
ex("box_dip", ["Dip op box", "Box dip"], "triceps", ["chest", "shoulders"], "box", "body", "ext", 0,
  "Handen op de rand, rug dicht langs de box.|Zak tot je ellebogen hooguit 90 graden gebogen zijn.|Pijn aan de voorkant van je schouder? Kies een andere oefening.", "Hands on the edge, back close to the box.|Lower until your elbows are bent 90 degrees at most.|Pain at the front of your shoulder? Choose another exercise.");
ex("db_floor_press", ["Dumbbell press op de grond", "Dumbbell floor press"], "chest", ["triceps", "shoulders"], "dumbbell mat", "hand", "hpush", 2,
  "Lig op je rug, knieën gebogen.|Zak tot je bovenarmen de grond net raken.|Duw omhoog zonder te stuiteren.", "Lie on your back, knees bent.|Lower until your upper arms just touch the floor.|Press up without bouncing.");
ex("bent_db_row", ["Voorovergebogen roeien met dumbbells", "Bent-over dumbbell row"], "back", ["biceps", "lower_back"], "dumbbell", "hand", "hpull", 2,
  "Buig vanuit je heupen, rug recht.|Trek beide dumbbells naar je heupen.|Vermoeide onderrug? Steun met één hand op een box.", "Hinge at your hips, back flat.|Pull both dumbbells to your hips.|Tired lower back? Support one hand on a box.");
ex("standing_db_press", ["Staand schouderdrukken met dumbbells", "Standing dumbbell press"], "shoulders", ["triceps", "core"], "dumbbell", "hand", "vpush", 2,
  "Billen en buik gespannen.|Duw omhoog vanaf je schouders.|Hol je rug niet.", "Glutes and abs tight.|Press up from your shoulders.|Do not arch your back.");
ex("chin_up", ["Optrekken onderhands", "Chin-up"], "back", ["biceps", "core"], "pullupbar", "body", "vpull", 2.5,
  "Handpalmen naar je toe, op schouderbreedte.|Trek je borst richting de stang.|Zak helemaal uit, zonder zwaaien.", "Palms facing you, shoulder-width apart.|Pull your chest towards the bar.|Lower all the way, no swinging.");
ex("negative_pull_up", ["Optrekken, alleen zakken", "Negative pull-up"], "back", ["biceps", "core"], "pullupbar", "body", "vpull", 0,
  "Stap op een box tot je kin boven de stang is.|Zak in 3 tot 5 seconden uit.|Goede opbouw als optrekken nog niet lukt.", "Step on a box until your chin is above the bar.|Lower for 3 to 5 seconds.|A good way to build up to a full pull-up.");
ex("band_pull_up", ["Optrekken met elastiek", "Band-assisted pull-up"], "back", ["biceps", "core"], "bands pullupbar", "body", "vpull", 0,
  "Elastiek stevig om de stang, voet of knie in de lus.|Trek je borst richting de stang.|Een dikker elastiek helpt meer. Stap er rustig uit.", "Band looped firmly over the bar, foot or knee in it.|Pull your chest towards the bar.|A thicker band helps more. Step out carefully.");
ex("band_row", ["Roeien met elastiek", "Band row"], "back", ["biceps"], "bands mat", "body", "hpull", 0,
  "Zit met gestrekte benen, elastiek om je voeten.|Trek naar je onderste ribben.|Controleer het elastiek op scheurtjes.", "Sit with straight legs, band around your feet.|Pull to your lower ribs.|Check the band for tears.");
ex("band_pulldown", ["Pulldown met elastiek", "Band pulldown"], "back", ["biceps"], "bands pullupbar", "body", "vpull", 0,
  "Elastiek over de stang, zit op je knieën.|Trek je ellebogen naar je zij.|Laat rustig terugkomen.", "Band over the bar, kneel down.|Pull your elbows to your sides.|Let it return slowly.");
ex("band_pull_apart", ["Elastiek uit elkaar trekken", "Band pull-apart"], "shoulders", ["back"], "bands", "body", "reardelt", 0,
  "Armen gestrekt voor je, handen op schouderbreedte.|Trek het elastiek naar je borst.|Houd je schouders laag.", "Arms straight in front, hands shoulder-width apart.|Pull the band to your chest.|Keep your shoulders down.");
ex("band_press", ["Borstdrukken met elastiek", "Band chest press"], "chest", ["triceps", "shoulders"], "bands", "body", "hpush", 0,
  "Elastiek achter je rug, onder je oksels door.|Duw recht naar voren.|Laat rustig terugkomen.", "Band behind your back, under your armpits.|Press straight forward.|Let it return slowly.");
ex("band_shoulder_press", ["Schouderdrukken met elastiek", "Band shoulder press"], "shoulders", ["triceps"], "bands", "body", "vpush", 0,
  "Sta op het elastiek, handen op schouderhoogte.|Duw recht omhoog.|Hol je rug niet.", "Stand on the band, hands at shoulder height.|Press straight up.|Do not arch your back.");
ex("band_curl", ["Biceps curl met elastiek", "Band curl"], "biceps", [], "bands", "body", "curl", 0,
  "Sta op het elastiek.|Ellebogen naast je lichaam.|Laat langzaam zakken.", "Stand on the band.|Elbows at your sides.|Lower slowly.");
ex("band_pushdown", ["Triceps pushdown met elastiek", "Band pushdown"], "triceps", [], "bands pullupbar", "body", "ext", 0,
  "Elastiek over de stang.|Ellebogen blijven naast je lichaam.|Strek je armen helemaal.", "Band over the bar.|Elbows stay at your sides.|Straighten your arms fully.");
ex("band_squat", ["Squat met elastiek", "Band squat"], "quads", ["glutes"], "bands", "body", "squat", 0,
  "Sta op het elastiek, houd het bij je schouders vast.|Zak met je hielen op de grond.|Kom rustig omhoog.", "Stand on the band, hold it at your shoulders.|Lower with your heels on the floor.|Come up smoothly.");
ex("band_rdl", ["Romanian deadlift met elastiek", "Band Romanian deadlift"], "hamstrings", ["glutes", "lower_back"], "bands", "body", "hinge", 0,
  "Sta op het elastiek, knieën licht gebogen.|Duw je heupen naar achteren, rug recht.|Kom omhoog door je billen aan te spannen.", "Stand on the band, knees slightly bent.|Push your hips back, back flat.|Come up by squeezing your glutes.");
ex("band_leg_curl", ["Leg curl met elastiek", "Band leg curl"], "hamstrings", ["calves"], "bands mat", "body", "kneeflex", 0,
  "Lig op je buik, elastiek laag vast en om je enkel.|Trek je hiel naar je bil.|Houd je heupen op de mat.", "Lie face down, band fixed low and around your ankle.|Pull your heel towards your glutes.|Keep your hips on the mat.", true);
ex("band_side_walk", ["Zijwaarts lopen met elastiek", "Banded side walk"], "glutes", ["hips"], "bands", "body", "hipabd", 0,
  "Lus om je benen, net boven je knieën.|Zak licht door je knieën en stap opzij.|Houd spanning op het elastiek.", "Loop around your legs, just above your knees.|Bend your knees slightly and step sideways.|Keep tension on the band.", true);
ex("band_pallof", ["Pallof press met elastiek", "Band Pallof press"], "core", ["hips"], "bands pullupbar", "body", "core", 0,
  "Elastiek op borsthoogte om de paal van het rek.|Sta zijwaarts en duw je handen naar voren.|Laat je niet meedraaien.", "Band at chest height around the post of the rack.|Stand sideways and press your hands forward.|Do not let it turn you.", true);

export const EXERCISES: readonly Exercise[] = list;
/** What is at home until the owner says otherwise. */
export const HOME_BASE: readonly string[] = ["mat"];
export const byKey = new Map(list.map((e) => [e.key, e]));
export const word = (text: Text, lang: Lang): string => text[lang === "en" ? 1 : 0];

export type Item = { exercise: string; sets: number; min: number; max: number; rest: number; kg?: number; rir?: number; note?: string };
/** `place`: at home, on the equipment that is there. Left out means the gym. */
export interface Day { name: string; weekday: number | null; place?: "home"; items: Item[] }
type Slot = [exercise: string, sets: number, min: number, max: number, rest: number];
const day = (nl: string, en: string, slots: Slot[]) => ({ name: [nl, en] as Text, slots });
const FULL_A: Slot[] = [["leg_press", 3, 8, 12, 120], ["chest_press", 3, 8, 12, 90], ["cable_row", 3, 8, 12, 90], ["rdl", 3, 8, 10, 120], ["shoulder_press_machine", 2, 8, 12, 90], ["plank", 3, 30, 60, 60]];
const FULL_B: Slot[] = [["goblet_squat", 3, 8, 12, 120], ["lat_pulldown", 3, 8, 12, 90], ["incline_db_press", 3, 8, 12, 90], ["leg_curl", 3, 10, 15, 75], ["lateral_raise", 2, 12, 15, 60], ["calf_raise", 2, 10, 15, 60], ["pallof_press", 2, 10, 12, 60]];
const warm: Slot = ["bike", 1, 300, 300, 0];

/** Ordinary starting points. Exercises on equipment that is not available are swapped for an alternative. */
interface Template { key: string; name: Text; about: Text; gear?: true; days: { name: Text; slots: Slot[] }[] }
export const TEMPLATES: Template[] = [
  { key: "full1", name: ["Hele lichaam, 1x per week", "Full body, once a week"], about: ["Eén training voor je hele lichaam. Goed om spieren te behouden. Voor meer groei werkt twee keer per week beter.", "One full-body session. Good for keeping muscle. Twice a week works better for growth."],
    days: [day("Hele lichaam", "Full body", [warm, ...FULL_A.slice(0, 5), ["lat_pulldown", 2, 8, 12, 90], ["plank", 2, 30, 60, 60]])] },
  { key: "full2", name: ["Hele lichaam, 2x per week", "Full body, twice a week"], about: ["Twee trainingen om en om. Lukt er één keer, dan ga je de volgende keer verder met de andere.", "Two sessions taking turns. Only managed one? Next time you continue with the other."],
    days: [day("Hele lichaam A", "Full body A", [warm, ...FULL_A]), day("Hele lichaam B", "Full body B", [warm, ...FULL_B])] },
  { key: "split2", name: ["Boven en onder, 2x per week", "Upper and lower, twice a week"], about: ["Eén training voor je bovenlichaam en één voor je benen en romp. Kies dit als je beide meestal haalt.", "One session for the upper body and one for legs and core. Choose this if you usually manage both."],
    days: [day("Bovenlichaam", "Upper body", [warm, ["bench_press", 3, 6, 10, 150], ["lat_pulldown", 3, 8, 12, 90], ["db_shoulder_press", 3, 8, 12, 90], ["cable_row", 3, 8, 12, 90], ["biceps_curl", 2, 10, 15, 60], ["triceps_pushdown", 2, 10, 15, 60]]),
      day("Benen en romp", "Legs and core", [warm, ["back_squat", 3, 6, 10, 150], ["rdl", 3, 8, 10, 120], ["leg_extension", 2, 10, 15, 75], ["leg_curl", 2, 10, 15, 75], ["calf_raise", 3, 10, 15, 60], ["cable_crunch", 3, 10, 15, 60]])] },
  { key: "ppl", name: ["Duwen, trekken, benen, 3x per week", "Push, pull, legs, three times a week"], about: ["Drie kortere trainingen, elk met eigen spiergroepen. Loop of fiets je ook veel? Dan is twee keer per week meestal genoeg.", "Three shorter sessions, each with its own muscle groups. Do you also run or cycle a lot? Then twice a week is usually enough."],
    days: [day("Duwen", "Push", [warm, ["bench_press", 3, 6, 10, 150], ["db_shoulder_press", 3, 8, 12, 90], ["pec_deck", 2, 10, 15, 75], ["lateral_raise", 2, 12, 15, 60], ["triceps_pushdown", 3, 10, 15, 60]]),
      day("Trekken", "Pull", [warm, ["lat_pulldown", 3, 8, 12, 90], ["cable_row", 3, 8, 12, 90], ["face_pull", 2, 12, 15, 60], ["biceps_curl", 3, 10, 15, 60], ["back_extension", 2, 10, 15, 75]]),
      day("Benen", "Legs", [warm, ["back_squat", 3, 6, 10, 150], ["rdl", 3, 8, 10, 120], ["leg_press", 2, 10, 15, 120], ["leg_curl", 2, 10, 15, 75], ["calf_raise", 3, 10, 15, 60], ["plank", 3, 30, 60, 60]])] },
];
/** Separate sessions for home, next to the programme. `gear`: needs more than a mat, so only offered once there is equipment at home. */
const short = (key: string, name: Text, about: Text, slots: Slot[]): Template => ({ key, name, about, days: [{ name, slots }] });
export const SHORTS: Template[] = [
  { ...short("homegymA", ["Home gym A", "Home gym A"], ["Hele lichaam, met wat je thuis hebt staan. Wissel af met B.", "Full body, on the equipment you have at home. Take turns with B."],
    [warm, ["goblet_squat", 3, 8, 12, 90], ["db_bench", 3, 8, 12, 90], ["db_row", 3, 8, 12, 90], ["db_rdl", 3, 8, 12, 90], ["biceps_curl", 2, 10, 15, 60], ["plank", 2, 30, 60, 45]]), gear: true },
  { ...short("homegymB", ["Home gym B", "Home gym B"], ["Hele lichaam, met andere oefeningen dan A. Laat er een dag tussen.", "Full body, with other exercises than A. Leave a day in between."],
    [["rower", 1, 300, 300, 0], ["reverse_lunge", 3, 8, 12, 90], ["db_shoulder_press", 3, 8, 12, 90], ["pull_up", 3, 3, 8, 120], ["hip_thrust", 3, 8, 12, 90], ["overhead_triceps", 2, 10, 15, 60], ["side_plank", 2, 20, 40, 30]]), gear: true },
  short("core15", ["Buikspierkwartier", "Fifteen minutes of core"], ["Buik, zij en onderrug, met alleen een mat. Kan op een rustdag. Houd steeds 2 herhalingen over.", "Abs, sides and lower back with only a mat. Fine on a rest day. Keep 2 repetitions in reserve."],
    [["dead_bug", 2, 8, 12, 30], ["crunch", 2, 10, 20, 30], ["side_plank", 2, 20, 40, 20], ["glute_bridge", 2, 10, 20, 30], ["bird_dog", 2, 8, 12, 30], ["plank", 2, 30, 60, 30]]),
  short("home20", ["Hele lichaam thuis", "Full body at home"], ["Zonder apparaten, voor als je niet naar de sportschool kunt. Dit telt als training, dus niet als rust.", "No equipment, for when you cannot get to the gym. This counts as training, not as rest."],
    [["air_squat", 3, 10, 20, 45], ["push_up", 3, 5, 15, 45], ["bodyweight_lunge", 2, 8, 12, 45], ["glute_bridge", 2, 10, 20, 30], ["bird_dog", 2, 8, 12, 30], ["plank", 2, 30, 60, 30]]),
  short("runner15", ["Heupen en kuiten", "Hips and calves"], ["Voor hardlopers, thuis bij de trap. Liever niet vlak voor een lange of snelle loop.", "For runners, at home by the stairs. Preferably not right before a long or fast run."],
    [["stair_calf_raise", 2, 10, 20, 30], ["side_leg_raise", 2, 10, 15, 30], ["side_lying_adduction", 2, 10, 15, 30], ["glute_bridge", 2, 10, 20, 30], ["wall_sit", 2, 20, 45, 45]]),
];
