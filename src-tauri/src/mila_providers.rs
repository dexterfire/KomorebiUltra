//! Native-only per-capability OpenAI-compatible provider selection.
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{multipart, Client, RequestBuilder, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, path::{Path, PathBuf}, sync::LazyLock, time::{Duration, Instant}};
use tauri::{AppHandle, Manager, Wry};

const FILE: &str = "mila-provider-profiles-v1.json";
const DEFAULT: &str = "builtin";
const MANUAL: &str = "manual";
const BUDDY: &str = "buddy-hy4-free";
const BUDDY_BASE: &str = "http://127.0.0.1:57896/openai/v1";
const LIQUID: &str = "liquid-cpu";
const LIQUID_BASE: &str = "http://127.0.0.1:20743/v1";
const LIQUID_MODEL: &str = "mila-liquid-vl-cpu";
const BRIDGE: &str = "http://127.0.0.1:20741";
const MAX_WAV: usize = 4 * 1024 * 1024;
const MAX_JSON: usize = 96 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Capability { Vision, Stt, Text, Tts }
impl Capability {
    const ALL: [Self; 4] = [Self::Vision, Self::Stt, Self::Text, Self::Tts];
    fn name(self) -> &'static str { match self { Self::Vision=>"vision",Self::Stt=>"stt",Self::Text=>"text",Self::Tts=>"tts" } }
    fn model(self) -> &'static str { match self { Self::Vision=>"komorebi-vision",Self::Stt=>"gemini-3.5-transcribe",Self::Text=>"komorebi-fast",Self::Tts=>"" } }
    fn label(self) -> &'static str { match self { Self::Vision=>"Gemini Flash (облако)",Self::Text=>"Antigravity Tools / AI Free Proxy",Self::Stt=>"Whisper (CPU, локально)",Self::Tts=>"Голос из меню Милы" } }
    fn path(self) -> &'static str { match self { Self::Vision|Self::Text=>"chat/completions",Self::Stt=>"audio/transcriptions",Self::Tts=>"audio/speech" } }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderRequest { capability: Capability, provider_id: String, manual: Option<ManualInput> }
// Avoid Debug and Serialize on plaintext credentials.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManualInput { endpoint: String, model: String, api_token: Option<String> }
#[derive(Serialize, Deserialize)]
struct StoredManual { endpoint: String, model: String, sealed_token: Option<String> }
#[derive(Default, Serialize, Deserialize)]
struct StoredRoute { active: Option<String>, manual: Option<StoredManual> }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProviderState { active_id: String, cards: Vec<ProviderCard>, manual: Option<ManualSnapshot> }
#[derive(Serialize)]
struct ProviderCard { id: String, label: String, location: &'static str, status: &'static str, note: &'static str, selectable: bool }
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ManualSnapshot { endpoint: String, model: String, has_stored_token: bool }
#[derive(Serialize)]
pub(crate) struct ProviderActionResult { ok: bool, message: &'static str }
impl ProviderActionResult {
    fn from(r: Result<(),String>, success:&'static str)->Self {
        Self{ok:r.is_ok(),message:if r.is_ok(){success}else{"Провайдер не подтверждён. Проверь адрес, модель, ключ и доступность."}}
    }
}
struct Route { base: Url, model: String, token: Option<String> }
struct Tested { at: Instant, base: String, model: String, token: Option<String> }
type Profiles = BTreeMap<Capability, StoredRoute>;
static MUTATION: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(||tokio::sync::Mutex::new(()));
static TESTED: LazyLock<parking_lot::Mutex<BTreeMap<Capability,Tested>>> = LazyLock::new(||parking_lot::Mutex::new(BTreeMap::new()));
static HTTP: LazyLock<Result<Client,reqwest::Error>> = LazyLock::new(|| Client::builder()
    .redirect(reqwest::redirect::Policy::none()).no_proxy().connect_timeout(Duration::from_secs(5))
    .timeout(Duration::from_secs(33)).build());

fn profile_path(app:&AppHandle<Wry>)->Result<PathBuf,String> {
    Ok(app.path().app_data_dir().map_err(|_|"Mila configuration directory unavailable")?.join(FILE))
}
fn read_profiles(path:&Path)->Result<Profiles,String> {
    match std::fs::read(path) {
        Ok(b) if b.len() < 128*1024 => serde_json::from_slice(&b).map_err(|_|"Invalid Mila configuration".into()),
        Err(e) if e.kind()==std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        _=>Err("Mila configuration is unreadable".into()),
    }
}
fn save_profiles(path:&Path, p:&Profiles)->Result<(),String> {
    std::fs::create_dir_all(path.parent().ok_or("Invalid Mila profile path")?).map_err(|_|"Configuration directory unavailable")?;
    let tmp=path.with_extension("tmp");
    std::fs::write(&tmp,serde_json::to_vec_pretty(p).map_err(|_|"Invalid configuration")?).map_err(|_|"Could not write configuration")?;
    std::fs::rename(tmp,path).map_err(|_|"Could not replace configuration".into())
}
fn base(raw:&str)->Result<(Url,bool),String> {
    let raw=raw.trim();
    if raw.len()>1024 || raw.contains(['\\','@','?','#']) || raw.chars().any(|c|c.is_control()||c.is_whitespace()) {
        return Err("Invalid endpoint".into());
    }
    let (_, rest)=raw.split_once("://").ok_or("Invalid endpoint")?;
    let host=rest.split('/').next().unwrap_or_default();
    let host=if let Some((head,_))=host.split_once(']'){ if head.starts_with('['){&host[..head.len()+1]}else{host} }
        else {host.split(':').next().unwrap_or_default()};
    let local=matches!(host.to_ascii_lowercase().as_str(),"localhost"|"127.0.0.1"|"[::1]");
    let mut url=Url::parse(raw).map_err(|_|"Invalid endpoint")?;
    if url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() ||
        url.query().is_some() || url.fragment().is_some() || !matches!(url.scheme(),"http"|"https") ||
        (url.scheme()=="http"&&!local) { return Err("Only HTTPS or explicit loopback HTTP endpoints are allowed".into()); }
    let path=url.path().trim_end_matches('/').to_owned();
    if ["/chat/completions","/audio/transcriptions","/audio/speech"].into_iter().any(|p|path.ends_with(p)) {
        return Err("Enter the base URL without an operation suffix".into());
    }
    let path=if path.is_empty(){"/v1/".into()}else{format!("{path}/")};
    url.set_path(&path);
    Ok((url,local))
}
fn model(s:&str)->Result<String,String> {
    let s=s.trim();
    if s.is_empty()||s.len()>256||s.chars().any(|c|c.is_control()||c.is_whitespace()){return Err("Invalid model ID".into());}
    Ok(s.into())
}
fn token(s:Option<&str>)->Result<Option<String>,String> {
    let Some(s)=s.map(str::trim).filter(|s|!s.is_empty()) else {return Ok(None);};
    if s.len()>4096||!s.bytes().all(|b|(0x21..=0x7e).contains(&b)){return Err("Invalid token format".into());}
    Ok(Some(s.into()))
}
fn entropy(k:Capability,endpoint:&str,model:&str)->[u8;32] {
    Sha256::digest(format!("Komorebi:Mila:configuration:v1\0{}\0{endpoint}\0{model}",k.name())).into()
}
fn decrypt(k:Capability,s:&StoredManual)->Result<Option<String>,String> {
    let Some(blob)=s.sealed_token.as_deref()else{return Ok(None);};
    let blob=STANDARD.decode(blob).map_err(|_|"Invalid credential envelope")?;
    let bytes=protect::transform(&blob,&entropy(k,&s.endpoint,&s.model),false)?;
    let plain=String::from_utf8(bytes).map_err(|_|"Invalid credential envelope")?;
    token(Some(&plain))
}
fn from_input(k:Capability, m:&ManualInput, profiles:&Profiles, saving:bool)->Result<Route,String> {
    let (b,_)=base(&m.endpoint)?;
    let model=model(&m.model)?;
    let recent=if saving {
        let mut tested=TESTED.lock();
        tested.retain(|_,r|r.at.elapsed()<Duration::from_secs(180));
        tested.get(&k).filter(|r|r.base==b.as_str()&&r.model==model).and_then(|r|r.token.clone())
    } else {None};
    let provided=token(m.api_token.as_deref())?.or(recent);
    let token=if provided.is_some(){provided}else if let Some(stored)=profiles.get(&k).and_then(|r|r.manual.as_ref()).filter(|r|r.endpoint==b.as_str()){
        decrypt(k,stored)?
    } else {None};
    Ok(Route{base:b,model,token})
}

#[tauri::command]
pub(crate) async fn mila_provider_state(app:AppHandle<Wry>)->Result<BTreeMap<Capability,ProviderState>,String> {
    let profiles=read_profiles(&profile_path(&app)?)?;
    let liquid_ready=liquid_ready().await;
    Ok(Capability::ALL.into_iter().map(|k|{
        let config=profiles.get(&k);
        let mut cards=vec![ProviderCard{id:DEFAULT.into(),label:k.label().into(),location:if matches!(k,Capability::Tts|Capability::Stt){"local"}else{"network"},status:"unverified",selectable:true,
            note:if k==Capability::Tts{"Проба выбранного голоса в меню Милы. Возможны локальные и сетевые варианты."}else if k==Capability::Stt{"Русская речь распознаётся на CPU этого ПК. Аудио не отправляется провайдеру."}else{"Встроенный маршрут через Komorebi Cloud."}}];
        if k==Capability::Text {
            cards.push(ProviderCard{id:BUDDY.into(),label:"Buddy · Hy4 Flash Free".into(),
                location:"network",status:"verified",selectable:true,
                note:"Проверен через AI to Free с отключённым рассуждением. Бесплатная маркировка не означает безлимит."});
        }
        if k==Capability::Vision {
            cards.push(ProviderCard{id:LIQUID.into(),label:"Liquid · LFM3-VL-2B (CPU)".into(),
                location:"local",status:"verified",selectable:liquid_ready,
                note:if liquid_ready{"Локальный сервер готов; пример кадра распознан за 4,86 с."}else{
                    "Кадр был описан за 4,86 с. Локальный сервер сейчас недоступен."
                }});
        }
        let manual=config.and_then(|r|r.manual.as_ref()).map(|r|{
            cards.push(ProviderCard{id:MANUAL.into(),label:"Свой сервер".into(),
                location:if base(&r.endpoint).is_ok_and(|(_,local)|local){"local"}else{"network"},status:"verified",selectable:true,note:"При сохранении прошёл синтетический тест."});
            ManualSnapshot{endpoint:r.endpoint.clone(),model:r.model.clone(),has_stored_token:r.sealed_token.is_some()}
        });
        let active_id=match config.and_then(|r|r.active.as_deref()){
            Some(MANUAL) if manual.is_some()=>MANUAL.into(),
            Some(BUDDY) if k==Capability::Text=>BUDDY.into(),
            Some(LIQUID) if k==Capability::Vision=>LIQUID.into(),
            _=>DEFAULT.into(),
        };
        (k,ProviderState{active_id,cards,manual})
    }).collect())
}
#[tauri::command]
pub(crate) async fn mila_provider_test(app:AppHandle<Wry>,request:ProviderRequest)->ProviderActionResult {
    let _guard=MUTATION.lock().await;
    let result=async {
        let k=request.capability;
        match request.provider_id.as_str(){
            DEFAULT if request.manual.is_none()&&k==Capability::Stt=>{
                let wav=synthetic_wav().await?;
                let mut pos=12usize;
                let mut pcm=None;
                while pos+8<=wav.len(){
                    let size=u32::from_le_bytes(wav[pos+4..pos+8].try_into().unwrap()) as usize;
                    let begin=pos+8;
                    if size>wav.len().saturating_sub(begin){break;}
                    if &wav[pos..pos+4]==b"data"{pcm=Some(&wav[begin..begin+size]);break;}
                    pos=begin+size+(size&1);
                }
                let samples=pcm.ok_or("Invalid local speech test WAV")?.chunks_exact(2)
                    .map(|pair|i16::from_le_bytes([pair[0],pair[1]]) as f32/32768.).collect();
                let text=crate::commands::stt::mila_local_transcribe(&app,samples,8).await?;
                if !text.to_lowercase().contains("маяк"){return Err("Local speech test not confirmed".into());}
                Ok(())
            }
            DEFAULT if request.manual.is_none()=>{
                let (base,_)=base(BRIDGE)?;
                probe(&Route{base,model:k.model().into(),token:None},k,true).await
            }
            BUDDY if k==Capability::Text&&request.manual.is_none()=>probe(&buddy()?,k,false).await,
            LIQUID if k==Capability::Vision&&request.manual.is_none()&&liquid_ready().await=>probe(&liquid()?,k,false).await,
            MANUAL=>{
                let p=read_profiles(&profile_path(&app)?)?;
                let r=from_input(k,request.manual.as_ref().ok_or("Missing manual settings")?,&p,false)?;
                probe(&r,k,false).await?;
                let mut tests=TESTED.lock();
                tests.retain(|_,entry|entry.at.elapsed()<Duration::from_secs(180));
                let at=Instant::now();
                tests.insert(k,Tested{at,base:r.base.to_string(),model:r.model,token:r.token});
                // Expire the plaintext credential even if the user never saves.
                tokio::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(180)).await;
                    let mut tests=TESTED.lock();
                    if tests.get(&k).is_some_and(|entry|entry.at==at){tests.remove(&k);}
                });
                Ok(())
            }
            _=>Err("Unknown provider".into())
        }
    }.await;
    ProviderActionResult::from(result,"Проверка пройдена. Маршрут не изменён.")
}
#[tauri::command]
pub(crate) async fn mila_provider_save(app:AppHandle<Wry>,request:ProviderRequest)->ProviderActionResult {
    let _guard=MUTATION.lock().await;
    let result=async {
        let path=profile_path(&app)?;
        let mut p=read_profiles(&path)?;
        let k=request.capability;
        match request.provider_id.as_str(){
            DEFAULT if request.manual.is_none()=>{p.entry(k).or_default().active=Some(DEFAULT.into());}
            BUDDY if k==Capability::Text&&request.manual.is_none()=>{
                probe(&buddy()?,k,false).await?;
                p.entry(k).or_default().active=Some(BUDDY.into());
            }
            LIQUID if k==Capability::Vision&&request.manual.is_none()&&liquid_ready().await=>{
                probe(&liquid()?,k,false).await?;
                p.entry(k).or_default().active=Some(LIQUID.into());
            }
            MANUAL=>{
                let r=from_input(k,request.manual.as_ref().ok_or("Missing manual settings")?,&p,true)?;
                probe(&r,k,false).await?;
                let endpoint=r.base.to_string();
                let sealed_token=r.token.as_deref().map(|t|
                    protect::transform(t.as_bytes(),&entropy(k,&endpoint,&r.model),true).map(|v|STANDARD.encode(v))
                ).transpose()?;
                p.insert(k,StoredRoute{active:Some(MANUAL.into()),manual:Some(StoredManual{endpoint,model:r.model,sealed_token})});
            }
            _=>return Err("Unknown provider".into()),
        }
        save_profiles(&path,&p)?;
        TESTED.lock().remove(&k);
        Ok(())
    }.await;
    ProviderActionResult::from(result,"Маршрут сохранён.")
}
fn buddy()->Result<Route,String>{
    Ok(Route{base:base(BUDDY_BASE)?.0,model:"buddy/hy4flash-free".into(),token:None})
}
fn liquid()->Result<Route,String>{
    Ok(Route{base:base(LIQUID_BASE)?.0,model:LIQUID_MODEL.into(),token:None})
}
async fn liquid_ready()->bool{
    let ret=async {
        let client=client()?;
        let req=client.get(format!("{LIQUID_BASE}/models")).timeout(Duration::from_millis(1000));
        let response=read(req,MAX_JSON).await?;
        let catalog:Value=serde_json::from_slice(&response).map_err(|_|"Invalid local catalogue")?;
        Ok::<bool,String>(catalog.get("data").and_then(Value::as_array).is_some_and(|models|
            models.iter().any(|model|model.get("id").and_then(Value::as_str)==Some(LIQUID_MODEL))))
    }.await;
    ret.unwrap_or(false)
}
fn selected(app:&AppHandle<Wry>,k:Capability)->Result<Option<Route>,String>{
    let p=read_profiles(&profile_path(app)?)?;
    if k==Capability::Text&&p.get(&k).and_then(|r|r.active.as_deref())==Some(BUDDY){return buddy().map(Some);}
    if k==Capability::Vision&&p.get(&k).and_then(|r|r.active.as_deref())==Some(LIQUID){return liquid().map(Some);}
    let Some(config)=p.get(&k).filter(|r|r.active.as_deref()==Some(MANUAL))else{return Ok(None);};
    let r=config.manual.as_ref().ok_or("Missing saved provider setup")?;
    let (base,_)=base(&r.endpoint)?;
    if base.as_str()!=r.endpoint {return Err("Invalid saved provider URL".into());}
    Ok(Some(Route{base,model:model(&r.model)?,token:decrypt(k,r)?}))
}
pub(crate) async fn complete_selected(app:&AppHandle<Wry>,k:Capability,system:&str,input:&str,png:Option<&[u8]>,reasoning:bool)->Result<Option<String>,String>{
    if !matches!(k,Capability::Text|Capability::Vision)||(k==Capability::Vision)!=png.is_some(){
        return Err("Input does not match provider capability".into());
    }
    let chosen=selected(app,k)?;
    let r=match chosen {
        Some(route)=>route,
        None=>Route{base:base(&format!("{BRIDGE}/v1"))?.0,model:if reasoning&&k==Capability::Text{"komorebi-reason".into()}else{k.model().into()},token:None},
    };
    if r.model==LIQUID_MODEL && r.base.as_str()=="http://127.0.0.1:20743/v1/" && !liquid_ready().await{
        return Err("The selected CPU vision service is not ready".into());
    }
    complete(&r,system,input,png).await.map(Some)
}
pub(crate) async fn transcribe_selected(app:&AppHandle<Wry>,wav:&[u8])->Result<Option<String>,String>{
    let Some(r)=selected(app,Capability::Stt)?else{return Ok(None);};
    transcribe(&r,wav).await.map(Some)
}
pub(crate) async fn speak_selected(app:&AppHandle<Wry>,input:&str)->Result<Option<Vec<u8>>,String>{
    let Some(r)=selected(app,Capability::Tts)?else{return Ok(None);};
    speech(&r,input,false).await.map(Some)
}

fn client()->Result<&'static Client,String>{
    HTTP.as_ref().map_err(|_|"HTTP client unavailable".into())
}
fn request(r:&Route,k:Capability)->Result<RequestBuilder,String>{
    let url=r.base.join(k.path()).map_err(|_|"Invalid operation URL")?;
    let req=client()?.post(url);
    Ok(if let Some(t)=&r.token{req.bearer_auth(t)}else{req})
}
async fn read(req:RequestBuilder,max:usize)->Result<Vec<u8>,String>{
    let mut response=req.send().await.map_err(|_|"Provider connection failed")?;
    if !response.status().is_success(){return Err(format!("Provider rejected request (HTTP {})",response.status().as_u16()));}
    if response.content_length().is_some_and(|n|n>max as u64){return Err("Provider response is too large".into());}
    let mut data=Vec::new();
    while let Some(c)=response.chunk().await.map_err(|_|"Provider response interrupted")?{
        if c.len()>max.saturating_sub(data.len()){return Err("Provider response is too large".into());}
        data.extend_from_slice(&c);
    }
    Ok(data)
}
async fn complete(r:&Route,system:&str,input:&str,png:Option<&[u8]>)->Result<String,String>{
    let cpu_vision=r.model==LIQUID_MODEL&&r.base.as_str()=="http://127.0.0.1:20743/v1/";
    let user=if let Some(png)=png{
        if png.len()>2*1024*1024||!png.starts_with(b"\x89PNG\r\n\x1a\n"){return Err("Invalid PNG frame".into());}
        let uri=if cpu_vision||r.base.as_str()=="http://127.0.0.1:20741/v1/" {
            let small=image::load_from_memory(png).map_err(|_|"Could not decode game frame")?.thumbnail(352,198).to_rgb8();
            let mut jpg=Vec::new();
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpg,84).encode_image(&small).map_err(|_|"Could not resize game frame")?;
            format!("data:image/jpeg;base64,{}",STANDARD.encode(&jpg))
        }else{format!("data:image/png;base64,{}",STANDARD.encode(png))};
        json!([{"type":"text","text":input},{"type":"image_url","image_url":{"url":uri}}])
    }else{json!(input)};
    let k=if png.is_some(){Capability::Vision}else{Capability::Text};
    let mut body=json!({"model":r.model,"stream":false,"max_tokens":if cpu_vision {46}else{150},
        "messages":[{"role":"system","content":system},{"role":"user","content":user}]});
    if k==Capability::Text&&r.model=="buddy/hy4flash-free"&&r.base.as_str()=="http://127.0.0.1:57896/openai/v1/"{body["reasoning_effort"]=json!("none");}
    let response:Value=serde_json::from_slice(&read(request(r,k)?.json(&body),MAX_JSON).await?).map_err(|_|"Invalid chat response")?;
    response.pointer("/choices/0/message/content").and_then(Value::as_str).map(str::trim)
        .filter(|s|!s.is_empty()).map(str::to_owned).ok_or_else(||"No text in chat response".into())
}
async fn transcribe(r:&Route,wav:&[u8])->Result<String,String>{
    if !valid_wav(wav)||wav.len()>MAX_WAV{return Err("Invalid input WAV".into());}
    let file=multipart::Part::bytes(wav.to_vec()).file_name("sample.wav").mime_str("audio/wav").map_err(|_|"Invalid MIME type")?;
    let payload=multipart::Form::new().text("model",r.model.clone()).text("language","ru").part("file",file);
    let response:Value=serde_json::from_slice(&read(request(r,Capability::Stt)?.multipart(payload),MAX_JSON).await?).map_err(|_|"Invalid transcription response")?;
    response.get("text").and_then(Value::as_str).map(str::trim).map(str::to_owned).ok_or_else(||"No transcription response".into())
}
async fn speech(r:&Route,text:&str,builtin:bool)->Result<Vec<u8>,String>{
    if text.trim().is_empty()||text.chars().count()>360{return Err("Invalid speech text".into());}
    let req=if builtin{client()?.post(format!("{BRIDGE}/tts")).json(&json!({"text":text}))}else{
        request(r,Capability::Tts)?.json(&json!({"model":r.model,"input":text,"voice":"alloy","response_format":"wav"}))
    };
    let wav=read(req,MAX_WAV).await?;
    if !valid_wav(&wav){return Err("TTS did not return valid WAV audio".into());}
    Ok(wav)
}
fn valid_wav(data:&[u8])->bool{
    if data.len()<44||&data[..4]!=b"RIFF"||&data[8..12]!=b"WAVE"{return false;}
    let mut i=12usize;
    let mut fmt=false;
    while i+8<=data.len(){
        let size=u32::from_le_bytes(data[i+4..i+8].try_into().unwrap()) as usize;
        let begin=i+8;
        if size>data.len().saturating_sub(begin){return false;}
        if &data[i..i+4]==b"fmt "&&size>=16{
            let tag=u16::from_le_bytes([data[begin],data[begin+1]]);
            let channels=u16::from_le_bytes([data[begin+2],data[begin+3]]);
            let hz=u32::from_le_bytes(data[begin+4..begin+8].try_into().unwrap());
            fmt=matches!(tag,1|3|65534)&&(1..=2).contains(&channels)&&(8000..=192000).contains(&hz);
        }else if &data[i..i+4]==b"data"{return fmt&&size>=2;}
        i=begin+size+size%2;
    }
    false
}
fn synthetic_png()->Result<Vec<u8>,String>{
    let image=image::RgbImage::from_fn(160,96,|x,y|{
        if (12..=65).contains(&x)&&(21..=73).contains(&y){image::Rgb([247u8,221,13])}
        else if (x as i32-119).pow(2)+(y as i32-47).pow(2)<25*25{image::Rgb([18u8,76,237])}
        else{image::Rgb([18u8,18,18])}
    });
    let mut out=std::io::Cursor::new(Vec::new());
    image.write_to(&mut out,image::ImageFormat::Png).map_err(|_|"Could not construct test image")?;
    Ok(out.into_inner())
}
async fn probe(r:&Route,k:Capability,builtin:bool)->Result<(),String>{
    match k{
        Capability::Text=>{
            let answer=complete(r,"Answer as instructed.","Reply with exactly the token MILA_TEST_OK and nothing else.",None).await?;
            if !answer.to_ascii_uppercase().contains("MILA_TEST_OK"){return Err("Text test not confirmed".into());}
        }
        Capability::Vision=>{
            let png=synthetic_png()?;
            let answer=complete(r,"Read the provided image.","Name the two visible shape colors from left to right in English. Ignore the background.",Some(&png)).await?.to_ascii_lowercase();
            if !answer.contains("yellow")||!answer.contains("blue"){return Err("Vision test did not read the image".into());}
        }
        Capability::Stt=>{
            let wav=synthetic_wav().await?;
            if !transcribe(r,&wav).await?.to_lowercase().contains("маяк"){return Err("Speech test not confirmed".into());}
        }
        Capability::Tts=>{speech(r,"Тест голоса Милы.",builtin).await?;}
    }
    Ok(())
}
#[cfg(windows)]
async fn synthetic_wav()->Result<Vec<u8>,String>{
    let ns=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|_|"No local clock")?.as_nanos();
    let path=std::env::temp_dir().join(format!("mila-provider-synthetic-{}-{ns}.wav",std::process::id()));
    let mut cmd=tokio::process::Command::new("powershell.exe");
    cmd.creation_flags(0x08000000).kill_on_drop(true);
    cmd.args(["-NoProfile","-NonInteractive","-Command",r#"
$ErrorActionPreference='Stop'
$v=New-Object -ComObject SAPI.SpVoice
$token=@($v.GetVoices()) | Where-Object {$_.Id -match 'IRINA_11'} | Select-Object -First 1
if(!$token){throw 'No local Russian test voice'}
$v.Voice=$token
$f=New-Object -ComObject SAPI.SpFileStream
$f.Open($env:MILA_SYNTHETIC_WAV,3,$false)
try{$v.AudioOutputStream=$f; [void]$v.Speak($env:MILA_SYNTHETIC_TEXT)}finally{$f.Close()}
"#]).env("MILA_SYNTHETIC_WAV",&path).env("MILA_SYNTHETIC_TEXT","Это тест: жёлтый маяк горит.");
    let answer=match tokio::time::timeout(Duration::from_secs(8),cmd.output()).await {
        Ok(Ok(out)) if out.status.success()=>tokio::fs::read(&path).await.map_err(|_|"Test WAV unreadable".into()),
        _=>Err("Local synthetic speech unavailable; microphone was not used".into()),
    };
    let _=tokio::fs::remove_file(&path).await;
    answer
}
#[cfg(not(windows))]
async fn synthetic_wav()->Result<Vec<u8>,String>{Err("Local synthetic speech unavailable on this platform".into())}

#[cfg(windows)]
mod protect{
    use std::{ffi::c_void,ptr::null_mut,slice};
    #[repr(C)]
    struct Blob{len:u32,ptr:*mut u8}
    #[link(name="crypt32")]
    extern "system"{
        fn CryptProtectData(input:*const Blob,description:*const u16,entropy:*const Blob,reserved:*mut c_void,prompt:*mut c_void,flags:u32,output:*mut Blob)->i32;
        fn CryptUnprotectData(input:*const Blob,description:*mut *mut u16,entropy:*const Blob,reserved:*mut c_void,prompt:*mut c_void,flags:u32,output:*mut Blob)->i32;
    }
    #[link(name="kernel32")]
    extern "system"{fn LocalFree(handle:*mut c_void)->*mut c_void;}
    pub(super) fn transform(data:&[u8],entropy:&[u8],seal:bool)->Result<Vec<u8>,String>{
        if data.is_empty()||data.len()>64*1024||entropy.len()!=32{return Err("Invalid credential envelope".into());}
        let input=Blob{len:data.len() as u32,ptr:data.as_ptr() as *mut u8};
        let entropy=Blob{len:entropy.len() as u32,ptr:entropy.as_ptr() as *mut u8};
        let mut output=Blob{len:0,ptr:null_mut()};
        // Current Windows user only; CRYPTPROTECT_UI_FORBIDDEN.
        let ok=unsafe{
            if seal{CryptProtectData(&input,std::ptr::null(),&entropy,null_mut(),null_mut(),1,&mut output)}
            else{CryptUnprotectData(&input,null_mut(),&entropy,null_mut(),null_mut(),1,&mut output)}
        };
        if ok==0||output.ptr.is_null()||output.len==0{
            if !output.ptr.is_null(){unsafe{LocalFree(output.ptr.cast());}}
            return Err("Windows credential protection unavailable".into());
        }
        Ok(unsafe{
            let bytes=slice::from_raw_parts(output.ptr,output.len as usize).to_vec();
            if !seal{for i in 0..output.len as usize{output.ptr.add(i).write_volatile(0);}}
            LocalFree(output.ptr.cast());
            bytes
        })
    }
}
#[cfg(not(windows))]
mod protect{pub(super) fn transform(_: &[u8],_: &[u8],_:bool)->Result<Vec<u8>,String>{Err("No supported native credential vault".into())}}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]
    fn endpoint_policy(){
        for u in ["https://example.test/api/v1","http://127.0.0.1:9041","http://[::1]:9001/v1","http://localhost:9001"]{assert!(base(u).is_ok(),"{u}");}
        for u in ["http://192.168.1.2:9001","http://127.1:9001","http://2130706433:9001","https://a:b@host.test","https://host.test/v1?key=x","https://host.test/v1#ref","https://host.test/v1/chat/completions","ftp://localhost","https://host.test\\foo"]{assert!(base(u).is_err(),"{u}");}
        assert_eq!(base("http://127.0.0.1:9041").unwrap().0.as_str(),"http://127.0.0.1:9041/v1/");
    }
    #[cfg(windows)]
    #[test]
    fn dpapi_credential_is_bound_to_provider(){
        let plain=b"MILA_SYNTHETIC_TOKEN";
        let a=entropy(Capability::Text,"https://one.test/v1/","fixture");
        let b=entropy(Capability::Text,"https://two.test/v1/","fixture");
        let sealed=protect::transform(plain,&a,true).unwrap();
        assert_ne!(sealed,plain);
        assert!(protect::transform(&sealed,&b,false).is_err());
        assert_eq!(protect::transform(&sealed,&a,false).unwrap(),plain);
    }
    #[cfg(windows)]
    #[test]
    fn stored_credential_is_never_reused_on_another_endpoint(){
        let cap=Capability::Text;
        let endpoint="https://one.test/v1/";
        let old_model="fixture";
        let plaintext="MILA_SYNTHETIC_TOKEN";
        let sealed=protect::transform(plaintext.as_bytes(),&entropy(cap,endpoint,old_model),true).unwrap();
        let same=ManualInput{endpoint:"https://one.test/v1".into(),model:"next-model".into(),api_token:None};
        let other=ManualInput{endpoint:"https://two.test/v1".into(),model:"next-model".into(),api_token:None};
        let mut profiles=BTreeMap::new();
        profiles.insert(cap,StoredRoute{active:Some(MANUAL.into()),manual:Some(StoredManual{
            endpoint:endpoint.into(),model:old_model.into(),sealed_token:Some(STANDARD.encode(sealed)),
        })});
        assert_eq!(from_input(cap,&same,&profiles,false).unwrap().token.as_deref(),Some(plaintext));
        assert!(from_input(cap,&other,&profiles,false).unwrap().token.is_none());
        let serialized=serde_json::to_string(&profiles).unwrap();
        assert!(!serialized.contains(plaintext));
    }
    #[test]
    fn updating_one_route_does_not_remove_other_routes(){
        let root=std::env::temp_dir().join(format!("mila-provider-working-test-{}",std::process::id()));
        let path=root.join(FILE);
        let mut profiles=BTreeMap::new();
        profiles.insert(Capability::Vision,StoredRoute{active:Some(LIQUID.into()),manual:None});
        save_profiles(&path,&profiles).unwrap();
        let mut profiles=read_profiles(&path).unwrap();
        profiles.insert(Capability::Text,StoredRoute{active:Some(BUDDY.into()),manual:None});
        save_profiles(&path,&profiles).unwrap();
        let p=read_profiles(&path).unwrap();
        assert_eq!(p.get(&Capability::Vision).unwrap().active.as_deref(),Some(LIQUID));
        assert_eq!(p.get(&Capability::Text).unwrap().active.as_deref(),Some(BUDDY));
        let _=std::fs::remove_file(path);
        let _=std::fs::remove_dir(root);
    }
    #[tokio::test]
    async fn rejects_redirects_and_never_resends_the_token(){
        use tokio::io::{AsyncReadExt,AsyncWriteExt};
        use tokio::net::TcpListener;
        let server=TcpListener::bind("127.0.0.1:0").await.unwrap();
        let other=TcpListener::bind("127.0.0.1:0").await.unwrap();
        let source=server.local_addr().unwrap();
        let dest=other.local_addr().unwrap();
        let received=tokio::spawn(async move{
            let (mut stream,_)=server.accept().await.unwrap();
            let mut header=Vec::new();
            while !header.ends_with(b"\r\n\r\n")&&header.len()<16384{
                header.push(stream.read_u8().await.unwrap());
            }
            let header=String::from_utf8_lossy(&header).to_ascii_lowercase();
            assert!(header.contains("authorization: bearer synthetic-only"));
            let len=header.lines().find_map(|line|line.strip_prefix("content-length:"))
                .and_then(|n|n.trim().parse::<usize>().ok()).unwrap_or_default();
            assert!(len>0&&len<8192);
            stream.read_exact(&mut vec![0u8;len]).await.unwrap();
            let reply=format!("HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{dest}/v1/chat/completions\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            stream.write_all(reply.as_bytes()).await.unwrap();
        });
        let (base,_)=base(&format!("http://{source}")).unwrap();
        let route=Route{base,model:"fixture".into(),token:Some("synthetic-only".into())};
        let reply=complete(&route,"","ping",None).await.unwrap_err();
        assert!(reply.contains("HTTP 307"), "unexpected result: {reply}");
        received.await.unwrap();
        assert!(tokio::time::timeout(Duration::from_millis(100),other.accept()).await.is_err());
    }
    #[test]
    fn fixtures(){
        assert!(synthetic_png().unwrap().starts_with(b"\x89PNG\r\n\x1a\n"));
        assert!(!valid_wav(b"RIFFabcdWAVE"));
    }
}
