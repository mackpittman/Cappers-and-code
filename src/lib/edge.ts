// Live edge engine: ESPN game state plus de-vigged sportsbook prices in, ranked bets out.
// Pure functions, no network and no imports, so scripts/edge.test.mjs can run it directly.
// Every threshold is a starting value, not a fitted one. Retune from live_picks after 200+ graded bets.
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export const CFG = {
  minEdge: 0.02, // smallest blended EV that can fire
  maxEdge: 0.12, // a bigger "edge" is nearly always a stale or suspended price
  modelWeight: 0.5, // Consensus Engine starting weight: 50 market, 50 model
  maxGap: 0.1, // market and model further apart than this: hold
  liveStale: 75,
  preStale: 900, // seconds
  kelly: 0.25,
  maxUnits: 1.5, // 1 unit = 1% of bankroll
  minBooks: 3,
};
// sd = standard deviation of final margin versus the pregame spread. Starting values, retune from the ledger.
export const SPORT: Record<string, Any> = {
  nfl: { sd: 13.0, periods: 4, len: 900, ot: 600, keys: [3, 7] },
  cfb: { sd: 16.0, periods: 4, len: 900, ot: 0, keys: [3, 7] },
  nba: { sd: 12.5, periods: 4, len: 720, ot: 300, keys: [] },
  wnba: { sd: 11.5, periods: 4, len: 600, ot: 300, keys: [] },
  cbb: { sd: 10.8, periods: 2, len: 1200, ot: 300, keys: [] },
  nhl: { goals: true, periods: 3, len: 1200, ot: 300, keys: [] },
};
const SHARP: Record<string, number> = { pinnacle: 3, novig: 2, prophetx: 2, circasports: 2 };

export const clamp = (x: number, a: number, b: number) => Math.min(b, Math.max(a, x));
export const dec = (a: number) => (a > 0 ? 1 + a / 100 : 1 + 100 / -a);
export const american = (p: number) =>
  p >= 0.5 ? Math.round((-100 * p) / (1 - p)) : Math.round((100 * (1 - p)) / p);
const logit = (p: number) => Math.log(p / (1 - p)),
  expit = (x: number) => 1 / (1 + Math.exp(-x));
export function cdf(z: number) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804 * Math.exp((-z * z) / 2);
  const p =
    d *
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z > 0 ? 1 - p : p;
}
export function inv(p: number) {
  let a = -8,
    b = 8;
  for (let i = 0; i < 60; i++) {
    const m = (a + b) / 2;
    cdf(m) < p ? (a = m) : (b = m);
  }
  return (a + b) / 2;
}

/* Remove the vig from a two way price with the power method, which does not overrate longshots. */
export function devig(a: number, b: number) {
  const x = 1 / dec(a),
    y = 1 / dec(b);
  if (x + y <= 1) return x / (x + y);
  let lo = 1,
    hi = 5;
  for (let i = 0; i < 50; i++) {
    const k = (lo + hi) / 2;
    x ** k + y ** k > 1 ? (lo = k) : (hi = k);
  }
  return x ** lo;
}

export function timeLeft(sport: string, period: number, clock: number, state: string) {
  const s = SPORT[sport];
  if (state === 'pre') return 1;
  if (state === 'post') return 0;
  const reg = s.periods * s.len;
  if (period > s.periods) return clock / reg;
  return clamp(((s.periods - period) * s.len + clock) / reg, 0, 1);
}

const pois = (l: number, n: number) => {
  const o = [Math.exp(-l)];
  for (let i = 1; i <= n; i++) o[i] = (o[i - 1] * l) / i;
  return o;
};
export function goalDist(h: number, a: number): Any {
  // distribution of remaining goal difference
  const H = pois(h, 12),
    A = pois(a, 12),
    o: Any = {};
  H.forEach((x, i) =>
    A.forEach((y, j) => {
      o[i - j] = (o[i - j] || 0) + x * y;
    }),
  );
  return o;
}
export function goalWin(h: number, a: number, lead: number) {
  const d = goalDist(h, a);
  let w = 0,
    t = 0;
  for (const k in d) {
    const m = +k + lead;
    if (m > 0) w += d[k];
    else if (m === 0) t += d[k];
  }
  return w + t * (0.5 + (0.25 * (h - a)) / Math.max(h + a, 0.01));
}

/* Model: score, time left, pregame line, then pulled halfway to ESPN's win probability when there is one. */
export function model(sport: string, g: Any): Any {
  const s = SPORT[sport],
    t = timeLeft(sport, g.period, g.clock, g.state),
    m = g.home.score - g.away.score;
  if (g.state === 'post') return null;
  if (g.state === 'pre') {
    // the pregame line IS the market, so only ESPN's own projection counts as a model
    if (g.espnWP == null) return null;
    const p = clamp(g.espnWP, 0.02, 0.98);
    return s.goals
      ? { ml: p, cover: null, t, src: 'ESPN projection' }
      : { ml: p, cover: normCover(s.sd * inv(p), s.sd), t, src: 'ESPN projection' };
  }
  if (g.preSpread == null && g.preHomeProb == null && g.espnWP == null) return null;
  const hasWP = g.espnWP != null,
    wp = hasWP ? clamp(g.espnWP, 0.005, 0.995) : null;
  if (s.goals) {
    const tot = g.preTotal || 6.1;
    let lo = -4,
      hi = 4;
    const target = g.preHomeProb || 0.53;
    for (let i = 0; i < 40; i++) {
      const d = (lo + hi) / 2;
      goalWin((tot + d) / 2, (tot - d) / 2, 0) < target ? (lo = d) : (hi = d);
    }
    const h = ((tot + lo) / 2) * t,
      a = ((tot - lo) / 2) * t,
      own = clamp(goalWin(h, a, m), 0.005, 0.995);
    return {
      ml: hasWP ? (own + wp!) / 2 : own,
      cover: null,
      t,
      src: hasWP ? 'score, clock + ESPN' : 'score + clock',
    };
  }
  const sd = Math.max(s.sd * Math.sqrt(t), 0.8),
    mu0 = m + -(g.preSpread || 0) * t;
  const own = clamp(cdf(mu0 / sd), 0.005, 0.995),
    ml = hasWP ? (own + wp!) / 2 : own;
  return {
    ml,
    cover: normCover(sd * inv(ml), sd),
    t,
    src: hasWP ? 'score, clock + ESPN' : 'score + clock',
  };
}
// chance the home side covers `pt`, ignoring pushes
const normCover = (mu: number, sd: number) => (pt: number) => {
  if (!Number.isInteger(pt)) return cdf((mu + pt) / sd);
  const w = cdf((mu + pt - 0.5) / sd),
    l = 1 - cdf((mu + pt + 0.5) / sd);
  return w / (w + l);
};

/* Fair probability from every book except the one you are betting into. */
export function consensus(rows: Any[]): Any {
  if (!rows.length) return null;
  let w = 0,
    x = 0;
  rows.forEach((r) => {
    const k = SHARP[r.book] || 1;
    w += k;
    x += k * logit(clamp(r.p, 0.005, 0.995));
  });
  const c = x / w,
    sp = Math.sqrt(
      rows.reduce(
        (a: number, r: Any) => a + (expit(logit(clamp(r.p, 0.005, 0.995))) - expit(c)) ** 2,
        0,
      ) / rows.length,
    );
  return { p: expit(c), n: rows.length, spread: sp, sharp: rows.some((r) => SHARP[r.book]) };
}

/* books: [{key,title,markets:[{key:'h2h'|'spreads'|prop, updated:ms, outcomes:[{side:'home'|'away'|'Over'|'Under', player, price, point, link}]}]}] */
export function analyze(input: Any): Any {
  const { sport, game: g, books, target, now } = input,
    cfg = { ...CFG, ...(input.cfg || {}) };
  const t0 = Date.now();
  const live = g.state === 'in',
    staleMax = live ? cfg.liveStale : cfg.preStale;
  const mod = model(sport, g),
    out: Any[] = [];
  if (g.state !== 'post') {
    const pairs: Any = {}; // group by market, player and line, always seen from the first side
    for (const b of books)
      for (const m of b.markets) {
        const by: Any = {};
        for (const o of m.outcomes) {
          const id =
            m.key +
            '|' +
            (o.player || '') +
            '|' +
            (m.key === 'spreads' ? (o.side === 'home' ? o.point : -o.point) : (o.point ?? ''));
          (by[id] ||= {})[o.side] = o;
        }
        for (const id in by) {
          const A = by[id].home || by[id].Over,
            B = by[id].away || by[id].Under;
          if (!A || !B) continue; // one sided quote cannot be de-vigged
          (pairs[id] ||= []).push({
            book: b.key,
            title: b.title,
            A,
            B,
            p: devig(A.price, B.price),
            updated: m.updated,
            market: m.key,
          });
        }
      }
    for (const id in pairs) {
      const mine = pairs[id].find((r: Any) => r.book === target);
      if (!mine) continue;
      const [mkey, player] = id.split('|'),
        line = mkey === 'h2h' ? null : mine.A.point;
      const fresh = (r: Any) => (now - r.updated) / 1000 <= staleMax;
      const con = consensus(pairs[id].filter((r: Any) => r.book !== target && fresh(r)));
      let mp = null;
      if (mod && mkey === 'h2h') mp = mod.ml;
      if (mod && mkey === 'spreads' && mod.cover) mp = mod.cover(line);
      const prop = !['h2h', 'spreads'].includes(mkey);
      for (const side of ['A', 'B']) {
        const o = mine[side],
          d = dec(o.price),
          flip = (p: Any) => (p == null ? null : side === 'A' ? p : 1 - p);
        const pm = con ? flip(con.p) : null,
          pd = flip(mp);
        const w = pm == null || pd == null ? 0 : cfg.modelWeight;
        const p =
          pm == null
            ? null
            : w
              ? expit((1 - w) * logit(pm) + w * logit(clamp(pd, 0.005, 0.995)))
              : pm;
        const ev = (q: Any) => (q == null ? null : q * d - 1);
        const age = (now - mine.updated) / 1000;
        const bet: Any = {
          id: id + '|' + o.side,
          market: mkey,
          prop,
          side: o.side,
          player: player || null,
          point: o.point ?? null,
          price: o.price,
          link: o.link || null,
          be: 1 / d,
          pMarket: pm,
          pModel: pd,
          p,
          evMarket: ev(pm),
          evModel: ev(pd),
          ev: ev(p),
          books: con ? con.n : 0,
          disagree: con ? con.spread : null,
          sharp: con ? con.sharp : false,
          fair: p ? american(p) : null,
          age,
          holds: [],
          pace: null,
        };
        bet.label = prop
          ? `${player} ${o.side} ${o.point}`
          : g[o.side].abbr +
            (mkey === 'h2h'
              ? ' ML'
              : ' ' + (o.point > 0 ? '+' : '') + (o.point === 0 ? 'PK' : o.point));
        if (prop && live && mod !== undefined) bet.pace = pace(sport, g, mkey, player, o);
        const H = bet.holds;
        if (age > staleMax) H.push(`Price is ${Math.round(age)}s old`);
        if (live && g.scoreAt && mine.updated < g.scoreAt) H.push('Score changed after this price');
        if (g.feedAge > 45 && live) H.push('ESPN feed is behind');
        if (bet.books < cfg.minBooks)
          H.push(`Only ${bet.books} other book${bet.books === 1 ? '' : 's'} to compare`);
        if (bet.evMarket > cfg.maxEdge) H.push('Too good to be true, likely a dead line');
        if (pm != null && pd != null && Math.abs(pm - pd) > cfg.maxGap)
          H.push('Market and model disagree');
        if (bet.pace && bet.pace.against) H.push('Player pace points the other way');
        if (live && timeLeft(sport, g.period, g.clock, g.state) < 0.02)
          H.push('Last minute, prices move faster than the feed');
        // tier 1: market and model each show value on their own. tier 2: market only.
        const worth = p != null && bet.ev >= cfg.minEdge && bet.evMarket > 0;
        bet.tier = !worth
          ? 0
          : pd != null && bet.evModel > 0 && !prop
            ? 1
            : pd != null && bet.evModel <= 0
              ? 0
              : 2;
        bet.status = !bet.tier ? 'pass' : H.length ? 'hold' : 'fire';
        const pc = pd == null ? pm : Math.min(pm, pd),
          k = pc ? (pc * d - 1) / (d - 1) : 0; // size off the more cautious number
        bet.units = bet.tier
          ? clamp(
              Math.round(k * cfg.kelly * 100 * (bet.tier === 2 ? 0.5 : 1) * 4) / 4,
              0.25,
              cfg.maxUnits,
            )
          : 0;
        out.push(bet);
      }
    }
  }
  const rank: Any = { fire: 0, hold: 1, pass: 2 };
  out.sort((a, b) => rank[a.status] - rank[b.status] || (b.ev ?? -9) - (a.ev ?? -9));
  const mk = out.find((b) => b.market === 'h2h' && b.side === 'home');
  return {
    bets: out,
    model: mod && { ml: mod.ml, t: mod.t, src: mod.src },
    marketHome: mk ? mk.pMarket : null,
    targetHome: mk ? mk.be : null,
    ms: Date.now() - t0,
  };
}

export const PROP: Record<string, string[]> = {
  player_points: ['points'],
  player_rebounds: ['rebounds'],
  player_assists: ['assists'],
  player_threes: ['threePointFieldGoalsMade'],
  player_pass_yds: ['passingYards'],
  player_rush_yds: ['rushingYards'],
  player_reception_yds: ['receivingYards'],
  player_receptions: ['receptions'],
  player_shots_on_goal: ['shotsTotal', 'shots'],
};
export const norm = (s: string) =>
  (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, '')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
/* Straight line pace. A warning light only: it never creates a bet. */
export function pace(sport: string, g: Any, mkey: string, player: string, o: Any): Any {
  const pl = (g.players || {})[norm(player)],
    keys = PROP[mkey];
  if (!pl || !keys) return null;
  const k = keys.find((x) => pl[x] != null);
  if (!k) return null;
  const have = pl[k],
    done = 1 - timeLeft(sport, g.period, g.clock, g.state);
  if (done < 0.25) return { have, proj: null };
  const proj = have / done;
  return { have, proj, against: o.side === 'Over' ? proj < o.point * 0.85 : proj > o.point * 1.15 };
}

export function grade(bet: Any, g: Any): Any {
  // 'W' | 'L' | 'P' | null
  if (bet.prop) {
    const pl = (g.players || {})[norm(bet.player)],
      k = pl && (PROP[bet.market] || []).find((x: string) => pl[x] != null);
    if (!k) return null;
    const d = pl[k] - bet.point;
    return d === 0 ? 'P' : d > 0 === (bet.side === 'Over') ? 'W' : 'L';
  }
  const m = bet.side === 'home' ? g.home.score - g.away.score : g.away.score - g.home.score,
    d = m + (bet.market === 'spreads' ? bet.point : 0);
  return d === 0 ? 'P' : d > 0 ? 'W' : 'L';
}

/* ---------- ESPN shapes ---------- */
export const LEAGUES: Record<string, { name: string; espn: string; extra: string; icon: string }> =
  {
    nfl: { name: 'NFL', espn: 'football/nfl', extra: '', icon: '🏈' },
    cfb: {
      name: 'CFB',
      espn: 'football/college-football',
      extra: '&groups=80&limit=200',
      icon: '🏈',
    },
    nba: { name: 'NBA', espn: 'basketball/nba', extra: '', icon: '🏀' },
    cbb: {
      name: 'CBB',
      espn: 'basketball/mens-college-basketball',
      extra: '&groups=50&limit=400',
      icon: '🏀',
    },
    nhl: { name: 'NHL', espn: 'hockey/nhl', extra: '', icon: '🏒' },
    wnba: { name: 'WNBA', espn: 'basketball/wnba', extra: '', icon: '🏀' },
  };
const num = (x: Any): number | null => {
  const n = parseFloat(x);
  return Number.isFinite(n) ? n : null;
};
const side = (c: Any, ha: string) => {
  const x = c.competitors.find((y: Any) => y.homeAway === ha),
    t = x.team;
  return {
    id: x.id,
    name: t.displayName,
    abbr: t.abbreviation || t.shortDisplayName || t.displayName,
    score: +x.score || 0,
    record: x.records?.[0]?.summary || '',
  };
};
const clockOf = (st: Any): number => {
  if (typeof st.clock === 'number') return st.clock;
  const p = String(st.displayClock || '0')
    .split(':')
    .map(Number);
  return p.length > 1 ? p[0] * 60 + p[1] : p[0] || 0;
};
export function slimEvent(e: Any): Any {
  const c = e.competitions[0],
    st = e.status || c.status;
  return {
    id: e.id,
    date: e.date,
    state: st.type.state,
    detail: st.type.shortDetail,
    void: /POSTPONED|CANCELED/.test(st.type.name),
    period: st.period || 0,
    clock: clockOf(st),
    home: side(c, 'home'),
    away: side(c, 'away'),
  };
}
/** Folds an ESPN summary into the slim game. `memo` holds the pregame line and the last score change between polls. */
export function addSummary(sport: string, g: Any, j: Any, memo: Any, now: number): Any {
  const sc = g.away.score + '-' + g.home.score;
  if (memo.score != null && memo.score !== sc) memo.scoreAt = now;
  memo.score = sc;
  const pc = (j?.pickcenter || [])[0];
  if (pc && (g.state === 'pre' || !memo.pre)) {
    const h = pc.homeTeamOdds?.moneyLine,
      a = pc.awayTeamOdds?.moneyLine;
    memo.pre = {
      spread: num(pc.spread),
      total: num(pc.overUnder),
      home: h && a ? devig(h, a) : null,
    };
  }
  const wp = j?.winprobability || [],
    last = wp[wp.length - 1],
    proj = num(j?.predictor?.homeTeam?.gameProjection);
  const players: Any = {},
    plays: Any = {},
    T: Any = {};
  for (const p of [
    ...(j?.plays || []),
    ...(j?.drives?.previous || []).flatMap((d: Any) => d.plays || []),
    ...(j?.drives?.current?.plays || []),
  ])
    plays[p.id] = p;
  const step = Math.ceil(wp.length / 160) || 1,
    done = 1 - timeLeft(sport, g.period, g.clock, g.state);
  const wpLine = wp
    .filter((_: Any, i: number) => i % step === 0 || i === wp.length - 1)
    .map((w: Any, i: number, arr: Any[]) => {
      const p = plays[w.playId];
      return [
        p?.period?.number
          ? 1 -
            timeLeft(sport, p.period.number, clockOf({ displayClock: p.clock?.displayValue }), 'in')
          : (i / arr.length) * done,
        w.homeWinPercentage,
      ];
    });
  for (const t of j?.boxscore?.players || [])
    for (const s of t.statistics || [])
      for (const a of s.athletes || []) {
        const o = (players[norm(a.athlete.displayName)] ||= {});
        (s.keys || []).forEach((k: string, i: number) => {
          const v = String(a.stats?.[i] ?? ''),
            ks = k.split(/[-/]/),
            vs = v.split(/[-/]/);
          if (ks.length === 2 && vs.length === 2) {
            o[ks[0]] = num(vs[0]);
            o[ks[1]] = num(vs[1]);
          } else if (num(v) != null) o[k] = num(v);
        });
      }
  for (const t of j?.boxscore?.teams || [])
    T[t.team.id === g.home.id ? 'home' : 'away'] = t.statistics || [];
  const stats = (T.home || [])
    .map((h: Any) => {
      const a = (T.away || []).find((x: Any) => x.name === h.name);
      return a && h.displayValue != null
        ? {
            label: h.label || h.abbreviation || h.name,
            home: String(h.displayValue),
            away: String(a.displayValue),
          }
        : null;
    })
    .filter(Boolean);
  const leaders: Any[] = [];
  for (const l of j?.leaders || [])
    for (const c of (l.leaders || []).slice(0, 3)) {
      const x = c.leaders?.[0];
      if (x)
        leaders.push({
          side: l.team?.id === g.home.id ? 'home' : 'away',
          cat: c.displayName,
          name: x.athlete?.shortName || x.athlete?.displayName,
          val: x.displayValue,
        });
    }
  return {
    ...g,
    espnWP:
      g.state === 'pre' ? (proj != null ? proj / 100 : null) : last ? last.homeWinPercentage : null,
    preSpread: memo.pre?.spread ?? null,
    preTotal: memo.pre?.total ?? null,
    preHomeProb: memo.pre?.home ?? null,
    scoreAt: memo.scoreAt ?? null,
    feedAge: 0,
    wpLine,
    players,
    stats,
    leaders,
  };
}

/* ---------- Odds API shapes ---------- */
const words = (s: string) =>
  new Set(
    norm(s)
      .replace(/los angeles/g, 'la')
      .split(' '),
  );
const like = (a: string, b: string) => {
  const A = words(a),
    B = words(b);
  let n = 0;
  A.forEach((x) => B.has(x) && n++);
  return n / Math.max(A.size, B.size);
};
/** Which odds event is this ESPN game, and which of its names is the home side. Handles neutral-site swaps. */
export function matchEvent(list: Any[], g: Any): Any {
  let best: Any = null;
  for (const ev of list || []) {
    if (Math.abs(+new Date(ev.commence_time) - +new Date(g.date)) > 6 * 3600e3) continue;
    const s = Math.min(like(ev.home_team, g.home.name), like(ev.away_team, g.away.name)),
      f = Math.min(like(ev.home_team, g.away.name), like(ev.away_team, g.home.name)),
      v = Math.max(s, f);
    if (v >= 0.5 && (!best || v > best.v))
      best = {
        v,
        ev,
        home: s >= f ? ev.home_team : ev.away_team,
        away: s >= f ? ev.away_team : ev.home_team,
      };
  }
  return best;
}
export function normBooks(ev: Any, m: Any): Any[] {
  return (ev?.bookmakers || []).map((b: Any) => ({
    key: b.key,
    title: b.title,
    markets: b.markets.map((k: Any) => ({
      key: k.key,
      updated: Date.parse(k.last_update || b.last_update),
      outcomes: k.outcomes.map((o: Any) => ({
        side: o.name === m.home ? 'home' : o.name === m.away ? 'away' : o.name,
        player: o.description || '',
        price: o.price,
        point: o.point,
        link: [o.link, k.link, b.link].find((x) => /^https:\/\//.test(x || '')) || null,
      })),
    })),
  }));
}
