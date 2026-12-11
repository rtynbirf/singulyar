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
 for c in v["synthetic_cases"].as_array().unwrap(){
  let n=c["name"].as_str().unwrap();let key=format!("synthetic/{n}");
  if c["synthetic"]=="oversize_ciphertext"{
   let mut e=v["valid"][0]["envelope"].clone();e["ciphertext"]=Value::String("A".repeat(10*1024*1024+1));
   cases.insert(key,decision(n,&e,&policy));
  }else if c["synthetic"]=="raw_invalid_utf8"{
   let bytes=c["bytes"].as_array().unwrap().iter().map(|x|x.as_u64().unwrap() as u8).collect::<Vec<_>>();
   let r=std::str::from_utf8(&bytes).map_err(|_|"REJECT_MALFORMED_UTF8").and_then(sucp_core::wire::validate_raw);
   let ok=r.is_ok();let why=r.err().unwrap_or("OK");
   cases.insert(key,json!({"decision":if ok{"accept"}else{"reject"},"validate_reason":why,
    "accept_decision":if ok{"accept"}else{"reject"},"accept_reason":why,"canonical_hex":null}));
  }else{
   let base=sucp_core::wire::canonical(&v["valid"][0]["envelope"]).unwrap();
   let raw=match c["synthetic"].as_str().unwrap(){
    "raw_truncated"=>base[..(base.len()*7/10)].to_string(),
    "raw_deep_nesting"=>format!("{}1{}","{\"a\":".repeat(10000),"}".repeat(10000)),
    "raw_invalid_escape"=>r#"{"protocol":"\x41","version":1}"#.to_string(),
    "raw_braces_in_string"=>{
     let mut e=v["valid"][0]["envelope"].clone();
     e["ciphertext"]=Value::String(format!("{}{}","{[".repeat(65),"]}".repeat(65)));
     sucp_core::wire::canonical(&e).unwrap()
    },
    _=>String::new()};
   let r=sucp_core::wire::validate_raw(&raw);let ok=r.is_ok();let why=r.err().unwrap_or("OK");
   cases.insert(key,json!({"decision":if ok{"accept"}else{"reject"},"validate_reason":why,
    "accept_decision":if ok{"accept"}else{"reject"},"accept_reason":why,"canonical_hex":null}));
  }
 }
 let mut canonical=serde_json::Map::new();
 for c in v["canonical"].as_array().unwrap(){
  let n=c["name"].as_str().unwrap();let got=sucp_core::wire::canonical(&c["input"]).unwrap();
  let exact=c.get("expected").and_then(Value::as_str).map(|s|got==s);
  let starts=c.get("expected_starts").and_then(Value::as_str).map(|s|got.starts_with(s));
  let contains=c.get("expected_contains").and_then(Value::as_array).map(|a|a.iter().all(|s|got.contains(s.as_str().unwrap())));
  canonical.insert(n.to_string(),json!({"got":got,"exact_ok":exact,"starts_ok":starts,"contains_ok":contains}));
 }
 let mut fuzz=Value::Null;
 if let Some(i)=env::args().position(|x|x=="--fuzz"){
  let args:Vec<String>=env::args().collect();let path=&args[i+1];
  let corpus:Vec<Value>=serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
  let mut decisions=Vec::new();let crashed=0usize;
  for c in &corpus{
   let result=if let Some(raw)=c.get("raw_json").and_then(Value::as_str){sucp_core::wire::validate_raw(raw).map(|_| ())}else{sucp_core::wire::validate(&c["envelope"])};
   match result{Ok(())=>decisions.push("accept"),Err(_)=>decisions.push("reject")}
  }
  fuzz=json!({"total":corpus.len(),"rejected":decisions.iter().filter(|x|**x=="reject").count(),
   "accepted":decisions.iter().filter(|x|**x=="accept").count(),"crashed":crashed,"decisions":decisions});
 }
 let verdict=json!({"implementation":"sucp-core (Rust)","protocol":v["profile"]["protocol"],"version":v["profile"]["version"],"cases":cases,"canonical":canonical,"fuzz":fuzz});
 fs::write(&out_path,serde_json::to_vec_pretty(&verdict).unwrap()).unwrap();
 println!("Rust verdict written: {out_path}");
}
