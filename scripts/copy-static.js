// Copies the HTML and CSS next to the compiled renderer scripts.
const fs = require('node:fs');
const path = require('node:path');

const from = path.join(__dirname, '..', 'src', 'renderer');
const to = path.join(__dirname, '..', 'dist', 'renderer');

fs.mkdirSync(to, { recursive: true });
for (const file of fs.readdirSync(from)) {
  if (file.endsWith('.html') || file.endsWith('.css')) {
    fs.copyFileSync(path.join(from, file), path.join(to, file));
  }
}
