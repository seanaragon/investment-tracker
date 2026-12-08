// Regenerates the app icons with headless Chrome: node scripts/make-icons.mjs
import { writeFileSync } from "node:fs"; import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path"; import { fileURLToPath, pathToFileURL } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const chrome = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const dom = execFileSync(chrome, ["--headless=new", "--disable-gpu", "--dump-dom", pathToFileURL(join(here, "icon-gen.html")).href], { encoding: "utf8", maxBuffer: 64 << 20 });
const data = JSON.parse(dom.match(/<pre id="out">([\s\S]*?)<\/pre>/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
for (const [n, u] of Object.entries(data)) writeFileSync(join(here, "..", n), Buffer.from(u.split(",")[1], "base64"));
console.log("icons:", Object.keys(data).join(", "));
