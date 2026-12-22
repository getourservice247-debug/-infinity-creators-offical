const fs = require('node:fs');
const path = require('node:path');

const candidates = [
  path.resolve(process.cwd(), 'main file.html'),
  path.resolve(process.cwd(), 'public', 'index.html'),
  path.resolve(process.cwd(), 'INFINITY-CREATORS', 'index.html')
];
const file = candidates.find(candidate => fs.existsSync(candidate));
if (!file) {
  console.error('No central frontend entry was found');
  process.exitCode = 1;
} else {
const html = fs.readFileSync(file, 'utf8');

const scripts = Array.from(
  html.matchAll(/<script(?:[^>]*)>([\s\S]*?)<\/script>/gi),
  match => match[1]
).filter(Boolean);

for (const script of scripts) {
  new Function(script);
}

const routes = Array.from(
  html.matchAll(/href="#\/([^"]+)"/g),
  match => match[1]
);
const missing = [...new Set(routes)].filter(route => {
  return !fs.existsSync(path.resolve(process.cwd(), route));
});

console.log(`Central controller routes: ${routes.length}`);
console.log(`Unique missing routes: ${missing.length}`);
if (missing.length) {
  console.log(JSON.stringify(missing, null, 2));
  process.exitCode = 1;
}
console.log(`Inline scripts syntax OK: ${scripts.length}`);

const manifestPath = path.resolve(process.cwd(), 'manifest.webmanifest');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const swPath = path.resolve(process.cwd(), 'sw.js');
new Function(fs.readFileSync(swPath, 'utf8'));
console.log(`PWA manifest start URL: ${manifest.start_url}`);
console.log('Service worker syntax OK');
}
