// Busca novidades dos jogos em fontes públicas gratuitas (sem chave) e grava news.json.
import { readFile, writeFile } from "node:fs/promises";

const DAYS = 14, MAX = 3, TOP = 400, PARALLEL = 4;
const BONUS = /\b(?:double|triple|2x|3x|4x)[\s-]*(?:weapon |player |battle pass |account |career )*(?:xp|exp|experience)\b|\b[234]xp\b/i;

async function get(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { "user-agent": "Mozilla/5.0 (compatible; game-events/1.0)" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const decode = s => s.replace(/&#(x?)([0-9a-f]+);/gi, (_, x, n) => String.fromCodePoint(parseInt(n, x ? 16 : 10)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

// Jogos mais jogados da Steam, 25 por página.
async function topSteam() {
  const out = new Map();
  for (let p = 1; p <= TOP / 25; p++) {
    const html = await (await get(`https://steamcharts.com/top/p.${p}`)).text();
    for (const m of html.matchAll(/href="\/app\/(\d+)">\s*([^<]+?)\s*</g)) out.set(+m[1], decode(m[2]));
    await sleep(300);
  }
  if (out.size < TOP * 0.9) throw new Error(`ranking incompleto: ${out.size}`);
  return [...out].map(([appid, game]) => ({ appid, game }));
}

// Tipos de evento da Steam: 22 a 26 bônus, loot, vantagens, desafios e concursos; 31 teste grátis; 32 e 33 temporada; 35 evento no jogo.
const EVENT_TYPES = new Set([22, 23, 24, 25, 26, 31, 32, 33, 35]);
async function steam({ appid, game }) {
  const url = `https://store.steampowered.com/events/ajaxgetpartnereventspageable/?clan_accountid=0&appid=${appid}&offset=0&count=30&l=english`;
  let j;
  for (let t = 0; ; t++) {
    try { j = await (await get(url)).json(); break; }
    catch (e) { if (t === 3) throw e; await sleep(5000 * 2 ** t); }
  }
  if (j.success !== 1) throw new Error("resposta inválida");
  const now = Date.now() / 1000, news = [], events = [];
  for (const e of j.events ?? []) { // jogo sem publicações vem sem events
    const body = e.announcement_body ?? {}, title = e.event_name || body.headline;
    if (!title) continue;
    const link = `https://store.steampowered.com/news/app/${appid}/view/${e.gid}`;
    const start = e.rtime32_start_time, end = e.rtime32_end_time, days = (end - start) / 86400;
    const bonus = BONUS.test(title) || (e.event_type === 22 && BONUS.test(body.body ?? ""));
    news.push({ title, date: new Date((body.posttime || start) * 1000).toISOString(), url: link, text: body.body ?? "" });
    if ((EVENT_TYPES.has(e.event_type) || BONUS.test(title)) && end > now && start < now + 60 * 86400 && days > 0.04 && days < 130) {
      const mult = bonus ? (/triple|\b3x/i.test(title) ? "3x" : /\b4x/i.test(title) ? "4x" : "2x") : e.event_type === 22 ? "Bônus" : "";
      events.push({ game, ...(mult ? { mult } : { special: true }), bonus: title.trim(), start: new Date(start * 1000).toISOString(), end: new Date(end * 1000).toISOString(), url: link });
    }
  }
  return { news, events };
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

// Jogos fora da Steam ou com fonte própria melhor.
const SOURCES = [
  { game: "Diablo IV", load: () => blizzard("diablo4") },
  { game: "Fortnite", load: fortnite },
  { game: "Valorant", load: () => riot("https://playvalorant.com") },
  { game: "League of Legends", load: () => riot("https://www.leagueoflegends.com") }
];

const clean = s => s.replace(/[™®©]/g, "").replace(/\s+/g, " ").trim();
const old = { games: [], events: [], ...JSON.parse(await readFile("news.json", "utf8").catch(() => "{}")) };
let top;
try { top = await topSteam(); }
catch (e) {
  console.log(`::warning::Ranking: ${e.message}; mantida a lista anterior`);
  top = old.games.filter(g => g.appid).map(({ appid, game }) => ({ appid, game }));
}
if (!top.length) { console.error("Sem lista de jogos"); process.exit(1); }
const NOT_GAMES = /dedicated server|\bSDK\b|^Spacewar$|^Wallpaper Engine$|加速器/i;
const own = new Set(SOURCES.map(s => s.game));
const jobs = [...SOURCES, ...top.map(g => ({ appid: g.appid, game: clean(g.game) })).filter(g => !own.has(g.game) && !NOT_GAMES.test(g.game))];
const cutoff = Date.now() - DAYS * 864e5;
const games = [], events = [];
let failed = 0, next = 0;

async function worker() {
  while (next < jobs.length) {
    const { appid, game, load } = jobs[next++], id = appid ? { appid } : {};
    try {
      const r = load ? { news: await load(), events: [] } : await steam({ appid, game });
      if (load && !r.news.length) throw new Error("nenhum item");
      const seen = new Set();
      const items = r.news
        .filter(n => (!n.date || +new Date(n.date) >= cutoff) && !seen.has(n.title) && seen.add(n.title))
        .map(n => ({ title: n.title.trim(), date: n.date, url: n.url, bonus: BONUS.test(n.title + " " + n.text) }))
        .sort((a, b) => b.bonus - a.bonus || (b.date ?? "").localeCompare(a.date ?? ""))
        .slice(0, MAX);
      games.push({ game, ...id, items });
      events.push(...r.events);
    } catch (e) {
      failed++;
      console.log(`::warning::${game}: ${e.message}; mantidos os dados anteriores`);
      games.push({ ...(old.games.find(g => g.game === game) ?? { game, ...id, items: [] }), stale: true });
      events.push(...old.events.filter(v => v.game === game && Date.parse(v.end) > Date.now()));
    }
    if (!load) await sleep(250);
  }
}
await Promise.all(Array.from({ length: PARALLEL }, worker));
console.log(`${games.length} jogos, ${events.length} eventos, ${failed} falhas`);
if (failed > jobs.length / 2) { console.error("Mais da metade das fontes falhou"); process.exit(1); }
const byGame = (a, b) => a.game.localeCompare(b.game, "pt-BR");
games.sort(byGame);
events.sort((a, b) => byGame(a, b) || a.start.localeCompare(b.start) || a.url.localeCompare(b.url));
await writeFile("news.json", JSON.stringify({ updated: new Date().toISOString(), games, events }, null, 1) + "\n");
