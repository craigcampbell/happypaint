// SEO/share-layer verification: robots + sitemap + the route-aware <head>
// relinker (per-page titles, per-post wall OG cards, per-room invite cards,
// private-room opacity, HTML-escaping of kid-entered titles).
// Drives a LOCAL isolated server with a scratch DATA_DIR against the built dist/.
import { spawn } from "child_process";
import { mkdirSync, rmSync } from "fs";
import path from "path";
import { SimClient } from "../test/harness/client.mjs";

const ROOT = process.cwd();
const SCRATCH = path.join(process.env.TEMP || "/tmp", "seo-verify-data");
// SEO_VERIFY_PORT lets a parallel worktree pick its own port; the default stays 8927.
const PORT = Number(process.env.SEO_VERIFY_PORT) || 8927;
const BASE = `http://localhost:${PORT}`;
const BASE_WS = `ws://localhost:${PORT}`;

try { rmSync(SCRATCH, { recursive: true, force: true }); } catch { /* fresh */ }
mkdirSync(SCRATCH, { recursive: true });
const server = spawn(process.execPath, ["server.js"], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), DATA_DIR: SCRATCH, ADMIN_KEY: "seo-test-admin" },
  stdio: "pipe",
});
server.stderr.on("data", (d) => process.stderr.write("[srv] " + d));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ": " + detail : ""}`);
};

const PNG_1PX =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const html = async (p) => {
  const res = await fetch(BASE + p);
  return { status: res.status, type: res.headers.get("content-type") || "", body: await res.text() };
};
const unescapeHtml = (s) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const titleOf = (body) => unescapeHtml((/<title[^>]*>([\s\S]*?)<\/title>/.exec(body) || [])[1] || "");
const metaContent = (body, marker) => {
  const m = new RegExp(`<[a-z]+[^>]*content="([^"]*)"[^>]*data-seo="${marker}"[^>]*>`).exec(body);
  return m ? m[1] : "";
};

const run = async () => {
  for (let i = 0; i < 60; i += 1) {
    try { const r = await fetch(BASE + "/healthz"); if (r.ok) break; } catch { /* boot */ }
    await sleep(250);
  }

  // ---- robots + sitemap -----------------------------------------------------
  let r = await html("/robots.txt");
  check("robots.txt is real text, not the SPA shell", r.status === 200 && r.type.includes("text/plain") && !r.body.includes("<html"));
  check("robots.txt points at the sitemap + shields /join/", r.body.includes("Sitemap:") && r.body.includes("Disallow: /join/"));

  r = await html("/sitemap.xml");
  check("sitemap.xml serves XML with the static pages", r.status === 200 && r.type.includes("xml") && r.body.includes("<loc>https://drawesome.art/wall</loc>") && r.body.includes("<loc>https://drawesome.art/faq</loc>"));
  check("sitemap.xml has no /join/ links", !r.body.includes("/join/"));

  // ---- default + per-page heads --------------------------------------------
  r = await html("/");
  const defaultTitle = titleOf(r.body);
  check("home serves the default shell + JSON-LD", r.status === 200 && defaultTitle.includes("Drawesome") && r.body.includes("application/ld+json"));

  r = await html("/faq");
  check("/faq gets its own title", titleOf(r.body).includes("Safety & FAQ"), titleOf(r.body));
  check("/faq carries FAQPage JSON-LD", r.body.includes('"FAQPage"'));
  check("/faq canonical points at /faq", r.body.includes('href="https://drawesome.art/faq"'));
  const faqSchema = [...r.body.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((match) => JSON.parse(match[1])).find((entry) => entry["@type"] === "FAQPage");
  const faqAnswers = new Map((faqSchema?.mainEntity || []).map((entry) => [entry.name, entry.acceptedAnswer?.text || ""]));
  check("FAQ structured data states image-scanning and supervision limits", /when a capable device is present/.test(faqAnswers.get("Is Drawesome safe for my kid?") || "") && /can miss harmful content/.test(faqAnswers.get("Is Drawesome safe for my kid?") || ""));
  check("FAQ structured data discloses public chat and artwork previews", /artwork, chat, and display names/.test(faqAnswers.get("Who can see a public room?") || ""));
  check("FAQ structured data discloses signed-out server storage", /server storage, including when you are signed out/.test(faqAnswers.get("What information do you collect, and can I delete it?") || ""));
  check("FAQ reporting does not promise immediate response", /does not guarantee an immediate response/.test(faqAnswers.get("How do I report something bad?") || ""));
  check("FAQ schema does not repeat obsolete ads, streak-sync or complete-erasure claims", !/No ads and no real-money purchases|art and streak|wipes your saved art/i.test(JSON.stringify(faqSchema)));

  r = await html("/safety");
  check("safety description explains moderation limits", /limits of automated moderation/.test(metaContent(r.body, "desc")));
  r = await html("/privacy");
  check("privacy description includes guest server storage and deletion limits", /servers even when drawing as a guest/.test(metaContent(r.body, "desc")) && /limits of deletion/.test(metaContent(r.body, "desc")));

  r = await html("/wall");
  check("/wall gets its own title + og:title", titleOf(r.body).includes("Fridge Wall") && metaContent(r.body, "og:title").includes("Fridge Wall"));

  // ---- per-room invite cards ------------------------------------------------
  r = await html("/join/MAIN");
  check("/join/MAIN unfurls as a public room invite", titleOf(r.body).startsWith("Join") && metaContent(r.body, "og:url") === "https://drawesome.art/join/MAIN", titleOf(r.body));

  r = await html("/join/ZZZZ99");
  check("unknown room code unfurls as a generic invite (no room created)", titleOf(r.body).includes("invited"), titleOf(r.body));

  // A live PRIVATE room must stay opaque: no title, no headcount in the card.
  const priv = new SimClient(BASE_WS, { room: "SEOPRIV", name: "secretkid" });
  await priv.connect();
  try {
    await sleep(300);
    r = await html("/join/SEOPRIV");
    check("private room invite is opaque (generic card, no leak)", titleOf(r.body).includes("invited") && !r.body.includes("secretkid") && !/1 drawing right now/.test(r.body), titleOf(r.body));
  } finally {
    await priv.close();
  }

  // ---- wall post cards ------------------------------------------------------
  const jpost = (url, body) =>
    fetch(BASE + url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  // `$&`/`$'` would splice shell fragments if any replacement were a string
  // replacement; `<script>` probes HTML escaping. Both must come out inert.
  let res = await jpost("/api/wall", {
    userKey: "u_seotester",
    title: `Sunny "Cat" $& $' <script>alert(1)</script>`,
    artist: "Mia",
    tags: ["cat"],
    frames: [PNG_1PX],
    durationMs: 400,
  });
  const post = await res.json();
  check("posted a wall drawing with a hostile title", res.ok && !!post.id, JSON.stringify(post));

  if (post.id) {
    r = await html(`/wall/${post.id}`);
    check("/wall/:id gets a per-post card", titleOf(r.body).includes("Fridge Wall") && metaContent(r.body, "og:image").endsWith(`/wall-card/${post.id}.jpg`), titleOf(r.body));
    check("/wall/:id keeps the 1200 x 630 og:image size tags", r.body.includes('property="og:image:width" content="1200"') && r.body.includes('property="og:image:height" content="630"'));
    const card = await fetch(`${BASE}/wall-card/${post.id}.jpg`);
    const cardBytes = Buffer.from(await card.arrayBuffer());
    check("the Wall card answers 200 image/jpeg", card.status === 200 && card.headers.get("content-type") === "image/jpeg" && cardBytes[0] === 0xff && cardBytes[1] === 0xd8, `${card.status} ${card.headers.get("content-type")}`);
    check("the Wall card is no-store + nosniff", card.headers.get("cache-control") === "no-store" && card.headers.get("x-content-type-options") === "nosniff");
    check("/wall/:id og:type is article", metaContent(r.body, "og:type") === "article");
    check("hostile title is escaped in the head", !r.body.includes("<script>alert(1)</script>"));
    check("$-sequences did not splice the shell (exactly one <title>)", (r.body.match(/<title/g) || []).length === 1 && r.body.includes("$&amp;"));
    check("shell is still valid (root div + entry script present)", r.body.includes('<div id="root">') && r.body.includes("/assets/"));

    const single = await fetch(`${BASE}/api/wall/${post.id}`);
    const data = await single.json().catch(() => ({}));
    check("GET /api/wall/:id returns the post JSON", single.ok && data.post?.id === post.id && typeof data.post?.frames === "number");

    r = await html("/sitemap.xml");
    check("sitemap picks up the new wall post", r.body.includes(`<loc>https://drawesome.art/wall/${post.id}</loc>`));
  }

  const noCard = await fetch(`${BASE}/wall-card/wp_doesnotexist.jpg`);
  check("the Wall card 404s for a missing post", noCard.status === 404);

  // ---- /messages (Connect): its own title, never indexed --------------------
  res = await fetch(`${BASE}/messages`);
  r = { status: res.status, body: await res.text() };
  check("/messages gets its own title", r.status === 200 && titleOf(r.body) === "Messages | Drawesome", titleOf(r.body));
  check("/messages is served noindex, nofollow", res.headers.get("x-robots-tag") === "noindex, nofollow", String(res.headers.get("x-robots-tag")));

  r = await html("/wall/does-not-exist");
  check("missing wall post falls back to the wall card (200 shell)", r.status === 200 && titleOf(r.body).includes("Fridge Wall"));

  const missing = await fetch(`${BASE}/api/wall/does-not-exist`);
  check("GET /api/wall/:id 404s for a missing post", missing.status === 404);

  // Traversal/garbage paths must not crash the relinker.
  r = await html("/wall/..%2f..%2fetc");
  check("hostile wall path falls back safely", r.status === 200);

  const failed = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
};

run()
  .catch((err) => {
    console.error("verify crashed:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    server.kill();
    setTimeout(() => process.exit(process.exitCode ?? 0), 400);
  });
