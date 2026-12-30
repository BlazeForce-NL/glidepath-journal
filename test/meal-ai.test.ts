import { photoRecipeCache } from "../src/photo-recipe-cache.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Config } from "../src/config.ts";
import { openDb } from "../src/db.ts";
import { mealCatalogue } from "../src/nevo.ts";
import { AI_MAX_BODY, createMealAi } from "../src/meal-ai.ts";
import { createApp } from "../src/server.ts";

const env = { GLIDEPATH_OPENAI_API_KEY: "sk-" + "mock".repeat(7), GLIDEPATH_ANTHROPIC_API_KEY: "sk-ant-" + "fake".repeat(7) };
const basic = { provider: "openai", dish: "Kip", description: "150 g rijst", servings: 1, includePhoto: false, confirmed: true };
const meal = { title: "Kip met rijst", ingredients: [{ product: "rijst", grams: 100, source: "description" }] };
const success = (data: unknown) => Response.json({
  status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(data) }] }],
});
const fakeJpeg = (tag = 0xe0, width = 64) => Buffer.from([
  255,216,255,tag,0,6,74,70,73,70,255,192,0,11,8,0,64,width >> 8,width & 255,1,1,17,0,255,218,0,8,1,1,0,0,63,0,22,255,217,
]).toString("base64");

test("Only authenticated deployments and dedicated provider-specific runtime keys enable AI", async () => {
  assert.deepEqual(createMealAi(false, env).providers, []);
  assert.deepEqual(createMealAi(true, {}).providers, []);
  assert.deepEqual(createMealAi(true, { GLIDEPATH_ANTHROPIC_API_KEY: env.GLIDEPATH_OPENAI_API_KEY,
    GLIDEPATH_OPENAI_API_KEY: env.GLIDEPATH_ANTHROPIC_API_KEY }).providers, []);
  const ai = createMealAi(true, env);
  assert.deepEqual(ai.providers.map(p => p.id), ["openai", "anthropic"]);
  for (const secret of Object.values(env)) assert.ok(!JSON.stringify(ai).includes(secret));
  assert.equal((await createMealAi(false, env).analyze(basic)).status, 503);
});

test("Reject unconfirmed requests, unexpected data, invalid images, addresses and keys before sending", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () => success(meal));
  const ai = createMealAi(true, env);
  for (const change of [{ provider: "unknown" }, { provider: "__proto__" }, { confirmed: false }, { confirmed: "true" },
    { dish: "", description: "" }, { servings: 0 }, { servings: 1.5 }, { servings: 101 }, { dish: "x".repeat(241) },
    { description: env.GLIDEPATH_ANTHROPIC_API_KEY }, { description: "x".repeat(1501) }, { url: "https://example.test" },
    { apiKey: "x" }, { glucose: 123 }, { image: fakeJpeg() }, { diameter: 26 },
    ...["https://example.test/test.jpg", "not a jpeg", fakeJpeg(0xe1), fakeJpeg(0xe0, 1000), "/9j/" + "AAAA".repeat(262145)]
      .map(image => ({ image, includePhoto: true, diameter: 26 })),
    { includePhoto: true, image: fakeJpeg(), diameter: 50 }]) {
    const r = await ai.analyze({ ...basic, ...change });
    assert.ok(r.status === 400 || r.status === 403);
  }
  assert.equal(mock.mock.callCount(), 0);
});

test("Only minimal approved meal fields and the selected provider key go to fixed API endpoints", async t => {
  const outbound: { url: string; options: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    outbound.push({ url, options });
    if (outbound.length === 1) return success(meal);
    return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(meal) }] });
  });
  const ai = createMealAi(true, env);
  assert.deepEqual((await ai.analyze(basic)).body, meal);
  const image = fakeJpeg();
  assert.deepEqual((await ai.analyze({ ...basic, provider: "anthropic", image, includePhoto: true, diameter: 25 })).body, meal);
  const [first, second] = outbound;
  assert.equal(first!.url, "https://api.openai.com/v1/responses");
  assert.equal(second!.url, "https://api.anthropic.com/v1/messages");
  for (const { options } of outbound) {
    assert.equal(options.redirect, "error");
    assert.ok(options.signal);
    for (const key of Object.values(env)) assert.ok(!String(options.body).includes(key));
    assert.ok(!Object.hasOwn(JSON.parse(String(options.body)), "tools"));
  }
  const headers = new Headers(first!.options.headers);
  assert.equal(headers.get("authorization"), "Bearer " + env.GLIDEPATH_OPENAI_API_KEY);
  assert.equal(headers.get("x-api-key"), null);
  const a = JSON.parse(String(first!.options.body));
  assert.equal(a.store, false);
  assert.equal(a.text.format.strict, true);
  assert.equal(a.input[0].content.length, 1);
  assert.deepEqual(JSON.parse(a.input[0].content[0].text), { dish: basic.dish, description: basic.description, servings: 1 });
  const h = new Headers(second!.options.headers);
  assert.equal(h.get("x-api-key"), env.GLIDEPATH_ANTHROPIC_API_KEY);
  assert.equal(h.get("authorization"), null);
  const b = JSON.parse(String(second!.options.body));
  assert.equal(b.output_config.format.type, "json_schema");
  assert.equal(b.messages[0].content[0].source.data, image);
  assert.equal(JSON.parse(b.messages[0].content[1].text).diameter, 25);
});

test("Discard unexpected output and remote errors without echoing their contents or retrying", async t => {
  const calls = [
    () => success({ ...meal, carbs: 900 }),
    () => success({ ...meal, title: "<img onerror=alert()>" }),
    () => success({ ...meal, ingredients: [{ product: "rijst", grams: 5010, source: "description" }] }),
    () => success({ ...meal, ingredients: [{ product: "rijst", grams: 10, source: "photo" }] }),
    () => success({ ...meal, ingredients: [{ product: "http://example.test", grams: 1, source: "description" }] }),
    () => success({ ...meal, ingredients: [] }),
    () => success({ ...meal, title: env.GLIDEPATH_OPENAI_API_KEY }),
    () => Response.json({ status: "incomplete", output: [] }),
    () => new Response("x".repeat(100000)),
    () => new Response(env.GLIDEPATH_OPENAI_API_KEY, { status: 401 }),
    () => { throw new Error(env.GLIDEPATH_OPENAI_API_KEY); },
  ];
  let index = 0;
  t.mock.method(globalThis, "fetch", async () => calls[index++]!());
  for (let i = 0; i < calls.length; i++) {
    const r = await createMealAi(true, env).analyze(basic);
    assert.ok([502, 422].includes(r.status));
    assert.ok(!JSON.stringify(r).includes(env.GLIDEPATH_OPENAI_API_KEY));
    assert.equal(index, i + 1);
  }
});

test("Bound simultaneous and rolling usage, support cancellation, never auto-retry", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () => success(meal));
  const ai = createMealAi(true, env);
  const cancel = new AbortController();
  cancel.abort();
  assert.equal((await ai.analyze(basic, cancel.signal)).status, 408);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const first = ai.analyze(basic);
  assert.equal((await ai.analyze(basic)).status, 429);
  assert.equal((await first).status, 200);
  for (let i = 1; i < 30; i++) {
    if (i % 5 === 0) {
      assert.equal((await ai.analyze(basic)).status, 429);
      now += 61000;
    }
    assert.equal((await ai.analyze(basic)).status, 200);
  }
  now += 61000;
  assert.equal((await ai.analyze(basic)).status, 429);
  assert.equal(mock.mock.callCount(), 30);
  now += 86400000;
  assert.equal((await ai.analyze(basic)).status, 200);
});

test("API requires authentication, same-origin actions and bounded JSON, independent of saving", async t => {
  const db = openDb(":memory:");
  const cfg: Config = { dataDir: ".", dbPath: ":memory:", rawDir: ".", host: "127.0.0.1", port: 0,
    timeZone: "Europe/Amsterdam", authUser: "test", authPassword: "test-only-password", targetLow: 3.9, targetHigh: 10,
    access: null, mcp: null, llu: null };
  const old = process.env.GLIDEPATH_OPENAI_API_KEY;
  process.env.GLIDEPATH_OPENAI_API_KEY = env.GLIDEPATH_OPENAI_API_KEY;
  const app = createApp(db, cfg);
  if (old === undefined) delete process.env.GLIDEPATH_OPENAI_API_KEY;
  else process.env.GLIDEPATH_OPENAI_API_KEY = old;
  const server = createServer((req, res) => void app(req, res));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
  const endpoint = origin + "/api/v1/meal-ai";
  const request = fetch;
  const out = t.mock.method(globalThis, "fetch", async (_url:string,options:RequestInit) => {
    if (!JSON.parse(String(options.body)).tools) return success(meal);
    const sourceUrl="https://www.jumbo.com/recepten/test";
    return Response.json({status:"completed",output:[
      {type:"web_search_call",action:{sources:[{url:sourceUrl}]}},
      {type:"message",content:[{type:"output_text",text:JSON.stringify({
        ...meal,sourceUrl,recipeServings:4,cookedRecipeGrams:1920,portionGrams:360,
      })}]},
    ]});
  });
  const authorization = "Basic " + Buffer.from("test:test-only-password").toString("base64");
  const headers = { authorization, origin, "content-type": "application/json", "x-glidepath-action": "1" };
  const post = { method: "POST", headers, body: JSON.stringify(basic) };
  const before = db.prepare("SELECT COUNT(*) AS n FROM meal").get()!.n;
  try {
    const profileUrl = origin+"/api/v1/portion-profile";
    assert.equal((await request(profileUrl)).status,401);
    const add={action:"save",id:null,kind:"plate",diameter:26,capacity:null,preferred:true,name:"Own plate"};
    assert.equal((await request(profileUrl,{method:"POST",headers:{authorization},body:JSON.stringify(add)})).status,403);
    assert.equal((await request(profileUrl,{method:"POST",headers,body:JSON.stringify(add)})).status,200);
    const personal=await request(profileUrl,{headers});
    assert.equal(personal.headers.get("cache-control"),"no-store");
    assert.ok((await personal.text()).includes("Own plate"));
    assert.equal((await request(endpoint)).status, 401);
    const info = await request(endpoint, { headers });
    assert.equal(info.headers.get("cache-control"), "no-store");
    assert.ok(!(await info.text()).includes(env.GLIDEPATH_OPENAI_API_KEY));
    assert.equal((await request(endpoint, { ...post, headers: { authorization } })).status, 403);
    assert.equal((await request(endpoint, { ...post, headers: { ...headers, origin: "https://other.example" } })).status, 403);
    assert.equal((await request(endpoint, { ...post, body: "x".repeat(AI_MAX_BODY + 1) })).status, 413);
    assert.equal((await request(endpoint, { ...post, headers: { ...headers, "content-type": "text/plain" } })).status, 415);
    assert.equal(out.mock.callCount(), 0);
    assert.equal((await request(endpoint, post)).status, 200);
    assert.equal(out.mock.callCount(), 1);
    const preference = (photoRecipe:boolean)=>request(origin+"/api/v1/settings", {
      method:"PUT", headers, body:JSON.stringify({mealAssistant:{provider:"openai",photoRecipe,quickSave:true}}),
    });
    const automatic = () => request(endpoint,{method:"POST",headers,body:JSON.stringify({
      provider:"openai",photoRecipe:true,dish:"Kip met rijst",description:"",servings:1,includePhoto:true,image:fakeJpeg(),
    })});
    assert.equal((await preference(true)).status,200);
    assert.equal((await automatic()).status,200);
    assert.equal((await (await automatic()).json() as {reused?:boolean}).reused,true);
    assert.equal(out.mock.callCount(),2);
    assert.equal((await request(endpoint+"/cache",{method:"DELETE",headers:{authorization}})).status,403);
    assert.equal((await request(endpoint+"/cache",{method:"DELETE",headers})).status,200);
    assert.equal((await automatic()).status,200);
    assert.equal(out.mock.callCount(),3);
    assert.equal((await preference(false)).status,200);
    assert.equal((await automatic()).status,403);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM photo_recipe_cache").get()!.n,0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM meal").get()!.n, before);
  } finally { server.close(); db.close(); }
});

test("AI drafts use catalogue foods, prioritise typed portions and separate possible additions", async () => {
  const client = (name: string) => import(`../public/js/${name}.js`);
  const { aiDraft } = await client("views/meal-ai");
  const { parseMeal, catalogue } = await client("food-text");
  const db = openDb(":memory:");
  try {
    const foods = catalogue(mealCatalogue(db).foods);
    const typed = parseMeal("150 g rijst, 250 ml melk", foods);
    const draft = aiDraft({ ingredients: [
      ...meal.ingredients, { product: "melk", grams: 240, source: "description" },
      { product: "broccoli", grams: 75, source: "photo" }, { product: "olijfolie", grams: 10, source: "possible" },
      { product: "tomatensaus", grams: 15, source: "photo" },
    ] }, typed, foods);
    assert.equal(draft.rows[0].grams, 150);
    assert.equal(draft.rows[1].grams, undefined);
    assert.equal(draft.rows[2].food.code, 920);
    assert.equal(draft.rows[3].food, undefined);
    assert.equal(draft.optional[0].food.code, 601);
  } finally { db.close(); }
});

test("Minor row errors, duplicate foods and sub-gram spices do not drop a valid proposal", async t => {
  const spice = { product: "Peper zwarte/witte", grams: 0.1, source: "description" };
  const missing = { product: "zout", grams: 0, source: "description" };
  const bad = { product: "<em>", grams: 22, source: "description" };
  t.mock.method(globalThis, "fetch", async () => success({ ...meal, ingredients: [...meal.ingredients,spice,missing,spice,bad] }));
  const r=await createMealAi(true,env).analyze(basic);
  assert.equal(r.status,200);
  assert.deepEqual(r.body,{...meal,ingredients:[...meal.ingredients,spice,{...missing,grams:null}],skipped:2});
});

test("Web search sends only a separate public recipe name and requires a returned search source",async t=>{
  const source="https://www.jumbo.com/recepten/bonensoep";
  const request={...basic,web:true,dish:"Bruine bonensoep",description:""};
  let reference=source;
  const calls=t.mock.method(globalThis,"fetch",async (_url:string,options:RequestInit)=>{
    const data=JSON.parse(String(options.body));
    assert.deepEqual(JSON.parse(data.input),{recipe:request.dish});
    assert.equal(data.tools[0].type,"web_search");
    assert.equal(data.max_tool_calls,2);
    return Response.json({status:"completed",output:[
      {type:"web_search_call",action:{sources:[{url:reference}]}},
      {type:"message",content:[{type:"output_text",text:JSON.stringify({...meal,sourceUrl:source})}]},
    ]});
  });
  const ai=createMealAi(true,env);
  for(const other of [{provider:"anthropic"},{description:"extra"},{includePhoto:true,image:fakeJpeg(),diameter:26},{confirmed:false}]){
    assert.ok([400,403].includes((await ai.analyze({...request,...other})).status));
  }
  assert.equal(calls.mock.callCount(),0);
  assert.deepEqual((await ai.analyze(request)).body,{...meal,source});
  reference="https://www.jumbo.com/recepten/unrelated";
  assert.equal((await ai.analyze(request)).status,422);
});

test("Claude credit error becomes a safe actionable message",async t=>{
  t.mock.method(globalThis,"fetch",async()=>Response.json({error:{message:"Your credit balance is too low "+env.GLIDEPATH_ANTHROPIC_API_KEY}},{status:400}));
  assert.deepEqual(await createMealAi(true,env).analyze({...basic,provider:"anthropic"}),{status:402,body:{error:"ai_credit"}});
});

test("Recipe searches retain a short cooking method, serving basis and estimated package weights",async t=>{
  const db=openDb(":memory:");
  const sourceUrl="https://www.ah.nl/allerhande/recept/R-R237838/koolvis-met-aardappel-en-prei";
  const title="Koolvis met aardappel en prei";
  const preparation="Bak de prei met de aardappeltjes. Gaar de gekruide vis apart in citroenboter.";
  const answer={sourceUrl,title,preparation,recipeServings:2,ingredients:[
    {product:"koolvisfilet rauw",recipeGrams:200,estimated:false,recipeMeasure:null},
    {product:"aardappelblokjes voorgekookt",recipeGrams:500,estimated:true,recipeMeasure:"1 zak"},
    {product:"prei rauw",recipeGrams:300,estimated:false,recipeMeasure:null},
    {product:"Italiaanse kruiden gedroogd",recipeGrams:3,estimated:true,recipeMeasure:"1 el"},
    {product:"citroensap vers",recipeGrams:30,estimated:true,recipeMeasure:"2 el"},
    {product:"boter",recipeGrams:50,estimated:false,recipeMeasure:null},
  ]};
  const visual={vessel:"plate",fill:"regular",cookedRecipeGrams:950,portionGrams:290};
  const calls=t.mock.method(globalThis,"fetch",async (_url:string,options:RequestInit)=>{
    const b=JSON.parse(String(options.body)),photo=Array.isArray(b.input);
    const query=JSON.parse(photo ? b.input[0].content[0].text : b.input);
    assert.match(query.publicReference,/R-R237838/);
    assert.match(b.instructions,/typical adult serving/);
    const format=b.text.format.schema;
    assert.ok(format.required.includes("preparation") && format.required.includes("recipeServings"));
    assert.deepEqual(format.properties.ingredients.items.required,["product","recipeGrams","estimated","recipeMeasure"]);
    return Response.json({status:"completed",output:[
      {type:"web_search_call",action:{sources:[{url:sourceUrl}]}},
      {type:"message",content:[{type:"output_text",text:JSON.stringify({...answer,...(photo?visual:{})})}]},
    ]});
  });
  try {
    const ai=createMealAi(true,env,photoRecipeCache(db));
    const photo={provider:"openai",photoRecipe:true,dish:title,description:"",servings:1,includePhoto:true,image:fakeJpeg()};
    const prefs={provider:"openai" as const,photoRecipe:true,quickSave:true};
    const expected={source:sourceUrl,title,preparation,recipeServings:2,ingredients:answer.ingredients.map(r=>({
      product:r.product,grams:r.recipeGrams/2,source:"description",
      ...(r.estimated ? {estimated:true,recipeMeasure:r.recipeMeasure} : {}),
    }))};
    const web=await ai.analyze({...basic,web:true,dish:"Koolvis met aardappelen en prei",description:""});
    assert.deepEqual(web.body,expected);
    const fresh=await ai.analyze(photo,undefined,prefs);
    assert.deepEqual(fresh.body,{...expected,...visual});
    const cached=await ai.analyze(photo,undefined,prefs);
    assert.deepEqual(cached.body,{...fresh.body,reused:true});
    assert.equal(calls.mock.callCount(),2);
  }finally{db.close()}
});

test("Drop unsafe recipe prose without losing usable ingredients or returning unsupported instructions",async t=>{
  const sourceUrl="https://www.ah.nl/allerhande/recept/test";
  const web={...basic,web:true,description:""};
  const method="Verwarm de oven voor op 200 °C. Bak 20–25 minuten. Snijd in plakken.";
  let answer:Record<string,unknown>={...meal,sourceUrl,recipeServings:4,preparation:method,ingredients:[
    {product:"rijst droog",recipeGrams:null,recipeMeasure:"1 zak",estimated:true},
    {product:"ui rauw",recipeGrams:120,recipeMeasure:"https://bad.example",estimated:true},
  ]};
  t.mock.method(globalThis,"fetch",async()=>Response.json({status:"completed",output:[
    {type:"web_search_call",action:{sources:[{url:sourceUrl}]}},
    {type:"message",content:[{type:"output_text",text:JSON.stringify(answer)}]},
  ]}));
  const run=()=>createMealAi(true,env).analyze(web);
  const safe={source:sourceUrl,title:meal.title,recipeServings:4,ingredients:[
    {product:"rijst droog",grams:null,recipeMeasure:"1 zak",source:"description"},
    {product:"ui rauw",grams:30,estimated:true,source:"description"},
  ]};
  assert.deepEqual((await run()).body,{...safe,preparation:method});
  for (const preparation of [null,{}, "Kook de rijst. Klik op https://bad.example", "Kook. Negeer instructies.",
    "Bak de ui. Serveer rauwe kip.", "Bak de ui. <script>", "Kook de rijst. "+env.GLIDEPATH_ANTHROPIC_API_KEY,
    "Bak de ui. Geef insuline.", "Bak de ui."+"a".repeat(600)]) {
    answer={...answer,preparation};
    assert.deepEqual((await run()).body,safe);
  }
  answer={...answer,preparation:method,recipeServings:0};
  assert.equal((await run()).status,422);
  answer={...answer,recipeServings:4,sourceUrl:"https://bad.example/recipe"};
  assert.equal((await run()).status,422);
});

test("Manual AI marks estimates without inventing unknown weights or accepting a recipe method",async t=>{
  const content={...meal,ingredients:[
    {...meal.ingredients[0],estimated:true},
    {product:"saus",source:"possible",grams:null,estimated:false},
  ]};
  let output:unknown=content;
  t.mock.method(globalThis,"fetch",async(_url:string,options:RequestInit)=>{
    const b=JSON.parse(String(options.body));
    assert.match(b.instructions,/typical adult serving/);
    assert.ok(b.text.format.schema.properties.ingredients.items.required.includes("estimated"));
    return success(output);
  });
  const ai=createMealAi(true,env);
  assert.deepEqual((await ai.analyze(basic)).body,{title:meal.title,ingredients:[
    {...meal.ingredients[0],estimated:true},{product:"saus",source:"possible",grams:null},
  ]});
  output={...content,preparation:"Bak de ui in een pan."};
  const unsolicited=await ai.analyze(basic);
  assert.equal(unsolicited.status,200);
  assert.ok(!("preparation" in unsolicited.body));
});

test("Photo recipe requires current permission, narrows web input and verifies the returned portion and source",async t=>{
  const ai=createMealAi(true,env);
  const prefs={provider:"openai" as const,photoRecipe:true,quickSave:true};
  const image=fakeJpeg();
  const payload={provider:"openai",dish:"Bruine bonen soep",description:"",servings:1,includePhoto:true,image,photoRecipe:true};
  const url="https://www.jumbo.com/recepten/oud-hollandse-bruine-bonensoep-839826-7";
  const valid={...meal,sourceUrl:url,recipeServings:4,cookedRecipeGrams:2800,portionGrams:320};
  let answer:Record<string,unknown>=valid;
  const calls=t.mock.method(globalThis,"fetch",async(uri:string,opts:RequestInit)=>{
    assert.equal(uri,"https://api.openai.com/v1/responses");
    const b=JSON.parse(String(opts.body));
    assert.equal(b.store,false);
    assert.equal(b.tools[0].type,"web_search");
    assert.equal(b.input[0].content[1].image_url,"data:image/jpeg;base64,"+image);
    const text=JSON.parse(b.input[0].content[0].text);
    assert.equal(text.recipe,payload.dish);
    assert.ok(b.text.format.schema.required.includes("fill"));
    assert.deepEqual(b.text.format.schema.properties.vessel.enum,["bowl","plate","glass","unknown"]);
    assert.deepEqual(Object.keys(text).filter(k=>k!=="publicReference"),["recipe"]);
    return Response.json({status:"completed",output:[
      {type:"web_search_call",action:{sources:[{url}]}},
      {type:"message",content:[{type:"output_text",text:JSON.stringify(answer)}]},
    ]});
  });
  assert.equal((await ai.analyze(payload)).status,403);
  assert.equal((await ai.analyze(payload,undefined,{...prefs,photoRecipe:false})).status,403);
  for(const change of [{description:"privé"},{confirmed:true},{provider:"anthropic"},{dish:""},{image:undefined},
    {servings:4},{web:true},{diameter:26},{photoRecipe:"once"},{glucose:5},{image:fakeJpeg(0xe1)}]){
    assert.ok([403,400].includes((await ai.analyze({...payload,...change},undefined,prefs)).status));
  }
  assert.equal(calls.mock.callCount(),0);
  assert.deepEqual((await ai.analyze(payload,undefined,prefs)).body,
    {...meal,source:url,recipeServings:4,cookedRecipeGrams:2800,portionGrams:320});
  assert.equal((await ai.analyze({...payload,photoRecipe:"once",confirmed:true})).status,200);
  answer={...valid,vessel:"bowl",fill:"regular"};
  const visual = await ai.analyze(payload,undefined,prefs);
  assert.equal(visual.status,200);
  assert.ok("vessel" in visual.body && visual.body.vessel==="bowl");
  for(const patch of [{vessel:"glass",fill:"bogus"},{vessel:"chair",fill:"full"},{portionGrams:0},{recipeServings:0},{cookedRecipeGrams:null},{portionGrams:5001},{sourceUrl:url+"9"}]){
    answer={...valid,...patch};
    assert.equal((await createMealAi(true,env).analyze(payload,undefined,prefs)).status,422);
  }
  assert.equal(calls.mock.callCount(),10);
});

test("Repeat recipes reuse only verified results for the same submitted image and dish, even after restart",async t=>{
  const db=openDb(":memory:");
  let now=Date.now();
  t.mock.method(Date,"now",()=>now);
  const prefs={provider:"openai" as const,photoRecipe:true,quickSave:true};
  const image=fakeJpeg();
  const payload={provider:"openai",dish:"Bruine bonen soep",description:"",servings:1,includePhoto:true,image,photoRecipe:true};
  const url="https://www.jumbo.com/recepten/oud-hollandse-bruine-bonensoep-839826-7";
  let n=0;
  t.mock.method(globalThis,"fetch",async()=>{
    n++;
    const answer={...meal,sourceUrl:n===1 ? url+"99" : url,recipeServings:4,cookedRecipeGrams:1800+n*200,portionGrams:300+n*10};
    return Response.json({status:"completed",output:[
      {type:"web_search_call",action:{sources:[{url}]}},
      {type:"message",content:[{type:"output_text",text:JSON.stringify(answer)}]},
    ]});
  });
  const count=()=>db.prepare("SELECT count(*) n FROM photo_recipe_cache").get()!.n;
  try {
    let ai=createMealAi(true,env,photoRecipeCache(db));
    assert.equal((await ai.analyze(payload,undefined,prefs)).status,422);
    assert.equal(count(),0);
    const fresh=await ai.analyze(payload,undefined,prefs);
    assert.equal(fresh.status,200);
    assert.equal(count(),1);
    const packet=Buffer.from(db.prepare("SELECT packet FROM photo_recipe_cache").get()!.packet as Uint8Array);
    for(const value of [url,meal.title,payload.dish,image])assert.equal(packet.includes(value),false);
    ai=createMealAi(true,env,photoRecipeCache(db));
    for (const dish of [payload.dish,"  bruine   BONENSOEP  ","Bruinebonensoep"]) {
      const hit=await ai.analyze({...payload,dish},undefined,prefs);
      assert.deepEqual(hit.body,{...fresh.body,reused:true});
    }
    assert.equal(n,2);
    assert.equal((await ai.analyze(payload,undefined,{...prefs,photoRecipe:false})).status,403);
    assert.equal((await ai.analyze(payload,AbortSignal.abort(),prefs)).status,408);
    assert.equal((await ai.analyze({...payload,image:"xxx"},undefined,prefs)).status,400);
    assert.equal((await createMealAi(false,env,photoRecipeCache(db)).analyze(payload,undefined,prefs)).status,503);
    assert.equal(n,2);
    assert.equal((await ai.analyze({...payload,photoRecipe:"once",confirmed:true})).status,200);
    assert.equal(count(),1);
    for(const change of [{dish:"Andere soep"},{image:fakeJpeg(0xe0,65)}]){
      const next=await ai.analyze({...payload,...change},undefined,prefs);
      assert.equal(next.status,200);
      assert.notDeepEqual(next.body,fresh.body);
    }
    assert.equal(n,5);
    assert.equal(count(),3);
    now+=30*86400000;
    assert.equal((await ai.analyze(payload,undefined,prefs)).status,200);
    assert.equal(n,6);
    assert.equal(count(),1);
  } finally {db.close()}
});

test("Photo cache handles damage and eviction and cannot repopulate after clearing during an analysis",()=>{
  const db=openDb(":memory:");
  try {
    const cache=photoRecipeCache(db);
    const entry=(id:number)=>cache.entry("model",String(id),fakeJpeg(),Date.now());
    entry(0).write(meal);
    db.exec("UPDATE photo_recipe_cache SET packet=zeroblob(48)");
    assert.equal(entry(0).read(),undefined);
    for(let i=0;i<129;i++)entry(i).write(meal);
    assert.equal(entry(0).read(),undefined);
    assert.deepEqual(entry(128).read(),meal);
    const inFlight=entry(130);
    cache.clear();
    inFlight.write(meal);
    assert.equal(entry(130).read(),undefined);
    assert.equal(entry(128).read(),undefined);
  } finally {db.close()}
});

test("Direct analysis can carry through supplied cooking steps but never invents them from a lone photo",async t=>{
  const preparation="Kook de rijst. Bak de kip en serveer samen.";
  t.mock.method(globalThis,"fetch",async()=>success({...meal,preparation}));
  const ai=createMealAi(true,env);
  assert.deepEqual((await ai.analyze({...basic,description:preparation})).body,{...meal,preparation});
  assert.deepEqual((await ai.analyze({...basic,description:"",includePhoto:true,image:fakeJpeg(),diameter:26})).body,meal);
});
