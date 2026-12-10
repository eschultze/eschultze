#!/usr/bin/env node
// Builds profile/card-dark.svg and profile/card-light.svg from the GitHub GraphQL API.
// Uses only public data: the Actions GITHUB_TOKEN is enough (GH_TOKEN env, USERNAME env).
// The contribution calendar includes private-repo activity as anonymous counts when
// "Private contributions" is enabled on the profile. Languages and stars are public repos only.

import { mkdir, writeFile } from "node:fs/promises";

const TOKEN = process.env.GH_TOKEN;
const OUT_DIR = process.env.OUT_DIR ?? "profile";
const USERNAME = process.env.USERNAME_OVERRIDE ?? process.env.GITHUB_REPOSITORY_OWNER;
if (!TOKEN || !USERNAME) {
  console.error("GH_TOKEN and GITHUB_REPOSITORY_OWNER (or USERNAME_OVERRIDE) must be set");
  process.exit(1);
}

async function gql(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) throw new Error(JSON.stringify(body.errors ?? body));
  return body.data;
}

// ---------- data ----------

const profile = (
  await gql(`query($login: String!) {
    user(login: $login) {
      login name
      contributionsCollection {
        restrictedContributionsCount
        contributionCalendar { totalContributions weeks { contributionDays { date contributionCount weekday } } }
      }
    }
  }`, { login: USERNAME })
).user;

const repos = [];
for (let after = null; ; ) {
  const page = (
    await gql(
      `query($login: String!, $after: String) {
        user(login: $login) {
          repositories(first: 100, after: $after, isFork: false, privacy: PUBLIC,
                       ownerAffiliations: [OWNER]) {
            pageInfo { hasNextPage endCursor }
            nodes {
              stargazerCount owner { login }
              languages(first: 20) { edges { size node { name color } } }
            }
          }
        }
      }`,
      { login: USERNAME, after },
    )
  ).user.repositories;
  repos.push(...page.nodes);
  if (!page.pageInfo.hasNextPage) break;
  after = page.pageInfo.endCursor;
}

const stars = repos
  .reduce((sum, r) => sum + r.stargazerCount, 0);

const langTotals = new Map();
for (const r of repos)
  for (const { size, node } of r.languages.edges) {
    const cur = langTotals.get(node.name) ?? { size: 0, color: node.color ?? "#8b949e" };
    cur.size += size;
    langTotals.set(node.name, cur);
  }
const langSum = [...langTotals.values()].reduce((s, l) => s + l.size, 0) || 1;
let languages = [...langTotals.entries()]
  .map(([name, l]) => ({ name, color: l.color, pct: (l.size / langSum) * 100 }))
  .sort((a, b) => b.pct - a.pct);
const TOP = 6;
if (languages.length > TOP) {
  const rest = languages.slice(TOP).reduce((s, l) => s + l.pct, 0);
  languages = [...languages.slice(0, TOP), { name: "Other", color: null, pct: rest }];
}

const cc = profile.contributionsCollection;
const weeks = cc.contributionCalendar.weeks;
const days = weeks.flatMap((w) => w.contributionDays);
const total = cc.contributionCalendar.totalContributions;
const privateCount = cc.restrictedContributionsCount;

// streaks (today without activity yet does not break the current streak)
let longest = 0;
for (let run = 0, i = 0; i < days.length; i++) {
  run = days[i].contributionCount > 0 ? run + 1 : 0;
  longest = Math.max(longest, run);
}
let current = 0;
for (let i = days.length - 1; i >= 0; i--) {
  if (days[i].contributionCount > 0) current++;
  else if (i === days.length - 1) continue;
  else break;
}
const activeDays = days.filter((d) => d.contributionCount > 0).length;
const bestDay = Math.max(0, ...days.map((d) => d.contributionCount));

// ---------- render ----------

const THEMES = {
  dark: {
    bg: "#0d1117", border: "#30363d", text: "#e6edf3", muted: "#8b949e", tile: "#161b22",
    accent: "#b9a4ff", other: "#484f58",
    levels: ["#1c2128", "#3b2f63", "#5b45a0", "#8a6ee0", "#b9a4ff"],
  },
  light: {
    bg: "#ffffff", border: "#d0d7de", text: "#1f2328", muted: "#656d76", tile: "#f6f8fa",
    accent: "#6e4fd6", other: "#d0d7de",
    levels: ["#ebedf0", "#ddd3ff", "#b39dff", "#8463e6", "#5b3cc4"],
  },
};

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmt = (n) => n.toLocaleString("en-US");

// Quantile-based levels so a few big days don't flatten the rest.
const nonZero = days.map((d) => d.contributionCount).filter((c) => c > 0).sort((a, b) => a - b);
const q = (p) => nonZero[Math.min(nonZero.length - 1, Math.floor(p * nonZero.length))] ?? 1;
const cuts = [q(0.25), q(0.5), q(0.75)];
const level = (c) => (c === 0 ? 0 : c <= cuts[0] ? 1 : c <= cuts[1] ? 2 : c <= cuts[2] ? 3 : 4);

const W = 840;
const PAD = 28;
const FONT = `-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif`;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function render(t) {
  const out = [];
  let y = PAD;

  // header
  const displayName = profile.name || profile.login;
  out.push(
    `<text x="${PAD}" y="${y + 18}" class="title">${esc(displayName)}</text>`,
    `<text x="${W - PAD}" y="${y + 18}" class="muted" text-anchor="end">last 12 months</text>`,
  );
  y += 40;

  // stat tiles
  const tiles = [
    { value: fmt(total), label: "contributions", sub: privateCount ? `${fmt(privateCount)} in private repos` : "public and private" },
    { value: fmt(activeDays), label: "active days", sub: `best day: ${bestDay}` },
    { value: `${current}d`, label: "current streak", sub: `longest ${longest}d` },
    { value: fmt(stars), label: "stars earned", sub: `across ${repos.length} public repos` },
  ];
  const gap = 12;
  const tileW = (W - 2 * PAD - gap * (tiles.length - 1)) / tiles.length;
  const tileH = 86;
  tiles.forEach((tile, i) => {
    const x = PAD + i * (tileW + gap);
    out.push(
      `<rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="8" fill="${t.tile}" stroke="${t.border}"/>`,
      `<text x="${x + 16}" y="${y + 38}" class="big">${esc(tile.value)}</text>`,
      `<text x="${x + 16}" y="${y + 58}" class="label">${esc(tile.label)}</text>`,
      `<text x="${x + 16}" y="${y + 74}" class="small">${esc(tile.sub)}</text>`,
    );
  });
  y += tileH + 26;

  // heatmap
  const cols = weeks.length;
  const step = (W - 2 * PAD + 3) / cols;
  const cell = Math.floor(step - 3);
  let lastMonth = -1;
  weeks.forEach((w, wi) => {
    const first = w.contributionDays[0];
    const m = new Date(first.date + "T00:00:00Z").getUTCMonth();
    if (m !== lastMonth && wi < cols - 2) {
      if (lastMonth !== -1 || new Date(first.date + "T00:00:00Z").getUTCDate() <= 7)
        out.push(`<text x="${PAD + wi * step}" y="${y}" class="small">${MONTHS[m]}</text>`);
      lastMonth = m;
    }
  });
  y += 8;
  weeks.forEach((w, wi) => {
    for (const d of w.contributionDays) {
      out.push(
        `<rect x="${(PAD + wi * step).toFixed(1)}" y="${(y + d.weekday * step).toFixed(1)}" width="${cell}" height="${cell}" rx="2" fill="${t.levels[level(d.contributionCount)]}"/>`,
      );
    }
  });
  y += 7 * step + 8;
  // legend
  const lx = W - PAD - 5 * (cell + 3) - 34;
  out.push(`<text x="${lx - 6}" y="${y + cell - 1}" class="small" text-anchor="end">less</text>`);
  t.levels.forEach((c, i) =>
    out.push(`<rect x="${lx + i * (cell + 3)}" y="${y}" width="${cell}" height="${cell}" rx="2" fill="${c}"/>`),
  );
  out.push(`<text x="${lx + 5 * (cell + 3) + 3}" y="${y + cell - 1}" class="small">more</text>`);
  y += cell + 22;

  // languages
  out.push(`<text x="${PAD}" y="${y}" class="label">languages <tspan class="small">· public repos</tspan></text>`);
  y += 12;
  const barW = W - 2 * PAD;
  out.push(`<clipPath id="bar"><rect x="${PAD}" y="${y}" width="${barW}" height="8" rx="4"/></clipPath><g clip-path="url(#bar)">`);
  let bx = PAD;
  for (const l of languages) {
    const w = (l.pct / 100) * barW;
    out.push(`<rect x="${bx.toFixed(1)}" y="${y}" width="${(w + 0.5).toFixed(1)}" height="8" fill="${l.color ?? t.other}"/>`);
    bx += w;
  }
  out.push(`</g>`);
  y += 30;
  const legendCols = 4;
  const colW = barW / legendCols;
  languages.forEach((l, i) => {
    const x = PAD + (i % legendCols) * colW;
    const ly = y + Math.floor(i / legendCols) * 22;
    out.push(
      `<circle cx="${x + 5}" cy="${ly - 4}" r="5" fill="${l.color ?? t.other}"/>`,
      `<text x="${x + 16}" y="${ly}" class="lang">${esc(l.name)} <tspan class="small">${l.pct.toFixed(1)}%</tspan></text>`,
    );
  });
  y += Math.ceil(languages.length / legendCols) * 22 + PAD - 14;

  const H = Math.round(y);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(displayName)}: ${fmt(total)} contributions in the last year">
<style>
  text { font-family: ${FONT}; fill: ${t.text}; }
  .title { font-size: 20px; font-weight: 600; }
  .big { font-size: 26px; font-weight: 700; fill: ${t.accent}; }
  .label { font-size: 13px; font-weight: 600; }
  .lang { font-size: 13px; }
  .muted, .small { fill: ${t.muted}; }
  .muted { font-size: 13px; }
  .small { font-size: 11px; }
</style>
<rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="12" fill="${t.bg}" stroke="${t.border}"/>
${out.join("\n")}
</svg>
`;
}

await mkdir(OUT_DIR, { recursive: true });
for (const [name, theme] of Object.entries(THEMES)) {
  await writeFile(`${OUT_DIR}/card-${name}.svg`, render(theme));
}
console.log(
  `contributions=${total} private=${privateCount} active=${activeDays} stars=${stars} streak=${current}/${longest} repos=${repos.length}`,
);
