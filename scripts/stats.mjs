// Generates assets/stats.svg and assets/activity.svg from the GitHub GraphQL API.
// Runs in GitHub Actions with the built-in GITHUB_TOKEN, so no third-party service is involved.
// Local test: node scripts/stats.mjs --mock data.json

import { writeFileSync, readFileSync, mkdirSync } from "node:fs";

const USER = process.env.GH_USER || "Shashwat-06";
const TOKEN = process.env.GITHUB_TOKEN;
const OUT = new URL("../assets/", import.meta.url);

const C = {
  bg: "#0d1117", border: "#30363d", line: "#21262d", text: "#c9d1d9", muted: "#8b949e", dim: "#484f58",
  p1: "#fbcfe8", p2: "#f9a8d4", p3: "#f472b6", p4: "#ec4899", p5: "#db2777", p6: "#9d174d",
};
const FONT = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', 'DejaVu Sans Mono', monospace";
const W = 860;

// ---------- data ----------

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json", "User-Agent": USER },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (!res.ok || json.errors) throw new Error(JSON.stringify(json.errors || json));
  return json.data;
}

async function fetchData() {
  if (!TOKEN) throw new Error("GITHUB_TOKEN is not set");
  const base = await gql(
    `query($login:String!){ user(login:$login){
      createdAt
      pullRequests{ totalCount }
      issues{ totalCount }
      repositoriesContributedTo(contributionTypes:[COMMIT,PULL_REQUEST,ISSUE,REPOSITORY]){ totalCount }
      contributionsCollection{ totalCommitContributions restrictedContributionsCount
        contributionCalendar{ totalContributions weeks{ contributionDays{ date contributionCount contributionLevel } } } }
    } }`,
    { login: USER }
  );
  const u = base.user;

  // every year since the account was created, for all-time totals and streaks
  const days = new Map();
  const start = new Date(u.createdAt).getUTCFullYear();
  const now = new Date();
  for (let y = start; y <= now.getUTCFullYear(); y++) {
    const from = new Date(Date.UTC(y, 0, 1)).toISOString();
    const to = (y === now.getUTCFullYear() ? now : new Date(Date.UTC(y, 11, 31, 23, 59, 59))).toISOString();
    const d = await gql(
      `query($login:String!,$from:DateTime!,$to:DateTime!){ user(login:$login){
        contributionsCollection(from:$from,to:$to){ contributionCalendar{ weeks{ contributionDays{ date contributionCount } } } } } }`,
      { login: USER, from, to }
    );
    for (const w of d.user.contributionsCollection.contributionCalendar.weeks)
      for (const day of w.contributionDays) days.set(day.date, day.contributionCount);
  }

  // repositories: stars and languages (public repos the token can see)
  let after = null, stars = 0, repoCount = 0;
  const langs = new Map();
  do {
    const d = await gql(
      `query($login:String!,$after:String){ user(login:$login){
        repositories(first:100, after:$after, ownerAffiliations:OWNER, isFork:false){
          totalCount pageInfo{ hasNextPage endCursor }
          nodes{ stargazerCount languages(first:10, orderBy:{field:SIZE, direction:DESC}){ edges{ size node{ name } } } } } } }`,
      { login: USER, after }
    );
    const r = d.user.repositories;
    repoCount = r.totalCount;
    for (const n of r.nodes) {
      stars += n.stargazerCount;
      for (const e of n.languages.edges) langs.set(e.node.name, (langs.get(e.node.name) || 0) + e.size);
    }
    after = r.pageInfo.hasNextPage ? r.pageInfo.endCursor : null;
  } while (after);

  return {
    createdAt: u.createdAt,
    prs: u.pullRequests.totalCount,
    issues: u.issues.totalCount,
    contributedTo: u.repositoriesContributedTo.totalCount,
    commitsYear: u.contributionsCollection.totalCommitContributions + u.contributionsCollection.restrictedContributionsCount,
    calendar: u.contributionsCollection.contributionCalendar,
    days: Object.fromEntries([...days].sort()),
    stars,
    repoCount,
    langs: Object.fromEntries(langs),
  };
}

// ---------- maths ----------

function streaks(daysObj) {
  const today = new Date().toISOString().slice(0, 10);
  const dates = Object.keys(daysObj).filter((d) => d <= today).sort();
  let longest = 0, run = 0, runStart = null, best = [null, null];
  for (const d of dates) {
    if (daysObj[d] > 0) {
      if (run === 0) runStart = d;
      run++;
      if (run > longest) { longest = run; best = [runStart, d]; }
    } else run = 0;
  }
  // current streak: today may still be empty without breaking it
  let i = dates.length - 1;
  if (i >= 0 && daysObj[dates[i]] === 0) i--;
  let current = 0, curStart = null, curEnd = i >= 0 ? dates[i] : null;
  while (i >= 0 && daysObj[dates[i]] > 0) { current++; curStart = dates[i]; i--; }
  const total = dates.reduce((s, d) => s + daysObj[d], 0);
  const first = dates.find((d) => daysObj[d] > 0) || dates[0];
  return { total, current, curStart, curEnd: current ? curEnd : null, longest, best, first };
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmtDate = (d, year = false) => {
  if (!d) return "";
  const dt = new Date(d + "T00:00:00Z");
  return dt.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
};
const num = (n) => n.toLocaleString("en-US");

function card(h, body, style = "") {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${h}" viewBox="0 0 ${W} ${h}">
<style>${style}</style>
<rect x="0.5" y="0.5" width="${W - 1}" height="${h - 1}" rx="12" fill="${C.bg}" stroke="${C.border}"/>
<g font-family="${FONT}">${body}</g></svg>`;
}

// ---------- stats card ----------

function statsSvg(d) {
  const s = streaks(d.days);
  const b = [];
  const PX = 34;
  b.push(`<text x="${PX}" y="42" font-size="13" fill="${C.muted}">$ gh stats ${esc(USER)}</text>`);

  // three headline numbers
  const cols = [
    { v: num(s.total), l: "Total contributions", sub: `${fmtDate(s.first, true)} - Present` },
    { v: s.current, l: "Current streak", sub: s.current ? `${fmtDate(s.curStart)} - ${fmtDate(s.curEnd)}` : "Start one today", hi: true },
    { v: s.longest, l: "Longest streak", sub: s.longest ? `${fmtDate(s.best[0])} - ${fmtDate(s.best[1])}` : "" },
  ];
  const cw = (W - PX * 2) / 3;
  cols.forEach((c, i) => {
    const cx = PX + cw * i + cw / 2;
    if (i) b.push(`<line x1="${PX + cw * i}" x2="${PX + cw * i}" y1="70" y2="150" stroke="${C.line}"/>`);
    b.push(`<text x="${cx}" y="108" font-size="34" font-weight="700" text-anchor="middle" fill="${c.hi ? C.p3 : "#ffffff"}" class="up" style="animation-delay:${i * 0.12}s">${esc(c.v)}</text>`);
    b.push(`<text x="${cx}" y="130" font-size="12" text-anchor="middle" fill="${c.hi ? C.p2 : C.text}" letter-spacing="0.5">${esc(c.l)}</text>`);
    b.push(`<text x="${cx}" y="148" font-size="11" text-anchor="middle" fill="${C.muted}">${esc(c.sub)}</text>`);
  });

  b.push(`<line x1="${PX}" x2="${W - PX}" y1="176" y2="176" stroke="${C.line}"/>`);

  // small stats row
  const small = [
    ["Commits", num(d.commitsYear), "past year"],
    ["Pull requests", num(d.prs), "all time"],
    ["Issues", num(d.issues), "all time"],
    ["Stars", num(d.stars), "earned"],
    ["Contributed to", num(d.contributedTo), "repos"],
  ];
  const sw = (W - PX * 2) / small.length;
  small.forEach(([l, v, sub], i) => {
    const x = PX + sw * i;
    b.push(`<text x="${x}" y="206" font-size="11" fill="${C.p2}" letter-spacing="1">${esc(l.toUpperCase())}</text>`);
    b.push(`<text x="${x}" y="232" font-size="20" font-weight="700" fill="#ffffff">${esc(v)}</text>`);
    b.push(`<text x="${x}" y="250" font-size="11" fill="${C.muted}">${esc(sub)}</text>`);
  });

  b.push(`<line x1="${PX}" x2="${W - PX}" y1="276" y2="276" stroke="${C.line}"/>`);

  // languages bar
  const entries = Object.entries(d.langs).sort((a, z) => z[1] - a[1]);
  const totalBytes = entries.reduce((s, [, v]) => s + v, 0) || 1;
  const top = entries.slice(0, 5);
  const rest = entries.slice(5).reduce((s, [, v]) => s + v, 0);
  if (rest > 0) top.push(["Other", rest]);
  const shades = [C.p3, C.p2, C.p1, C.p5, C.p6, C.dim];
  b.push(`<text x="${PX}" y="306" font-size="11" fill="${C.p2}" letter-spacing="1">LANGUAGES</text>`);
  const barW = W - PX * 2;
  let x = PX;
  b.push(`<clipPath id="bar"><rect x="${PX}" y="318" width="${barW}" height="10" rx="5"/></clipPath><g clip-path="url(#bar)">`);
  top.forEach(([, v], i) => {
    const w = (v / totalBytes) * barW;
    b.push(`<rect x="${x.toFixed(1)}" y="318" width="${(w + 0.5).toFixed(1)}" height="10" fill="${shades[i]}" class="grow" style="animation-delay:${0.2 + i * 0.08}s"/>`);
    x += w;
  });
  b.push(`</g>`);
  let lx = PX;
  top.forEach(([name, v], i) => {
    if (i) lx += 15 + (top[i - 1][0].length + 1 + ((top[i - 1][1] / totalBytes) * 100).toFixed(1).length + 1) * 7.3 + 26;
    b.push(`<rect x="${lx}" y="345" width="9" height="9" rx="2" fill="${shades[i]}"/>`);
    b.push(`<text x="${lx + 15}" y="354" font-size="12" fill="${C.text}">${esc(name)} <tspan fill="${C.muted}">${((v / totalBytes) * 100).toFixed(1)}%</tspan></text>`);
  });
  if (!top.length) b.push(`<text x="${PX}" y="354" font-size="12" fill="${C.muted}">No public code yet</text>`);

  const style = `
.up{animation:up .7s ease-out both}
@keyframes up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
.grow{transform-box:fill-box;transform-origin:left;animation:grow .9s ease-out both}
@keyframes grow{from{transform:scaleX(0)}to{transform:scaleX(1)}}`;
  return card(380, b.join("\n"), style);
}

// ---------- contribution heatmap ----------

function activitySvg(d) {
  const levels = { NONE: "#161b22", FIRST_QUARTILE: "#5b1a3a", SECOND_QUARTILE: "#9d174d", THIRD_QUARTILE: C.p4, FOURTH_QUARTILE: C.p2 };
  const weeks = d.calendar.weeks.slice(-53);
  const cell = 11, gap = 3, step = cell + gap;
  const gridW = weeks.length * step - gap;
  const X = Math.round((W - gridW) / 2) + 14;
  const Y = 74;
  const b = [];
  b.push(`<text x="34" y="42" font-size="13" fill="${C.muted}">$ git log --since="1 year ago" <tspan fill="${C.p2}">${num(d.calendar.totalContributions)} contributions</tspan></text>`);

  let lastMonth = -1;
  weeks.forEach((w, wi) => {
    const first = w.contributionDays[0];
    const m = new Date(first.date + "T00:00:00Z").getUTCMonth();
    if (m !== lastMonth && wi < weeks.length - 2) {
      if (lastMonth !== -1 || new Date(first.date + "T00:00:00Z").getUTCDate() <= 7)
        b.push(`<text x="${X + wi * step}" y="${Y - 10}" font-size="10" fill="${C.muted}">${new Date(first.date + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" })}</text>`);
      lastMonth = m;
    }
    w.contributionDays.forEach((day) => {
      const dow = new Date(day.date + "T00:00:00Z").getUTCDay();
      const fill = levels[day.contributionLevel] || levels.NONE;
      b.push(`<rect x="${X + wi * step}" y="${Y + dow * step}" width="${cell}" height="${cell}" rx="2.5" fill="${fill}" class="c" style="animation-delay:${(wi * 0.012).toFixed(3)}s"><title>${day.contributionCount} on ${day.date}</title></rect>`);
    });
  });
  ["Mon", "Wed", "Fri"].forEach((t, i) =>
    b.push(`<text x="${X - 30}" y="${Y + (1 + i * 2) * step + 9}" font-size="10" fill="${C.muted}">${t}</text>`)
  );

  const ly = Y + 7 * step + 22;
  const lx = X + gridW - 5 * step - 70;
  b.push(`<text x="${lx}" y="${ly + 9}" font-size="10" fill="${C.muted}">Less</text>`);
  Object.values(levels).forEach((c, i) => b.push(`<rect x="${lx + 34 + i * step}" y="${ly}" width="${cell}" height="${cell}" rx="2.5" fill="${c}"/>`));
  b.push(`<text x="${lx + 34 + 5 * step + 4}" y="${ly + 9}" font-size="10" fill="${C.muted}">More</text>`);
  b.push(`<text x="${X}" y="${ly + 9}" font-size="10" fill="${C.dim}">updated ${fmtDate(new Date().toISOString().slice(0, 10), true)}</text>`);

  const style = `.c{animation:pop .5s ease-out both}@keyframes pop{from{opacity:0}to{opacity:1}}`;
  return card(ly + 34, b.join("\n"), style);
}

// ---------- main ----------

const mockIdx = process.argv.indexOf("--mock");
const data = mockIdx > -1 ? JSON.parse(readFileSync(process.argv[mockIdx + 1], "utf8")) : await fetchData();
mkdirSync(OUT, { recursive: true });
writeFileSync(new URL("stats.svg", OUT), statsSvg(data));
writeFileSync(new URL("activity.svg", OUT), activitySvg(data));
console.log("Wrote assets/stats.svg and assets/activity.svg");
