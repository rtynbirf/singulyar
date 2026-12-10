use serde_json::{json, Value};
use std::{env, fs, process};

fn arg(name:&str)->String{
 let a:Vec<String>=env::args().collect();
 a.iter().position(|x|x==name).and_then(|i|a.get(i+1)).cloned().unwrap_or_else(||{eprintln!("missing {name}");process::exit(2)})
}
fn hex(s:&str)->String{s.as_bytes().iter().map(|b|format!("{b:02x}")).collect()}
fn decision(name:&str,e:&Value,policy:&[&str])->Value{
 let v=sucp_core::wire::validate(e);
 let a=match &v{Ok(())=>sucp_core::wire::accept(e,policy),Err(r)=>Err(*r)};
 let canonical=if v.is_ok(){sucp_core::wire::canonical(e).ok().map(|s|hex(&s))}else{None};
 json!({"decision":if v.is_ok(){"accept"}else{"reject"},
 "validate_reason":v.err().unwrap_or("OK"),
 "accept_decision":if a.is_ok(){"accept"}else{"reject"},
 "accept_reason":a.err().unwrap_or("OK"),
 "canonical_hex":canonical,
 "case":name})
}
fn main(){
 let vectors_path=arg("--vectors");let out_path=arg("--out");
 let v:Value=serde_json::from_slice(&fs::read(vectors_path).unwrap()).unwrap();
 let policy:Vec<&str>=v["profile"]["policy_suites"].as_array().unwrap().iter().map(|x|x.as_str().unwrap()).collect();
 let mut cases=serde_json::Map::new();
 for c in v["valid"].as_array().unwrap(){let n=c["name"].as_str().unwrap();cases.insert(format!("valid/{n}"),decision(n,&c["envelope"],&policy));}
 for c in v["invalid"].as_array().unwrap(){
  let n=c["name"].as_str().unwrap();let e=&c["envelope"];
  let r=if c["layer"]=="accept"{
   let shape=sucp_core::wire::validate(e);
   let shape_ok=shape.is_ok();
   let shape_reason=shape.as_ref().err().copied().unwrap_or("OK");
   let a=if shape_ok{sucp_core::wire::accept(e,&policy)}else{Err(shape_reason)};
   json!({"decision":if shape_ok{"accept"}else{"reject"},
    "validate_reason":shape_reason,
    "accept_decision":if a.is_ok(){"accept"}else{"reject"},
    "accept_reason":a.err().unwrap_or("OK"),
    "canonical_hex":if shape_ok{sucp_core::wire::canonical(e).ok().map(|s|hex(&s))}else{None}})
  }else{decision(n,e,&policy)};
  cases.insert(format!("invalid/{n}"),r);
 }
 let mut canonical=serde_json::Map::new();
 for c in v["canonical"].as_array().unwrap(){
  let n=c["name"].as_str().unwrap();let got=sucp_core::wire::canonical(&c["input"]).unwrap();
  let exact=c.get("expected").and_then(Value::as_str).map(|s|got==s);
  let starts=c.get("expected_starts").and_then(Value::as_str).map(|s|got.starts_with(s));
  let contains=c.get("expected_contains").and_then(Value::as_array).map(|a|a.iter().all(|s|got.contains(s.as_str().unwrap())));
  canonical.insert(n.to_string(),json!({"got":got,"exact_ok":exact,"starts_ok":starts,"contains_ok":contains}));
 }
 let verdict=json!({"implementation":"sucp-core (Rust)","protocol":v["profile"]["protocol"],"version":v["profile"]["version"],"cases":cases,"canonical":canonical});
 fs::write(out_path,serde_json::to_vec_pretty(&verdict).unwrap()).unwrap();
 println!("Rust verdict written: {out_path}");
}
