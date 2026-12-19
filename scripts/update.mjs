// Busca novidades dos jogos em fontes públicas gratuitas (sem chave) e grava news.json.
import { readFile, writeFile } from "node:fs/promises";

const DAYS = 14, MAX = 3;
const BONUS = /\b(?:double|triple|2x|3x|4x)[\s-]*(?:weapon |player |battle pass |account |career )*(?:xp|exp|experience)\b|\b[234]xp\b/i;

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { "user-agent": "Mozilla/5.0 (compatible; game-events/1.0)" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}
async function steam(appid) {
  const j = await (await get(`https://api.steampowered.com/ISteamNews/GetNewsForApp/v2/?appid=${appid}&count=30&maxlength=0&feeds=steam_community_announcements`)).json();
  return j.appnews.newsitems.map(n => ({ title: n.title, date: new Date(n.date * 1000).toISOString(), url: n.url, text: n.contents }));
}
async function riot(base) {
  const html = await (await get(`${base}/en-us/news/`)).text();
  const m = html.match(/__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("__NEXT_DATA__ não encontrado");
  const out = [];
  (function walk(v) {
    if (!v || typeof v !== "object") return;
    const date = v.publishedAt || v.publishDate;
    if (typeof v.title === "string" && typeof date === "string") {
      const link = v.action?.payload?.url || v.url;
      out.push({ title: v.title, date, url: typeof link === "string" ? new URL(link, base).href : `${base}/en-us/news/`, text: "" });
    }
    Object.values(v).forEach(walk);
  })(JSON.parse(m[1]));
  return out;
}
async function fortnite() {
  const j = await (await get("https://fortnite-api.com/v2/news")).json();
  return j.data.br.motds.map(m => ({ title: m.title, date: null, url: "https://www.fortnite.com/news", text: m.body }));
}
async function blizzard(slug) {
  const html = await (await get(`https://news.blizzard.com/en-us/${slug}`)).text();
  const paths = [...new Set([...html.matchAll(/href="(\/en-us\/article\/\d+\/[a-z0-9-]+)"/g)].map(m => m[1]))];
  return paths.map(p => {
    const t = p.split("/").pop().replaceAll("-", " ");
    return { title: t[0].toUpperCase() + t.slice(1), date: null, url: "https://news.blizzard.com" + p, text: "" };
  });
}

const SOURCES = [
  ["Diablo IV", () => blizzard("diablo4")],
  ["Hunt: Showdown 1896", () => steam(594650)],
  ["Fortnite", fortnite],
  ["Counter-Strike 2", () => steam(730)],
  ["ARC Raiders", () => steam(1808500)],
  ["Valorant", () => riot("https://playvalorant.com")],
  ["League of Legends", () => riot("https://www.leagueoflegends.com")],
  ["Call of Duty", () => steam(1938090)]
];

const old = JSON.parse(await readFile("news.json", "utf8").catch(() => '{"games":[]}'));
const cutoff = Date.now() - DAYS * 864e5;
const results = await Promise.allSettled(SOURCES.map(([, load]) => load()));
let failed = 0;
const games = results.map((r, i) => {
  const game = SOURCES[i][0];
  let error = r.status === "rejected" ? String(r.reason) : r.value.length ? "" : "nenhum item";
  if (error) {
    failed++;
    console.log(`::warning::${game}: ${error}; mantidos os dados anteriores`);
    return { ...(old.games.find(g => g.game === game) ?? { game, items: [] }), stale: true };
  }
  const seen = new Set();
  const items = r.value
    .filter(n => (!n.date || +new Date(n.date) >= cutoff) && !seen.has(n.title) && seen.add(n.title))
    .map(n => ({ title: n.title.trim(), date: n.date, url: n.url, bonus: BONUS.test(n.title + " " + n.text) }))
    .sort((a, b) => b.bonus - a.bonus || (b.date ?? "").localeCompare(a.date ?? ""))
    .slice(0, MAX);
  console.log(`${game}: ${items.length}`);
  return { game, items };
});
if (failed === SOURCES.length) { console.error("Todas as fontes falharam"); process.exit(1); }
await writeFile("news.json", JSON.stringify({ updated: new Date().toISOString(), games }, null, 1) + "\n");
