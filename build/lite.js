// The Lite installer: `npm run dist:lite`. The same app and settings as the full one
// ("build" in package.json), without the packages behind the built-in brain, the natural
// voice and speech recognition. "lite": true in its package.json tells the app to hide
// what needs them (src/main/edition.ts). It installs beside the full app under its own
// name, and shares its data folder.
const full = require('../package.json').build;
const { packages } = require('../package-lock.json');

/** "node_modules/a/node_modules/@b/c" is the package "@b/c". */
const nameOf = (where) => where.slice(where.lastIndexOf('node_modules/') + 'node_modules/'.length);
const installed = Object.entries(packages).filter(([where, p]) => where && !p.dev);
// The lock file marks the packages that only optional ones (or build tools) need.
const needed = new Set(installed.filter(([, p]) => !p.optional && !p.devOptional).map(([where]) => nameOf(where)));
const leftOut = [...new Set(installed.map(([where]) => nameOf(where)))].filter((name) => !needed.has(name)).sort();

module.exports = {
  ...full,
  // The same as APP_ID in src/main/edition.ts.
  appId: 'local.desktop-buddy.lite',
  productName: 'Desktop Buddy Lite',
  extraMetadata: { name: 'desktop-buddy-lite', productName: 'Desktop Buddy Lite', lite: true },
  directories: { ...full.directories, output: 'release/lite' },
  files: [
    ...full.files,
    ...leftOut.map((name) => `!**/node_modules/${name}/**`),
    '!**/node_modules/{openai,@anthropic-ai/sdk}/src/**',
  ],
  asarUnpack: [],
  nsis: { ...full.nsis, shortcutName: 'Desktop Buddy Lite' },
};
