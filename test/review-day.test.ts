import assert from "node:assert/strict";
import { test,type TestContext } from "node:test";
import { mkdtempSync,writeFileSync,rmSync,statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { reviewFixture } from "./review-fixture.ts";
import { addDays } from "../src/analytics/time.ts";
import { briefing } from "../src/analytics/health/athlete.ts";
import { answerReview,dayStart,workoutReview,nightReview } from "../src/analytics/health/sport-review.ts";
import { logRoute,openServerDb,privateDatabase,releaseInfo } from "../src/operations.ts";
import {execFileSync} from "node:child_process";
import { readRows } from "../src/athlete.ts";

function setup(t:TestContext){
  const f=reviewFixture();
  t.after(()=>f.db.close());
  return f;
}
test("a missing or isolated reading never creates a flat exercise response",t=>{
  const f=setup(t);
  const empty=dayStart(f.query());
  assert.equal(empty.session,null);assert.equal(empty.night,null);
  const id=f.training();
  f.glucose(f.start+60000);
  const w=workoutReview(f.query(f.previous),id,7)!;
  assert.equal(w.session.usable,false);
  assert.equal(w.session.change,null);
  assert.equal(w.compare.median,null);
  assert.equal(w.session.eligible,false);
  assert.equal(workoutReview(f.query(f.previous),id+1,28),null);
});
test("daily briefing and workout agree on minute evidence, only earlier days qualify",t=>{
  const f=setup(t);
  const id=f.training(); f.detail();
  for(let i=1;i<=4;i++){
    const at=f.start-i*86400000;
    f.training(at);f.detail(at);
  }
  const d=dayStart(f.query());
  const w=workoutReview(f.query(f.previous),id,28)!;
  assert.equal(w.session.sourceResolution,"detail");assert.ok(w.session.detailN>=15);
  assert.deepEqual(d.session,w.session);
  assert.deepEqual(briefing(f.query())[0]!.trainingReview,d);
  assert.equal(w.compare.total,4);
  assert.equal(w.compare.matched,4);
  assert.ok(w.compare.median!=null);
  assert.equal(dayStart(f.query(addDays(f.previous,-1))).session?.id,2);
  f.training(f.start+60*60000);
  const two=workoutReview(f.query(f.previous),id,28)!;
  assert.equal(two.sameDay.length,2);
  assert.equal(two.session.eligible,false);
  assert.equal(two.compare.median,null);
});
test("DST night uses the watch blocks only and seven prior nights before showing the median",t=>{
  const f=setup(t);
  const a=f.time(f.previous,23*60),b=f.time(f.date,7*60);
  assert.equal(b-a,7*3600000);
  f.sleep(f.date,a,a+3*3600000);
  f.sleep(f.date,a+3.5*3600000,b);
  for(let i=a;i<b;i+=900000)f.glucose(i,i===a+3*3600000?17:6,"historic");
  const first=nightReview(f.query(),f.date);
  assert.equal(first.night?.blocks.length,2);
  assert.equal(first.night?.glucose.measured,26);
  assert.equal(first.night?.glucose.median,6);
  assert.equal(first.baseline.hr.median,null);
  for(let i=1;i<=7;i++){
    const date=addDays(f.date,-i),end=f.time(date,420);
    f.sleep(date,end-8*3600000,end);
  }
  const id=f.training();
  const home=dayStart(f.query());
  assert.equal(home.afterSession,true);
  assert.equal(home.baseline.sleepSeconds.median,8*3600);
  assert.deepEqual(workoutReview(f.query(f.previous),id,7)?.night,home.night);
  assert.equal(dayStart(f.query(f.previous)).afterSession,false);
});
test("recovery and snack answers merge atomically without creating a second meal",t=>{
  const f=setup(t),id=f.training();
  f.meal();
  const q=f.query(f.previous);
  const view=()=>workoutReview(q,id,28)!;
  const before=view(),link=before.food[0]?.ref;
  assert.ok(link);
  assert.throws(()=>answerReview(q,id,{field:"snack",value:"yes",link:"other",revision:null}));
  answerReview(q,id,{field:"snack",value:"yes",link,revision:null});
  const after=view();
  assert.equal(after.linked,link);
  assert.throws(()=>answerReview(q,id,{field:"snack",value:"no",revision:null}));
  assert.throws(()=>answerReview(q,id,{field:"nextRecovery",value:11,revision:after.revision}));
  answerReview(q,id,{field:"nextRecovery",value:6,revision:after.revision});
  const updated=view();
  assert.equal(updated.linked,link);assert.equal(updated.session.nextRecovery,6);assert.equal(updated.session.snack,"yes");
  assert.equal(updated.food.length,1);
  assert.equal(readRows(f.db,"feedback").length,1);
  assert.equal(JSON.stringify(readRows(f.db,"feedback")).includes("_snackRef"),false);
});
test("version diagnostics and log templates do not echo user input",t=>{
  const f=setup(t);
  assert.ok(releaseInfo(f.db).migration);
  assert.equal(logRoute("/api/v1/journal/182?test=private"),"/api/v1/:route");
  assert.equal(logRoute("/oauth/token?x=sensitive"),"/oauth/:route");
  assert.equal(logRoute("/private/123"),"/:resource");
  assert.equal(logRoute("/healthz"),"/healthz");
});
test("database and sidecars are owner-only, unrelated files keep their mode",()=>{
  if(process.platform==="win32")return; // Unix deployment only, Windows ACLs are tested separately.
  const dir=mkdtempSync(join(tmpdir(),"gp-mode-")),path=join(dir,"glidepath.db");
  try{
    for(const suffix of ["","-wal","-shm",".other"])writeFileSync(path+suffix,"synthetic");
    const mode=(p:string)=>statSync(p).mode&0o777,other=mode(path+".other");
    privateDatabase(path);
    assert.equal(mode(dir),0o700);
    for(const suffix of ["","-wal","-shm"])assert.equal(mode(path+suffix),0o600);
    assert.equal(mode(path+".other"),other);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test("a second SQLite process cannot detach a running server's WAL",()=>{
  if(process.platform==="win32")return;
  const dir=mkdtempSync(join(tmpdir(),"gp-lock-")),path=join(dir,"test.db");
  const mask=process.umask();
  try{
    const db=openServerDb(path,true);
    try{
      db.exec("CREATE TABLE sample(val INTEGER);INSERT INTO sample VALUES(1)");
      const inode=statSync(path+"-wal").ino;
      const read=()=>execFileSync(process.execPath,["--input-type=module","--disable-warning=ExperimentalWarning","-e",
        "import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);console.log(db.prepare('SELECT count(*) n FROM sample').get().n);db.close();",path],{encoding:"utf8"}).trim();
      assert.equal(read(),"1");
      assert.equal(statSync(path+"-wal").ino,inode);
      db.exec("INSERT INTO sample VALUES(2)");
      assert.equal(read(),"2");
      for(const suffix of ["","-wal","-shm"])assert.equal(statSync(path+suffix).mode&0o777,0o600);
    }finally{db.close();}
  }finally{process.umask(mask);rmSync(dir,{recursive:true,force:true});}
});
