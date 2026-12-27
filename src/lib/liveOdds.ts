// Prices for the Edge Board. Uses the odds key saved on this device in Settings when there is one,
// the way the manual props pull already does; otherwise asks the live-odds function, which holds
// its own key. Both paths cache, so the 5 second screen refresh never means a paid pull each time.
import { supabase } from './supabase';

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
/** Leaves this much of the balance for the NFL pipeline, which shares the key. */
export const FLOOR = 150;
/** If the browser cannot read the balance, stop after this many credits per session instead. */
const BLIND_CAP = 60;

export type OddsAsk = {
  action: 'odds' | 'props';
  sport: string;
  live: boolean;
  event?: string;
};
export type OddsAnswer = { payload: any; credits: number | null };

const cache = new Map<string, { at: number; payload: any }>();
let left: number | null = null;
let checkedFor = '';
let spent = 0;

async function call(path: string, key: string) {
  const r = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}apiKey=${key}`);
  const v = r.headers.get('x-requests-remaining');
  if (v != null) left = Number(v);
  if (r.status === 401)
    throw new Error('The odds feed refused your key, or its credits are used up.');
  if (!r.ok) throw new Error(`The odds feed answered ${r.status}.`);
  return r.json();
}

export async function liveOdds(ask: OddsAsk, deviceKey: string): Promise<OddsAnswer> {
  const key = deviceKey.trim();
  if (!key) {
    const { data, error } = await supabase.functions.invoke('live-odds', { body: ask });
    if (error) {
      const b = await error.context?.json?.().catch(() => null);
      throw new Error(
        b?.code === 'no_key'
          ? 'No odds key yet. Save yours in Settings and prices turn on.'
          : (b?.error ?? error.message),
      );
    }
    return data as OddsAnswer;
  }
  const [sport, props] = SPORTS[ask.sport];
  if (ask.action === 'props' && !props) return { payload: null, credits: left };
  const id = `${key}:${ask.action}:${ask.event ?? ask.sport}`;
  const ttl = ask.action === 'odds' ? (ask.live ? 20e3 : 300e3) : ask.live ? 60e3 : 900e3;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < ttl) return { payload: hit.payload, credits: left };
  if (checkedFor !== key) {
    left = null;
    spent = 0;
    await call('', key); // listing sports is free and reports the balance
    checkedFor = key;
  }
  if (left != null && left <= FLOOR)
    throw new Error(
      `Odds paused at ${left} credits. The last ${FLOOR} are kept for the NFL board.`,
    );
  if (left == null && spent >= BLIND_CAP)
    throw new Error(`Odds paused after ${spent} credits this session. Reload to continue.`);
  const q = `oddsFormat=american&includeLinks=true&bookmakers=${BOOKS}`;
  const payload = await call(
    ask.action === 'odds'
      ? `/${sport}/odds?${q}&markets=h2h,spreads`
      : `/${sport}/events/${ask.event}/odds?${q}&markets=${props}`,
    key,
  );
  spent += ask.action === 'odds' ? 2 : props.split(',').length;
  cache.set(id, { at: Date.now(), payload });
  return { payload, credits: left };
}
