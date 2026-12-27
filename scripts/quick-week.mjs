// Builds one research draft per open game from data alone, for a week with no analyst write-up:
// ESPN lines, matchup predictor, season stats and injuries (all free) plus posted anytime-TD prices.
//
//   node scripts/fetch-schedule.mjs && node scripts/fetch-injuries.mjs && node scripts/fetch-team-stats.mjs
//   node scripts/ingest-odds-raw.mjs --week N
//   node scripts/quick-week.mjs
//   RESEARCH_DIR=research-draft/wNN WEEK=N WRITE=1 node scripts/assemble-research.mjs
//
// What it will not do: rate a side above 2, pick a total, or invent a reason. Every sentence is a
// number from a feed. Touchdown estimate = 70% the market with its margin removed (scaled so a
// team's scorers add up to its implied points), 30% the player's own season rate,
// never more than 12% above the market's own number.
import path from 'node:path';
import {
  DATA,
  ROOT,
  TEAM_NAMES,
  devig,
  impliedProb,
  normName,
  readJson,
  writeJson,
} from './lib.mjs';

const schedule = readJson(path.join(DATA, 'schedule.json'));
const injuries = readJson(path.join(DATA, 'injuries.json'), { teams: {} });
const odds = readJson(path.join(DATA, 'odds', 'latest.json'));
const stats = readJson(path.join(DATA, 'stats', 'current.json'));
const DIR = path.join(ROOT, 'research-draft', `w${String(schedule.week).padStart(2, '0')}`);
const SD = 13.4; // margin, same as the board
const PTS_PER_TD = 7.9; // points scored per touchdown league wide, field goals and safeties included
const MARKET = 0.7;
const OUT = new Set(['Out', 'Doubtful', 'Injured Reserve', 'Suspension']);
const ALIAS = { 'zonovan knight': 'bam knight' };
const key = (s) => ALIAS[normName(s)] ?? normName(s);

const inv = (p) => {
  let a = -5,
    b = 5;
  const cdf = (z) => {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const q =
      0.3989422804 *
      Math.exp((-z * z) / 2) *
      t *
      (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z > 0 ? 1 - q : q;
  };
  for (let i = 0; i < 50; i++) {
    const m = (a + b) / 2;
    if (cdf(m) < p) a = m;
    else b = m;
  }
  return (a + b) / 2;
};
const am = (n) => (n > 0 ? `+${n}` : `${n}`);
const fair = (p) =>
  am(p >= 0.5 ? Math.round((-100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p));
const pct = (x) => `${Math.round(x * 100)}%`;
const pct1 = (x) => `${(x * 100).toFixed(1)}%`;
const byName = new Map(stats.players.map((p) => [normName(p.name), p]));
const half = (x) => Math.round(x * 2) / 2;

let n = 0;
for (const s of schedule.games) {
  if (s.status !== 'STATUS_SCHEDULED') continue;
  const A = s.away.abbr,
    H = s.home.abbr,
    id = `${A}-${H}`.toLowerCase(),
    L = s.espnLine;
  const ev = odds.events.find((e) => e.away === A && e.home === H);
  const atd = Object.values(ev?.markets?.player_anytime_td?.players ?? {});
  if (!L?.ml?.home || atd.length < 6) {
    console.log(`${id}: skipped, no line or no prices`);
    continue;
  }
  const info = stats.games[s.espnId] ?? {};
  const inj = new Map(
    [A, H].flatMap((t) => (injuries.teams[t] ?? []).map((i) => [normName(i.name), i])),
  );
  const status = (name) => inj.get(normName(name))?.status ?? null;

  // Projection: the market's margin, pulled a quarter of the way to ESPN's predictor.
  const homeSpread = L.spreadHome,
    mkt = -homeSpread;
  const pred = Number(info.predictorHome) / 100;
  const espnMargin = pred > 0 && pred < 1 ? inv(pred) * SD : mkt;
  const margin = 0.75 * mkt + 0.25 * espnMargin,
    gap = margin - mkt;
  const projected = {
    home: Math.round((L.total + margin) / 2),
    away: Math.round((L.total - margin) / 2),
  };
  if (projected.home === projected.away) projected[margin >= 0 ? 'home' : 'away'] += 1;
  const homeSide = gap >= 0,
    sideTeam = homeSide ? H : A,
    sidePt = homeSide ? homeSpread : -homeSpread;
  const sideConf = Math.abs(gap) >= 1.5 ? 2 : Math.abs(gap) >= 0.75 ? 1 : 0;
  const implied = { home: (L.total + mkt) / 2, away: (L.total - mkt) / 2 };
  const wp = devig(L.ml.away, L.ml.home);

  // Touchdown board.
  const rows = [];
  for (const p of atd) {
    if (/defense|d\/st/i.test(p.name)) continue;
    const st = byName.get(key(p.name)),
      team = st?.team;
    if (!st || (team !== A && team !== H)) continue; // no season line on either roster: priced, not picked
    if (rows.some((r) => r.name === st.name)) continue;
    rows.push({
      name: st.name,
      team,
      pos: st.pos,
      st,
      price: p.best,
      book: p.bestBook,
      lam: -Math.log(1 - impliedProb(p.consensus)),
      out: OUT.has(status(st.name)),
    });
  }
  for (const t of [A, H]) {
    const mine = rows.filter((r) => r.team === t && !r.out);
    const exp = (implied[t === H ? 'home' : 'away'] / PTS_PER_TD) * 0.95; // the rest is defense and returns
    const k = Math.min(1, exp / mine.reduce((q, r) => q + r.lam, 0));
    const T = stats.teams[t] ?? {},
      gp = (T.wins ?? 0) + (T.losses ?? 0) + (T.ties ?? 0) || 1;
    const env = Math.min(
      1.3,
      Math.max(0.75, implied[t === H ? 'home' : 'away'] / ((T.pointsFor ?? 22 * gp) / gp)),
    );
    for (const r of mine) {
      const g = r.st.gamesPlayed || 1;
      r.td = (r.st.rushingTouchdowns ?? 0) + (r.st.receivingTouchdowns ?? 0);
      const own = ((r.td + 1) / (g + 5)) * env; // shrunk toward one score in five games
      r.pm = 1 - Math.exp(-r.lam * k);
      r.est = +(1 - Math.exp(-(MARKET * r.lam * k + (1 - MARKET) * own))).toFixed(3);
      // A big gap over the market usually means a role that shrank since September, not a soft price.
      r.est = +Math.min(r.est, r.pm * 1.12).toFixed(3);
      r.edge = r.est - impliedProb(r.price);
    }
  }
  const live = rows.filter((r) => !r.out).sort((x, y) => y.est - x.est);
  if (live.length < 6) {
    console.log(`${id}: skipped, only ${live.length} matched scorers`);
    continue;
  }
  const use = (r) => {
    const q = r.st,
      g = q.gamesPlayed || 1,
      bits = [`${r.td} touchdown${r.td === 1 ? '' : 's'} in ${g} games`];
    if (q.rushingAttempts >= g * 2)
      bits.push(`${(q.rushingAttempts / g).toFixed(1)} carries a game`);
    if (q.receivingTargets >= g * 1.5)
      bits.push(`${(q.receivingTargets / g).toFixed(1)} targets a game`);
    return bits.join(', ');
  };
  const pick = (r) => {
    const team = r.team === H ? 'home' : 'away',
      ip = impliedProb(r.price),
      d = Math.round((r.est - ip) * 100);
    const st = status(r.name);
    return {
      name: r.name,
      team: r.team,
      pos: r.pos,
      price: r.price,
      implied: +ip.toFixed(3),
      est: r.est,
      why: `${use(r)}. ${r.team} is priced for ${implied[team]} points. Our read is ${pct(r.est)} (fair ${fair(r.est)}) and ${am(r.price)} needs ${pct1(ip)}: ${d >= 1 ? `${d} point${d === 1 ? '' : 's'} better than the price` : d <= -6 ? `${-d} points short, so he is a likely scorer but a poor price` : d <= -1 ? `${-d} point${d === -1 ? '' : 's'} short of the price` : 'about fair'}.${st === 'Questionable' ? ' Listed questionable, so check inactives.' : ''}`,
    };
  };
  const top3 = live.slice(0, 3);
  const value = live
    .slice(3)
    .filter((r) => r.est >= 0.07)
    .sort((x, y) => y.edge - x.edge)
    .slice(0, 3);

  const rec = (t) => {
    const T = stats.teams[t],
      g = T.wins + T.losses + (T.ties || 0);
    return {
      txt: `${T.wins}-${T.losses}${T.ties ? `-${T.ties}` : ''}`,
      pf: (T.pointsFor / g).toFixed(1),
      pa: (T.pointsAgainst / g).toFixed(1),
      last: (info.lastFive ?? []).find((x) => x.team === t)?.games ?? [],
    };
  };
  const seasonLine = (t) => {
    const r = rec(t);
    return `- **${TEAM_NAMES[t]} (${r.txt}):** ${r.pf} points scored and ${r.pa} allowed a game. Last five: ${r.last.join('; ')}.`;
  };
  const usage = (t) => {
    const ps = stats.players.filter((p) => p.team === t && !OUT.has(status(p.name)));
    const top = (f, k) =>
      ps
        .filter((p) => p[f])
        .sort((x, y) => y[f] - x[f])
        .slice(0, k);
    const run = top('rushingAttempts', 2)
      .filter((p) => p.pos !== 'QB')
      .map(
        (p) =>
          `${p.name} ${p.rushingAttempts} carries, ${p.rushingYards} yards, ${p.rushingTouchdowns ?? 0} TD`,
      );
    const rcv = top('receivingTargets', 3).map(
      (p) =>
        `${p.name} ${p.receptions ?? 0} catches on ${p.receivingTargets} targets, ${p.receivingYards ?? 0} yards, ${p.receivingTouchdowns ?? 0} TD`,
    );
    return `- **${t} available usage (season):** ${[...run, ...rcv].join('; ')}.`;
  };
  const injLine = (t) => {
    const l = (injuries.teams[t] ?? []).filter(
      (i) => OUT.has(i.status) || i.status === 'Questionable',
    );
    const f = (st) => l.filter((i) => i.status === st).map((i) => `${i.pos} ${i.name}`);
    return `- **${t}:** ${
      ['Out', 'Doubtful', 'Questionable', 'Injured Reserve']
        .map((st) => [st, f(st)])
        .filter(([, v]) => v.length)
        .map(([st, v]) => `${st}: ${v.slice(0, 12).join(', ')}`)
        .join('. ') || 'nothing listed'
    }.`;
  };
  const skillOut = [A, H].flatMap((t) =>
    (injuries.teams[t] ?? [])
      .filter((i) => ['QB', 'RB', 'WR', 'TE'].includes(i.pos) && OUT.has(i.status))
      .filter((i) => {
        const q = byName.get(normName(i.name));
        return (
          q &&
          ((q.passingAttempts ?? 0) > 80 ||
            (q.rushingAttempts ?? 0) > 60 ||
            (q.receivingTargets ?? 0) > 40)
        );
      })
      .map((i) => `${i.name} (${t} ${i.pos})`),
  );
  const moved = L.ml.openHome != null ? devig(L.ml.openAway, L.ml.openHome).b - wp.b : 0;
  const fav = homeSpread < 0 ? H : A,
    favPt = Math.abs(homeSpread),
    favML = Math.min(L.ml.home, L.ml.away);
  const favP = Math.max(wp.a, wp.b),
    favRB = live.find((r) => r.team === fav) ?? live[0],
    dogTop = live.find((r) => r.team !== fav) ?? live[1];
  const marketWhy = `The projection is ${A} ${projected.away}, ${H} ${projected.home}: the posted number, pulled a quarter of the way toward ESPN's matchup predictor (${pct(pred)} ${H}). ${sideConf ? `That moves the margin ${Math.abs(gap).toFixed(1)} points toward ${sideTeam}, a lean and not a strong play.` : 'The two agree, so there is no side here.'}${skillOut.length ? ` Season numbers include players who are out today: ${skillOut.join(', ')}.` : ''}`;
  const pairP = (p, q) => pct(p * q);
  writeJson(path.join(DIR, `${id}.json`), {
    id,
    espnId: s.espnId,
    kickoff: s.kickoff,
    venue: info.venue ?? '',
    away: { abbr: A, name: TEAM_NAMES[A], short: TEAM_NAMES[A].split(' ').pop() },
    home: { abbr: H, name: TEAM_NAMES[H], short: TEAM_NAMES[H].split(' ').pop() },
    lines: {
      spread: `${fav} -${favPt}`,
      total: L.total,
      ml: { away: L.ml.away, home: L.ml.home },
      winProb: { away: +wp.a.toFixed(3), home: +wp.b.toFixed(3) },
      implied,
    },
    sections: {
      offseason: `**Where both teams stand going into Week ${schedule.week}.**\n${seasonLine(A)}\n${seasonLine(H)}`,
      matchup: `**${A} scores ${rec(A).pf} a game and ${H} allows ${rec(H).pa}. ${H} scores ${rec(H).pf} and ${A} allows ${rec(A).pa}.**\n${usage(A)}\n${usage(H)}`,
      injuries: `**From ESPN's injury feed. Check inactives 90 minutes before kickoff.**\n${injLine(A)}\n${injLine(H)}`,
      oddsNotes: `**${fav} -${favPt}, total ${L.total}, moneyline ${A} ${am(L.ml.away)} / ${H} ${am(L.ml.home)} at DraftKings.**\n- With the margin removed: ${pct1(wp.a)} ${A}, ${pct1(wp.b)} ${H}. ESPN's predictor has ${H} at ${pct1(pred)}.\n- Implied points: ${A} ${implied.away}, ${H} ${implied.home}.${Math.abs(moved) >= 0.05 ? `\n- The moneyline has moved ${Math.round(Math.abs(moved) * 100)} points toward ${moved > 0 ? A : H} since it opened.` : ''}`,
      atdNotes: `**Anytime touchdown prices from DraftKings and FanDuel, pulled ${new Date(odds.fetchedAt).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' })} CT.** The better of the two is shown. Estimates blend the market with its margin removed and each player's season scoring rate.`,
    },
    atdBoard: live
      .slice(0, 20)
      .map((r) => ({
        name: r.name,
        team: r.team,
        price: r.price,
        implied: +impliedProb(r.price).toFixed(3),
      })),
    top3: top3.map(pick),
    value: value.map(pick),
    stacks: [
      {
        legs: [
          `${fav} moneyline (${am(favML)})`,
          `${favRB.name} anytime touchdown (${am(favRB.price)})`,
        ],
        type: 'sgp',
        why: `${fav} wins ${pct(favP)} of the time by the market and ${favRB.name} is its likeliest scorer at ${pct(favRB.est)}. Independent, both land ${pairP(favP, favRB.est)}; a ${fav} win makes the score more likely, so the true number is a bit higher and the book will shade the price for it.`,
      },
      {
        legs: [
          `${dogTop.team} +${favPt}`,
          `${dogTop.name} anytime touchdown (${am(dogTop.price)})`,
        ],
        type: 'contrarian',
        why: `The other script: ${dogTop.team} keeps it close and ${dogTop.name}, its likeliest scorer at ${pct(dogTop.est)}, gets in. Independent, about ${pairP(0.5, dogTop.est)}.`,
      },
    ],
    market: {
      projected,
      side: sideConf ? `${sideTeam} ${sidePt > 0 ? '+' : ''}${sidePt}` : '',
      sideConf,
      total: '',
      totalConf: 0,
      why: marketWhy,
      propLeans: [],
    },
  });
  n++;
  console.log(
    `${id}: ${projected.away}-${projected.home} | ${sideTeam} ${am(sidePt)} c${sideConf} | ${top3.map((r) => `${r.name} ${am(r.price)} ${pct(r.est)}`).join(', ')} | value ${value.map((r) => `${r.name} ${am(r.price)} ${pct1(r.est)} (${(r.edge * 100).toFixed(1)})`).join(', ')} | unmatched ${atd.filter((p) => !/defense|d\/st/i.test(p.name) && p.consensus < 700 && !live.some((r) => normName(r.name) === key(p.name))).map((p) => p.name + ' ' + p.consensus)}`,
  );
}
console.log(`quick-week: ${n} drafts in ${path.relative(ROOT, DIR)}`);
