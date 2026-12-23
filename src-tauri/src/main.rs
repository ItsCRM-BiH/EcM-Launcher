// Ascunde consola pe Windows in build-ul de release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    ecm_launcher_lib::run()
}
