// WHY unconditional: the debug build used to inherit the default *console*
// subsystem, so every launch of `target\debug\komorebi.exe` created a visible
// console window (title = the exe path, hosted by Windows Terminal). The
// launcher starts the debug binary, so the window popped up on every start and
// flashed again whenever Windows re-showed it. `windows_subsystem = "windows"`
// removes the console entirely — logs now go to
// `%LOCALAPPDATA%\Komorebi\logs\komorebi.log` (see `komorebi_lib::init_tracing`).
#![windows_subsystem = "windows"]

fn main() {
    komorebi_lib::run();
}
