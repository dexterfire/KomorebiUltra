//! Remember the native overlay's physical placement across restarts.
use serde::{Deserialize,Serialize};
use std::{path::PathBuf,sync::{Arc,Mutex},time::{Duration,Instant}};
use tauri::{Manager,PhysicalPosition,PhysicalSize,State,WebviewWindow,WindowEvent};

#[derive(Clone,Copy,Serialize,Deserialize)]
struct Point { x:i32,y:i32 }
#[derive(Clone,Copy,Serialize,Deserialize)]
struct Placement { enabled:bool, position:Option<Point> }
impl Default for Placement { fn default()->Self {Self{enabled:true,position:None}} }

struct Memory { path:PathBuf,value:Placement,due:Option<Instant> }
pub(crate) struct PlacementState(Arc<Mutex<Memory>>);

fn on_monitor(p:Point,size:PhysicalSize<u32>,position:PhysicalPosition<i32>,screen:PhysicalSize<u32>)->bool {
    let (x,y,w,h)=(p.x as i64,p.y as i64,size.width as i64,size.height as i64);
    let (sx,sy,sw,sh)=(position.x as i64,position.y as i64,screen.width as i64,screen.height as i64);
    (x+w).min(sx+sw)-x.max(sx)>=48 && (y+h).min(sy+sh)-y.max(sy)>=48
}
fn visible(win:&WebviewWindow,p:Point)->bool {
    let Ok(size)=win.outer_size() else{return false};
    win.available_monitors().is_ok_and(|monitors|monitors.iter().any(|m|on_monitor(p,size,*m.position(),*m.size())))
}
fn flush(m:&mut Memory)->Result<(),String>{
    let bytes=serde_json::to_vec(&m.value).map_err(|e|e.to_string())?;
    if let Some(parent)=m.path.parent(){std::fs::create_dir_all(parent).map_err(|e|e.to_string())?;}
    let tmp=m.path.with_extension("tmp");
    std::fs::write(&tmp,bytes).map_err(|e|e.to_string())?;
    std::fs::rename(tmp,&m.path).map_err(|e|e.to_string())?;
    m.due=None;
    Ok(())
}
pub(crate) fn install(app:&tauri::App)->Result<(),String>{
    let win=app.get_webview_window("main").ok_or("Overlay window is missing")?;
    let path=app.path().app_data_dir().map_err(|e|e.to_string())?.join("window-placement.json");
    let value=std::fs::read(&path).ok().and_then(|b|serde_json::from_slice::<Placement>(&b).ok()).unwrap_or_default();
    if let Some(p)=value.position.filter(|p|value.enabled&&visible(&win,*p)){
        win.set_position(PhysicalPosition::new(p.x,p.y)).map_err(|e|e.to_string())?;
    }
    let mem=Arc::new(Mutex::new(Memory{path,value,due:None}));
    app.manage(PlacementState(mem.clone()));
    let watcher=mem.clone();
    tauri::async_runtime::spawn(async move{
        loop{
            tokio::time::sleep(Duration::from_millis(330)).await;
            if let Ok(mut m)=watcher.lock(){
                if m.due.is_some_and(|t|Instant::now()>=t){
                    if let Err(e)=flush(&mut m){
                        m.due=None;tracing::warn!(error=%e,"Mila placement could not be saved");
                    }
                }
            }
        }
    });
    let event_win=win.clone();
    win.on_window_event(move |event|{
        let Ok(mut m)=mem.lock() else{return};
        if !m.value.enabled{return;}
        match event {
            WindowEvent::Moved(p)=>{
                if p.x <= -30000 || p.y <= -30000 ||
                   event_win.app_handle().try_state::<crate::commands::RegionPickerState>()
                   .is_some_and(|s|s.lock().is_ok_and(|g|g.is_some())){return;}
                let pos=Point{x:p.x,y:p.y};
                m.value.position=Some(pos);m.due=Some(Instant::now()+Duration::from_millis(250));
            }
            WindowEvent::CloseRequested{..} if m.due.is_some()=>{let _=flush(&mut m);}
            _=>{}
        }
    });
    Ok(())
}
#[tauri::command]
pub(crate) fn mila_placement_enabled(state:State<'_,PlacementState>)->Result<bool,String>{
    Ok(state.0.lock().map_err(|e|e.to_string())?.value.enabled)
}
#[tauri::command]
pub(crate) fn mila_placement_set(window:WebviewWindow,state:State<'_,PlacementState>,enabled:bool)->Result<bool,String>{
    if window.label()!="main"{return Err("Only the main overlay can remember placement".into());}
    let mut m=state.0.lock().map_err(|e|e.to_string())?;
    m.value.enabled=enabled;
    if enabled{
        if let Ok(p)=window.outer_position(){
            let p=Point{x:p.x,y:p.y};if visible(&window,p){m.value.position=Some(p);}
        }
    }
    flush(&mut m)?;
    Ok(enabled)
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test] fn keeps_a_partly_visible_window_on_left_monitor(){
        let size=PhysicalSize::new(480,760);
        let monitor=PhysicalPosition::new(-1920,0);
        let screen=PhysicalSize::new(1920,1080);
        assert!(on_monitor(Point{x:-2100,y:100},size,monitor,screen));
        assert!(!on_monitor(Point{x:-2600,y:100},size,monitor,screen));
    }
}
