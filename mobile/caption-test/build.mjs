// Bundles the page and copies the caption styles and fonts from resolve/.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";

const here = import.meta.dirname;
const resolveDir = path.join(here, "../../resolve");
const dist = path.join(here, "dist");
fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, "fonts"), { recursive: true });

const styleFiles = ["default.json", ...fs.readdirSync(path.join(resolveDir, "styles/presets")).sort().map((f) => `presets/${f}`)];
const styles = styleFiles.map((f) => JSON.parse(fs.readFileSync(path.join(resolveDir, "styles", f), "utf8")));
const words = fs.readFileSync(path.join(resolveDir, "censor_words.txt"), "utf8").split("\n").map((w) => w.trim().toLowerCase()).filter((w) => w && !w.startsWith("#"));
fs.writeFileSync(path.join(dist, "styles.json"), JSON.stringify({ styles, words }));
for (const f of fs.readdirSync(path.join(resolveDir, "fonts")).filter((f) => f.endsWith(".ttf"))) fs.copyFileSync(path.join(resolveDir, "fonts", f), path.join(dist, "fonts", f));
fs.cpSync(path.join(resolveDir, "fonts/licenses"), path.join(dist, "fonts/licenses"), { recursive: true });
for (const f of ["index.html", "_worker.js", "_headers"]) fs.copyFileSync(path.join(here, "src", f), path.join(dist, f));
await build({ entryPoints: [path.join(here, "src/app.js")], bundle: true, minify: true, format: "esm", target: "safari16.4", outfile: path.join(dist, "app.js") });
