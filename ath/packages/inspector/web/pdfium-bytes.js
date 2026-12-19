import { gunzipSync } from "../vendor/fflate.module.js";
import { bytes } from "./shelf.js";

export const pdfiumBytes = () => gunzipSync(bytes("pdf")).buffer;
