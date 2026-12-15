const fs = require("node:fs");
const path = require("node:path");

const build = path.resolve(__dirname, "../build");
let html = fs.readFileSync(path.join(build, "index.html"), "utf8");

function replaceTag(name, pattern, replacement) {
  if (!pattern.test(html)) {
    throw new Error(`Missing ${name} in build/index.html`);
  }
  html = html.replace(pattern, replacement);
}

replaceTag("manifest", /<link\s+rel="manifest"[^>]*>/i,
  '<link rel="manifest" href="/money-manifest.json">');
replaceTag("apple-touch-icon", /<link\s+rel="apple-touch-icon"[^>]*>/i,
  '<link rel="apple-touch-icon" sizes="180x180" href="/money-touch-icon.png">');
replaceTag("apple-mobile-web-app-title", /<meta\s+name="apple-mobile-web-app-title"[^>]*>/i,
  '<meta name="apple-mobile-web-app-title" content="Витрати">');
replaceTag("title", /<title>[^<]*<\/title>/i, "<title>Витрати</title>");

fs.mkdirSync(path.join(build, "money"), { recursive: true });
fs.writeFileSync(path.join(build, "money/new.html"), html);
