// npm run sign:firefox → builds, then submits dist/firefox as a new version of the listed add-on on addons.mozilla.org
// (https://addons.mozilla.org/de/firefox/addon/isgy-intern-plus/). Firefox users get it from there automatically once
// Mozilla approved it; the signed .xpi lands in dist/signed/ when the approval comes within web-ext's wait.
// Version numbers are unique per add-on across both channels: 1.6.1 and 1.6.2 went out unlisted, so never reuse them.
// Reads WEB_EXT_API_KEY / WEB_EXT_API_SECRET from .env (Node >= 20.12) or from the environment.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

if (existsSync('.env')) process.loadEnvFile('.env');
if (!process.env.WEB_EXT_API_KEY || !process.env.WEB_EXT_API_SECRET) {
  console.error('WEB_EXT_API_KEY / WEB_EXT_API_SECRET fehlen. Siehe .env.example und README.');
  process.exit(1);
}
const run = (cmd, args) => { const r = spawnSync(cmd, args, { stdio: 'inherit', shell: true }); if (r.status) process.exit(r.status); };
run('node', ['build.mjs']);
run('npx', ['--yes', 'web-ext@10', 'sign', '--channel=listed', '--source-dir=dist/firefox', '--artifacts-dir=dist/signed']);
