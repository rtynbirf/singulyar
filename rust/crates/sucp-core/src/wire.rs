//! SUCP 0.1 strict envelope wire validator. Reason strings are shared with JS/Python.
use serde_json::{Map,Value};

pub fn utf16_len(s:&str)->usize{s.encode_utf16().count()}
fn reason<T>(s:&'static str)->Result<T, &'static str>{Err(s)}
fn string(v:&Value,min:usize,max:usize,pattern:bool)->Result<(), &'static str>{
 let s=v.as_str().ok_or("REJECT_TYPE")?; let n=utf16_len(s);
 if n<min||n>max{return reason("REJECT_LIMIT")}
 if pattern&&!(!s.is_empty()&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b==b'_'||b==b'-')){return reason("REJECT_PATTERN")}
 Ok(())
}
fn integer(v:&Value)->Result<i128,&'static str>{
 let n=if let Some(n)=v.as_i64(){n as i128}
 else if let Some(n)=v.as_u64(){n as i128}
 else if let Some(n)=v.as_f64(){
  if n.is_finite()&&n.fract()==0.0&&n.abs()<9_007_199_254_740_992.0{n as i128}else{return reason("REJECT_TYPE")}
 }else{return reason("REJECT_TYPE")};
 if n<=-(1i128<<53)||n>=(1i128<<53){reason("REJECT_TYPE")}else{Ok(n)}
}
fn keys(m:&Map<String,Value>,allowed:&[&str])->Result<(), &'static str>{
 if m.keys().any(|k|!allowed.contains(&k.as_str())){reason("REJECT_UNKNOWN_FIELD")}else{Ok(())}
}
pub fn validate(v:&Value)->Result<(), &'static str>{
 let o=v.as_object().ok_or("REJECT_NOT_OBJECT")?;
 keys(o,&["protocol","version","conversation_id","event_id","sender_account","sender_device","scope","event_type","created_at","expires_at","content_type","crypto","ciphertext","delivery"])?;
 for k in ["protocol","version","conversation_id","event_id","sender_account","sender_device","scope","event_type","content_type","crypto","ciphertext"]{if !o.contains_key(k){return reason("REJECT_MISSING_REQUIRED")}}
 if o["protocol"]!="sucp"{return reason("REJECT_FAIL_CLOSED_PROTOCOL")}
 if integer(&o["version"]).ok()!=Some(1){return reason("REJECT_FAIL_CLOSED_VERSION")}
 string(&o["conversation_id"],16,128,true)?;string(&o["event_id"],22,128,true)?;
 string(&o["sender_account"],16,128,false)?;string(&o["sender_device"],8,128,false)?;
 let sc=o["scope"].as_object().ok_or("REJECT_TYPE")?;
 let kind=sc.get("kind").and_then(Value::as_str).ok_or("REJECT_VALUE")?;
 match kind{
 "device"=>{keys(sc,&["kind","recipient_device"])?;string(sc.get("recipient_device").ok_or("REJECT_VALUE")?,8,128,false)?},
 "account"=>{keys(sc,&["kind","recipient_account"])?;string(sc.get("recipient_account").ok_or("REJECT_VALUE")?,16,128,false)?},
 "group"=>{keys(sc,&["kind","group_id","epoch"])?;string(sc.get("group_id").ok_or("REJECT_VALUE")?,16,128,false)?;if integer(sc.get("epoch").ok_or("REJECT_VALUE")?)?<0{return reason("REJECT_VALUE")}},
 _=>return reason("REJECT_VALUE")
 }
 let et=o["event_type"].as_str().ok_or("REJECT_TYPE")?;
 if !["message","attachment","receipt","key-package","device-manifest","call-control","system"].contains(&et){return reason("REJECT_VALUE")}
 for k in ["created_at","expires_at"]{if let Some(v)=o.get(k){if !v.is_null()&&integer(v)?<0{return reason("REJECT_VALUE")}}}
 string(&o["content_type"],1,128,false)?;
 let c=o["crypto"].as_object().ok_or("REJECT_TYPE")?;
 keys(c,&["suite","nonce","session_ref","signature"])?;
 string(c.get("suite").ok_or("REJECT_MISSING_REQUIRED")?,1,128,false)?;
 string(c.get("nonce").ok_or("REJECT_MISSING_REQUIRED")?,8,256,false)?;
 for (k,n) in [("session_ref",256),("signature",2048)]{if let Some(v)=c.get(k){string(v,0,n,false)?}}
 string(&o["ciphertext"],1,10*1024*1024,false)?;
 if let Some(v)=o.get("delivery"){let d=v.as_object().ok_or("REJECT_TYPE")?;keys(d,&["client_sequence","ack_stage"])?;
 if let Some(x)=d.get("client_sequence"){if integer(x)?<0{return reason("REJECT_VALUE")}}
 if let Some(x)=d.get("ack_stage"){if !x.is_null()&&!["queued","relay_accepted","device_delivered","read"].contains(&x.as_str().unwrap_or("")){return reason("REJECT_VALUE")}}}
 Ok(())
}
pub fn accept(v:&Value,policy:&[&str])->Result<(), &'static str>{validate(v)?;let suite=v["crypto"]["suite"].as_str().ok_or("REJECT_TYPE")?;if !policy.contains(&suite){reason("REJECT_FAIL_CLOSED_SUITE")}else{Ok(())}}
pub fn canonical(v:&Value)->Result<String,&'static str>{
 match v{
 Value::Null=>Ok("null".into()),Value::Bool(b)=>Ok(b.to_string()),
 Value::Number(n)=>{
  let i=if let Some(i)=n.as_i64(){i as i128}
  else if let Some(u)=n.as_u64(){u as i128}
  else if let Some(f)=n.as_f64(){
   if f.is_finite()&&f.fract()==0.0&&f.abs()<9_007_199_254_740_992.0{f as i128}else{return reason("REJECT_TYPE")}
  }else{return reason("REJECT_TYPE")};
  if i<=-(1i128<<53)||i>=(1i128<<53){reason("REJECT_TYPE")}else{Ok(i.to_string())}
 },
 Value::String(s)=>serde_json::to_string(s).map_err(|_|"REJECT_MALFORMED_JSON"),
 Value::Array(a)=>Ok(format!("[{}]",a.iter().map(canonical).collect::<Result<Vec<_>,_>>()?.join(","))),
 Value::Object(m)=>{let mut ks=m.keys().collect::<Vec<_>>();ks.sort_by(|a,b|a.encode_utf16().cmp(b.encode_utf16()));let mut out=Vec::new();for k in ks{out.push(format!("{}:{}",serde_json::to_string(k).map_err(|_|"REJECT_MALFORMED_JSON")?,canonical(&m[k])?));}Ok(format!("{{{}}}",out.join(",")))}
 }
}
const MAX_JSON_DEPTH:usize=64;
fn exceeds_json_depth(raw:&str)->bool{
 let mut depth=0usize;let mut in_string=false;let mut escaped=false;
 for b in raw.bytes(){
  if in_string{
   if escaped{escaped=false}
   else if b==b'\\'{escaped=true}
   else if b==b'"'{in_string=false}
   continue
  }
  if b==b'"'{in_string=true}
  else if b==b'{'||b==b'['{depth+=1;if depth>MAX_JSON_DEPTH{return true}}
  else if b==b'}'||b==b']'{depth=depth.saturating_sub(1)}
 }
 false
}
pub fn validate_raw(raw:&str)->Result<Value,&'static str>{
 if exceeds_json_depth(raw){return reason("REJECT_MALFORMED_JSON")}
 let v:Value=serde_json::from_str(raw).map_err(|_|"REJECT_MALFORMED_JSON")?;validate(&v)?;Ok(v)
}


#[cfg(test)]
mod tests {
 use super::*;
 fn vectors()->Value{serde_json::from_str(include_str!("../../../../СВЯЗЬ/SUCP-0.1/test-vectors.json")).unwrap()}
 #[test] fn shared_envelope_vectors_match_python_js_contract(){
  let v=vectors(); let suites=v["profile"]["policy_suites"].as_array().unwrap().iter().map(|x|x.as_str().unwrap()).collect::<Vec<_>>();
  for c in v["valid"].as_array().unwrap(){let name=c["name"].as_str().unwrap();let e=&c["envelope"];
   assert_eq!(validate(e),Ok(()),"valid/{name}");
   assert_eq!(accept(e,&suites),Ok(()),"accept/{name}");
  }
  for c in v["invalid"].as_array().unwrap(){let name=c["name"].as_str().unwrap();let e=&c["envelope"];let expected=c["reason"].as_str().unwrap();
   if c["layer"]=="accept"{
    assert_eq!(validate(e),Ok(()),"shape/{name}");
    assert_eq!(accept(e,&suites).unwrap_err(),expected,"policy/{name}");
   }else{
    assert_eq!(validate(e).unwrap_err(),expected,"invalid/{name}");
    assert_eq!(accept(e,&suites).unwrap_err(),expected,"accept/{name}");
   }
  }
 }
 #[test] fn shared_canonical_vectors_match(){
  let v=vectors();for c in v["canonical"].as_array().unwrap(){let name=c["name"].as_str().unwrap();let got=canonical(&c["input"]).unwrap();
   if let Some(expected)=c.get("expected").and_then(Value::as_str){assert_eq!(got,expected,"{name}");}
   if let Some(prefix)=c.get("expected_starts").and_then(Value::as_str){assert!(got.starts_with(prefix),"{name}");}
   if let Some(parts)=c.get("expected_contains").and_then(Value::as_array){for p in parts{assert!(got.contains(p.as_str().unwrap()),"{name}");}}
  }
 }
 #[test] fn raw_json_and_numeric_boundaries_fail_closed(){
  for raw in ["{",r#"{"a":"\x41"}"#,&format!("{}1{}","{\"a\":".repeat(10000),"}".repeat(10000))]{
   assert_eq!(validate_raw(raw).unwrap_err(),"REJECT_MALFORMED_JSON");
  }
  assert_eq!(canonical(&serde_json::json!(1.5)).unwrap_err(),"REJECT_TYPE");
  assert_eq!(canonical(&serde_json::json!(true)).unwrap(),"true");
 }
}
