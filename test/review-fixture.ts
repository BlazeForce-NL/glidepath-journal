import { openDb } from "../src/db.ts";
import { getSettings } from "../src/settings.ts";
import { localQuery } from "../src/analytics/health/athlete.ts";
import { addDays,localStartUtc } from "../src/analytics/time.ts";

export function reviewFixture(date="2026-03-29",now?:number){
  const tz="Europe/Amsterdam";
  const db=openDb(":memory:"),previous=addDays(date,-1);
  db.exec("INSERT INTO import_job(id,source_type,file_name,file_sha256,raw_path,importer_version,imported_at,status) VALUES (1,'suunto_api','a','a','a','1',1,'ok')");
  let seq=0;
  const src=()=>db.prepare("INSERT INTO source_record(source_type,source_key,import_job_id,record_kind,payload_json) VALUES ('synthetic',?,1,'test','{}')").run(String(++seq)).lastInsertRowid;
  const time=(day:string,minutes=0)=>localStartUtc(day,tz,minutes);
  const start=time(previous,18*60);
  const query=(day=date)=>localQuery({db,tz,settings:getSettings(db)},day,addDays(day,1),now??time(date,10*60));
  const training=(at=start,duration=16)=>Number(db.prepare("INSERT INTO activity_all(source_record_id,sport,start_utc,start_local,utc_offset_minutes,duration_s,elapsed_s,hr_samples,details_json) VALUES (?,'running',?,'',60,?,?,0,?)")
    .run(src(),at,duration*60,duration*60,JSON.stringify({intensity:{heart_rate_zones:[{zone:2,time_s:duration*60}]}})).lastInsertRowid);
  const glucose=(at:number,value=7,series="llu")=>db.prepare("INSERT INTO glucose_reading(source_record_id,series,measured_at_utc,local_timestamp,time_zone,offset_source,tz_resolution,value_mmol_l,source_value,source_unit,device_app) VALUES (?,?,?,'',?,'explicit','exact',?,'108','mg/dL','synthetic')").run(src(),series,at,tz,value);
  function detail(at=start){
    for(let i=-1;i<=16;i++)glucose(at+i*60000,7+i/10);
  }
  const meal=(at=start-3600000)=>db.prepare("INSERT INTO log_entry(occurred_utc,time_zone,meal_name,carbs_meal_g,created_at,updated_at) VALUES (?,?,'Fruit',16,1,1)").run(at,tz);
  const sleep=(day:string,a:number,b:number)=>db.prepare("INSERT INTO sleep_session_all(source_record_id,start_utc,end_utc,utc_offset_minutes,wake_date,duration_s,hrv_avg_ms,hr_avg,updated_at) VALUES (?,?,?,60,?,?,32,62,1)").run(src(),a,b,day,(b-a)/1000);
  return {db,date,previous,time,query,start,training,glucose,detail,meal,sleep};
}
