// Footer-only contrast check on the routes 2e30136 fixed: node scripts/footer-contrast-verify.mjs http://127.0.0.1:<port>
// Now a wrapper around scripts/contrast-verify.mjs (see that file); point it at a scratch server, never the live site.
import { spawnSync } from 'node:child_process';
const ROUTES = ['/', '/about', '/contact', '/events', '/family', '/faq', '/gallery', '/inktober', '/jam-pass', '/me', '/parents', '/planet', '/play/messy-bots', '/privacy', '/rooms', '/safety', '/studios', '/wall', '/coloring-book', '/sketchbook', '/friends', '/paintjar', '/live'];
const script = new URL('./contrast-verify.mjs', import.meta.url).pathname;
process.exit(spawnSync(process.execPath, [script, process.argv[2] || '', '--scope', 'footer', ...process.argv.slice(3), ...ROUTES], { stdio: 'inherit' }).status ?? 1);
