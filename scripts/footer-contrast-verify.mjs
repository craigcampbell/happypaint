// Footer-only contrast check on the routes 2e30136 fixed: node scripts/footer-contrast-verify.mjs http://127.0.0.1:<port>
// Now a wrapper around scripts/contrast-verify.mjs (see that file) at the widths it always used (390 and 1280); it still
// ends with "FAILING: none" (or the failing width + route list). Point it at a scratch server, never the live site.
import { spawnSync } from 'node:child_process';
const ROUTES = ['/', '/about', '/contact', '/events', '/family', '/faq', '/gallery', '/inktober', '/jam-pass', '/me', '/parents', '/planet', '/play/messy-bots', '/privacy', '/rooms', '/safety', '/studios', '/wall', '/coloring-book', '/sketchbook', '/friends', '/paintjar', '/live'];
const script = new URL('./contrast-verify.mjs', import.meta.url).pathname;
process.exit(spawnSync(process.execPath, [script, process.argv[2] || '', '--scope', 'footer', '--widths', '390,1280', ...process.argv.slice(3), ...ROUTES], { stdio: 'inherit' }).status ?? 1);
