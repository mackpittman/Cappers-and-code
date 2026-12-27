// Live odds for the Edge Board. Operators only: the caller's own JWT must pass public.is_admin().
//
// POST { action: 'status' }                              key present, credits left (free call)
// POST { action: 'odds', sport, live }                   moneyline and spread, every game in a league
// POST { action: 'props', sport, live, event }           player props for one odds event id
//
// Every paid pull is cached in live_odds_cache, so a second tab or viewer costs nothing. Secrets:
//   ODDS_API_KEY        required
//   LIVE_CREDIT_FLOOR   stop pulling at this balance (default 150), which protects the NFL pipeline
//                       when both use the same key
//   LIVE_ODDS_SECONDS   seconds between live pulls (default 20)
import { createClient } from 'npm:@supabase/supabase-js@2';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const URL_ = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(URL_, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
const KEY = (Deno.env.get('ODDS_API_KEY') ?? '').trim();
const FLOOR = Number(Deno.env.get('LIVE_CREDIT_FLOOR') ?? 150);
const LIVE_MS = Number(Deno.env.get('LIVE_ODDS_SECONDS') ?? 20) * 1000;
const API = 'https://api.the-odds-api.com/v4/sports';
const BOOKS =
  'fanduel,courtside,draftkings,betmgm,williamhill_us,betrivers,fanatics,pinnacle,novig,prophetx'; // ten bill as one region
const SPORTS: Record<string, [string, string]> = {
  nfl: ['americanfootball_nfl', 'player_pass_yds,player_rush_yds,player_reception_yds'],
  cfb: ['americanfootball_ncaaf', ''],
  nba: ['basketball_nba', 'player_points,player_rebounds,player_assists'],
  cbb: ['basketball_ncaab', ''],
  nhl: ['icehockey_nhl', 'player_shots_on_goal'],
  wnba: ['basketball_wnba', 'player_points,player_rebounds,player_assists'],
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

type Hit = { payload: unknown; at: number };
const inflight = new Map<string, Promise<Hit>>();

async function read(key: string): Promise<Hit | null> {
  const { data } = await admin
    .from('live_odds_cache')
    .select('payload, fetched_at')
    .eq('key', key)
    .maybeSingle();
  return data ? { payload: data.payload, at: Date.parse(data.fetched_at) } : null;
}
async function write(key: string, payload: unknown): Promise<Hit> {
  const at = Date.now();
  await admin
    .from('live_odds_cache')
    .upsert({ key, payload, fetched_at: new Date(at).toISOString() });
  return { payload, at };
}
async function call(path: string): Promise<unknown> {
  const r = await fetch(
    `${API}${path}${path.includes('?') ? '&' : '?'}apiKey=${encodeURIComponent(KEY)}`,
    {
      signal: AbortSignal.timeout(8000),
    },
  );
  const left = r.headers.get('x-requests-remaining');
  if (left != null) await write('credits', Number(left));
  if (!r.ok) {
    await r.body?.cancel();
    throw new Error(
      r.status === 401
        ? 'The odds feed refused the key or the credits are used up'
        : `The odds feed answered ${r.status}`,
    ); // never echo the URL, it carries the key
  }
  return r.json();
}
async function credits(): Promise<number | null> {
  const c = await read('credits');
  if (c && Date.now() - c.at < 3600e3) return Number(c.payload);
  await call(''); // listing sports is free and reports the balance
  return Number((await read('credits'))?.payload ?? NaN);
}
async function pull(key: string, ttl: number, path: string): Promise<Hit> {
  const c = await read(key);
  if (c && Date.now() - c.at < ttl) return c;
  const running = inflight.get(key);
  if (running) return running;
  const p = (async () => {
    const left = await credits();
    if (left == null || !(left > FLOOR))
      throw new Error(`Odds paused at ${left} credits. The floor is ${FLOOR}.`);
    return write(key, await call(path));
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const auth = req.headers.get('authorization') ?? '';
  const asCaller = createClient(URL_, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: ok } = await asCaller.rpc('is_admin');
  if (ok !== true) return json({ error: 'Operators only' }, 403);
  if (!KEY) return json({ error: 'The odds key is not set yet', code: 'no_key' }, 503);
  try {
    const b = await req.json().catch(() => ({}));
    if (b.action === 'status') return json({ credits: await credits(), floor: FLOOR });
    if (!Object.hasOwn(SPORTS, String(b.sport))) return json({ error: 'Unknown sport' }, 400);
    const [sport, props] = SPORTS[b.sport];
    const q = `oddsFormat=american&includeLinks=true&bookmakers=${BOOKS}`;
    let hit: Hit;
    if (b.action === 'odds') {
      hit = await pull(
        `odds:${b.sport}`,
        b.live ? LIVE_MS : 300e3,
        `/${sport}/odds?${q}&markets=h2h,spreads`,
      );
    } else if (b.action === 'props') {
      if (!props) return json({ payload: null });
      if (!/^[a-f0-9]{32}$/.test(String(b.event))) return json({ error: 'Bad event' }, 400);
      hit = await pull(
        `props:${b.event}`,
        b.live ? 60e3 : 900e3,
        `/${sport}/events/${b.event}/odds?${q}&markets=${props}`,
      );
    } else return json({ error: 'Unknown action' }, 400);
    return json({
      payload: hit.payload,
      fetched_at: hit.at,
      credits: (await read('credits'))?.payload ?? null,
    });
  } catch (e) {
    return json({ error: (e as Error).message }, 502);
  }
});
