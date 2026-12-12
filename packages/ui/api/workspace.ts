import { getTransport } from "~/tauri";

export const pickDirectory = () => getTransport().invoke<string | null>("pick_directory");
