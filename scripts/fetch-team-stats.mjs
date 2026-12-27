// Season player and team numbers from ESPN's free feeds, for the weekly build. No key, no credits.
// Writes data/stats/current.json: { season, players: [...], teams: {...}, games: {...} }.
import path from 'node:path';
import { DATA, getJson, readJson, writeJson, nowIso } from './lib.mjs';

const schedule = readJson(path.join(DATA, 'schedule.json'), { games: [] });
const season = schedule.season;
const base =
  'https://site.web.api.espn.com/apis/common/v3/sports/football/nfl/statistics/byathlete';
const players = new Map();
for (const [category, sort] of [
  ['offense:rushing', 'rushing.rushingAttempts:desc'],
  ['offense:receiving', 'receiving.receptions:desc'],
  ['offense:passing', 'passing.passingAttempts:desc'],
]) {
  for (let page = 1; page <= 12; page++) {
    const q = new URLSearchParams({
      region: 'us',
      lang: 'en',
      contentorigin: 'espn',
      isqualified: 'false',
      limit: '50',
      page: String(page),
      category,
      sort,
      season: String(season),
      seasontype: '2',
    });
    const { ok, status, body } = await getJson(`${base}?${q}`);
    if (!ok) {
      console.error(`${category} page ${page}: ${status}`);
      break;
    }
    const names = Object.fromEntries((body.categories || []).map((c) => [c.name, c.names]));
    if (page === 1) console.log(category, JSON.stringify(names).slice(0, 600));
    for (const { athlete: a, categories } of body.athletes || []) {
      const p = players.get(a.id) || {
        name: a.displayName,
        team: a.teamShortName,
        pos: a.position?.abbreviation,
        headTeams: (a.teams || []).map((t) => t.abbreviation),
      };
      for (const c of categories || [])
        (names[c.name] || []).forEach((n, i) => {
          if (c.values?.[i]) p[n] = c.values[i];
        });
      players.set(a.id, p);
    }
    if (page >= (body.pagination?.pages || 1)) break;
  }
}
const teams = {};
const st = await getJson(
  `https://site.api.espn.com/apis/v2/sports/football/nfl/standings?season=${season}&level=3`,
);
const walk = (n) => {
  for (const e of n?.standings?.entries || []) {
    const t = (teams[e.team.abbreviation] = {});
    for (const s of e.stats || []) t[s.name || s.type] = s.value ?? s.displayValue;
  }
  (n?.children || []).forEach(walk);
};
walk(st.body);
const games = {};
for (const g of schedule.games) {
  const { body: j } = await getJson(
    `https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=${g.espnId}`,
  );
  games[g.espnId] = {
    venue: j?.gameInfo?.venue?.fullName,
    indoor: j?.gameInfo?.venue?.indoor ?? null,
    weather: j?.gameInfo?.weather ?? null,
    predictorHome: j?.predictor?.homeTeam?.gameProjection ?? null,
    pick: j?.pickcenter?.[0]
      ? { spread: j.pickcenter[0].spread, total: j.pickcenter[0].overUnder }
      : null,
    lastFive: (j?.lastFiveGames || []).map((t) => ({
      team: t.team?.abbreviation,
      games: (t.events || []).map(
        (e) => `${e.gameResult} ${e.score} ${e.atVs} ${e.opponent?.abbreviation}`,
      ),
    })),
  };
}
writeJson(path.join(DATA, 'stats', 'current.json'), {
  fetchedAt: nowIso(),
  season,
  players: [...players.values()],
  teams,
  games,
});
console.log(
  `stats: ${players.size} players, ${Object.keys(teams).length} teams, ${Object.keys(games).length} games`,
);
