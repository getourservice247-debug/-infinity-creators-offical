const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(process.cwd(), 'INFINITY-CREATORS');
const htmlFiles = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(target);
    else if (entry.name.endsWith('.html')) htmlFiles.push(target);
  }
}

walk(root);

const missing = [];
for (const file of htmlFiles) {
  const html = fs.readFileSync(file, 'utf8');
  for (const match of html.matchAll(/(?:href|src)=["']([^"']+)["']/g)) {
    const value = match[1];
    if (/^(?:https?:|mailto:|tel:|#|\/)/.test(value) || value.includes('%')) continue;
    const localPath = value.split('#')[0].split('?')[0];
    if (!localPath) continue;
    const target = path.resolve(path.dirname(file), localPath);
    if (!fs.existsSync(target)) {
      missing.push({
        file: path.relative(root, file),
        value,
        target: path.relative(process.cwd(), target)
      });
    }
  }
}

console.log(`HTML files checked: ${htmlFiles.length}`);
console.log(`Missing local targets: ${missing.length}`);
if (missing.length) {
  console.log(JSON.stringify(missing, null, 2));
  process.exitCode = 1;
}
