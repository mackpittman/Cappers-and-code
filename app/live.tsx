// Live Edge Board, operators only. ESPN's game state (free, read by this browser) beside sportsbook
// prices (paid, through the live-odds function), with positive value bets ranked by lib/edge.ts.
// Nothing here is secret on its own: the odds and the pick log are both gated on the server.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { router } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Body, Card, H2, Label, Pill } from '@/components/ui';
import { liveOdds } from '@/lib/liveOdds';
import { useBoard } from '@/lib/store';
import { supabase } from '@/lib/supabase';
import {
  addSummary,
  analyze,
  dec,
  grade,
  LEAGUES,
  matchEvent,
  normBooks,
  slimEvent,
} from '@/lib/edge';
import { fonts, palette as t, radius, space, type } from '@/theme';

type Any = any;
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports/';
const BOOKS: Array<[string, string]> = [
  ['fanduel', 'FanDuel'],
  ['courtside', 'Courtside'],
  ['draftkings', 'DraftKings'],
];
const am = (n: number) => (n > 0 ? `+${n}` : `${n}`);
const pc = (x: number | null | undefined, d = 0) => (x == null ? '–' : `${(x * 100).toFixed(d)}%`);
const sg = (x: number | null | undefined) =>
  x == null ? '–' : `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;

async function getJson(url: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`ESPN answered ${r.status}`);
  return r.json();
}
const board = (s: string) =>
  getJson(`${ESPN}${LEAGUES[s].espn}/scoreboard?limit=400${LEAGUES[s].extra}`);
const summary = (s: string, id: string) => getJson(`${ESPN}${LEAGUES[s].espn}/summary?event=${id}`);

/* ---------- pick log ---------- */
const later = new Set<string>();
async function logPicks(sport: string, g: Any, book: string, bets: Any[], seen: Map<string, Any>) {
  for (const b of bets) {
    const key = [g.id, book, b.market, b.player || '', b.side].join('|');
    const mine = seen.get(key);
    if (mine && mine.point === b.point && !later.has(key) && b.pMarket != null) {
      const age = Date.now() - mine.at;
      if (age > 60000 && age < 600000) {
        later.add(key);
        await supabase
          .from('live_picks')
          .update({ later_p: b.pMarket })
          .eq('key', key)
          .is('later_p', null);
      }
    }
    if (b.status !== 'fire' || mine) continue;
    seen.set(key, { at: Date.now(), point: b.point });
    const { error } = await supabase.from('live_picks').upsert(
      {
        key,
        sport,
        gid: g.id,
        game: `${g.away.abbr} @ ${g.home.abbr}`,
        clock: g.detail,
        book,
        label: b.label,
        market: b.market,
        prop: b.prop,
        side: b.side,
        player: b.player,
        point: b.point,
        price: b.price,
        p: b.p,
        ev: b.ev,
        tier: b.tier,
        units: b.units,
      },
      { onConflict: 'key', ignoreDuplicates: true },
    );
    if (error) {
      seen.delete(key);
      throw new Error(`Pick log: ${error.message}`);
    }
  }
}
async function settleOpen() {
  const { data } = await supabase
    .from('live_picks')
    .select('*')
    .is('result', null)
    .gt('created_at', new Date(Date.now() - 10 * 864e5).toISOString())
    .limit(200);
  const games = new Map<string, Any>();
  for (const x of data ?? []) {
    if (!games.has(x.gid)) {
      if (games.size >= 12) continue;
      try {
        const j = await summary(x.sport, x.gid);
        const c = j.header.competitions[0];
        const g = slimEvent({ id: x.gid, date: c.date, competitions: [c], status: c.status });
        games.set(x.gid, addSummary(x.sport, g, j, {}, Date.now()));
      } catch {
        games.set(x.gid, null);
      }
    }
    const g = games.get(x.gid);
    if (!g || (g.state !== 'post' && !g.void)) continue;
    const r = g.void ? 'P' : grade({ ...x, point: x.point == null ? null : Number(x.point) }, g);
    if (r) await supabase.from('live_picks').update({ result: r }).eq('key', x.key);
  }
}

/* ---------- small parts ---------- */
function Chip({
  on,
  label,
  sub,
  onPress,
}: {
  on?: boolean;
  label: string;
  sub?: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!on }}
      style={{
        minHeight: 44,
        justifyContent: 'center',
        paddingHorizontal: 12,
        borderRadius: radius.sm,
        borderWidth: 1,
        borderColor: on ? t.green : t.line,
        backgroundColor: on ? t.greenSoft : t.surface2,
      }}
    >
      <Text style={[type.bodyBold, { color: on ? t.green : t.ink2, fontSize: 14 }]}>{label}</Text>
      {!!sub && <Text style={[type.small, { color: t.mute }]}>{sub}</Text>}
    </Pressable>
  );
}
const row = { flexDirection: 'row' as const, gap: space.sm, flexWrap: 'wrap' as const };

/** ESPN's win probability against the market's, home side up. Web only: the app ships as a web app. */
function Chart({ g, mkt }: { g: Any; mkt: number[][] }) {
  const [w, setW] = useState(0);
  const H = 190,
    R = 86,
    L = 4;
  const x = (v: number) => L + v * (w - L - R),
    y = (v: number) => 20 + (1 - v) * (H - 42);
  const path = (a: number[][]) =>
    a.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)} ${y(p[1]).toFixed(1)}`).join('');
  const wp: number[][] = g.wpLine ?? [];
  const e = wp[wp.length - 1],
    m = mkt[mkt.length - 1];
  let ye = e ? y(e[1]) : 0,
    ym = m ? y(m[1]) : 0;
  if (e && m && Math.abs(ye - ym) < 17) {
    const mid = (ye + ym) / 2,
      up = ye <= ym ? -1 : 1;
    ye = mid + up * 9;
    ym = mid - up * 9;
  }
  const el = React.createElement as Any;
  const txt = (k: string, px: number, py: number, fill: string, s: string) =>
    el('text', { key: k, x: px, y: py, fill, fontSize: 13, fontFamily: fonts.dataBold }, s);
  if (Platform.OS !== 'web' || (!e && !m)) return null;
  return (
    <View
      onLayout={(ev) => setW(ev.nativeEvent.layout.width)}
      style={{ height: H, marginTop: space.sm }}
    >
      {w > 0 &&
        el(
          'svg',
          {
            width: w,
            height: H,
            role: 'img',
            'aria-label': 'Home win probability, ESPN against the market',
          },
          [
            el('line', {
              key: 'mid',
              x1: L,
              x2: w - R,
              y1: y(0.5),
              y2: y(0.5),
              stroke: t.mute,
              strokeDasharray: '3 5',
              opacity: 0.5,
            }),
            txt('h', L, 13, t.mute, `${g.home.abbr} win`),
            txt('a', L, H - 4, t.mute, `${g.away.abbr} win`),
            el('path', { key: 'e', d: path(wp), fill: 'none', stroke: t.ink, strokeWidth: 2 }),
            el('path', { key: 'm', d: path(mkt), fill: 'none', stroke: t.green, strokeWidth: 2.5 }),
            e && el('circle', { key: 'ec', cx: x(e[0]), cy: y(e[1]), r: 4, fill: t.ink }),
            m && el('circle', { key: 'mc', cx: x(m[0]), cy: y(m[1]), r: 4, fill: t.green }),
            e && txt('et', x(e[0]) + 8, ye + 5, t.ink, `ESPN ${pc(e[1])}`),
            m && txt('mt', x(m[0]) + 8, ym + 5, t.green, `MKT ${pc(m[1])}`),
          ],
        )}
    </View>
  );
}
function Bet({ b }: { b: Any }) {
  const fire = b.status === 'fire';
  const v = [b.be, b.pMarket, b.pModel].filter((z: Any) => z != null) as number[];
  const lo = Math.max(0, Math.min(...v) - 0.05),
    hi = Math.min(1, Math.max(...v) + 0.05);
  const at = (p: number) => `${((p - lo) / (hi - lo)) * 100}%` as `${number}%`;
  const dot = (p: number, c: string) => (
    <View
      style={{
        position: 'absolute',
        left: at(p),
        top: 5,
        marginLeft: -7,
        width: 14,
        height: 14,
        borderRadius: 7,
        backgroundColor: c,
        borderWidth: 2,
        borderColor: t.bg,
      }}
    />
  );
  return (
    <Card accent={fire ? 'green' : undefined} style={{ flexGrow: 1, flexBasis: 290 }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: space.sm }}>
        <Text style={[type.h2, { color: t.ink, flex: 1 }]}>{b.label}</Text>
        <Text style={[type.h2, { color: t.ink }]}>{am(b.price)}</Text>
      </View>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: 4,
        }}
      >
        <Text style={[type.h1, { color: fire ? t.green : t.ink2 }]}>{sg(b.ev)}</Text>
        <Pill
          text={fire ? `${b.units}u · tier ${b.tier}` : 'hold'}
          tone={fire ? 'accent' : 'neutral'}
        />
      </View>
      <View style={{ height: 24, marginVertical: 6 }}>
        <View
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: 10,
            height: 4,
            borderRadius: 2,
            backgroundColor: t.barBg,
          }}
        />
        <View
          style={{
            position: 'absolute',
            left: at(b.be),
            top: 0,
            width: 2,
            height: 24,
            backgroundColor: t.mute,
          }}
        />
        {b.pModel != null && dot(b.pModel, t.ink)}
        {b.pMarket != null && dot(b.pMarket, t.green)}
      </View>
      <Body small muted>
        Hits {pc(b.p, 1)}, needs {pc(b.be, 1)}. Fair price {am(b.fair)} from {b.books} other books
        {b.sharp ? ', sharp included' : ''}.
        {b.pace
          ? ` Has ${b.pace.have}${b.pace.proj ? `, on pace for ${b.pace.proj.toFixed(0)}` : ''}.`
          : ''}
      </Body>
      {b.holds.length > 0 && (
        <Text style={[type.small, { color: t.ink, marginTop: 4 }]}>{b.holds.join('. ')}.</Text>
      )}
      {fire && b.link && (
        <Pressable
          onPress={() => Linking.openURL(b.link)}
          accessibilityRole="link"
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          <Text style={[type.bodyBold, { color: t.green }]}>Open at your book ↗</Text>
        </Pressable>
      )}
    </Card>
  );
}
const cell = (flex: number, right = true) => ({
  flex,
  textAlign: (right ? 'right' : 'left') as 'right' | 'left',
});
function Books({
  g,
  books,
  target,
  now,
  live,
}: {
  g: Any;
  books: Any[];
  target: string;
  now: number;
  live: boolean;
}) {
  const rows = books
    .map((b) => {
      const f = (k: string) => b.markets.find((m: Any) => m.key === k);
      const o = (m: Any, s: string) => m?.outcomes.find((q: Any) => q.side === s);
      const h = f('h2h');
      return {
        b,
        a: o(h, 'away'),
        h: o(h, 'home'),
        s: o(f('spreads'), 'home'),
        age: h ? (now - h.updated) / 1000 : null,
      };
    })
    .sort((p, q) => Number(q.b.key === target) - Number(p.b.key === target));
  const bestA = Math.max(...rows.map((r) => r.a?.price ?? -1e9)),
    bestH = Math.max(...rows.map((r) => r.h?.price ?? -1e9));
  const line = (k: string, c: Array<[string, string]>, dim = false, mine = false) => (
    <View
      key={k}
      style={{
        flexDirection: 'row',
        gap: 6,
        paddingVertical: 9,
        borderBottomWidth: 1,
        borderBottomColor: t.line,
        opacity: dim ? 0.45 : 1,
        backgroundColor: mine ? t.surface2 : undefined,
      }}
    >
      {c.map(([s, col], i) => (
        <Text
          key={i}
          style={[
            type.mono,
            cell([1.3, 0.8, 0.8, 1.2, 0.6][i], i > 0),
            { color: col, fontSize: 13 },
          ]}
        >
          {s}
        </Text>
      ))}
    </View>
  );
  return (
    <Card>
      {line(
        'head',
        ['Book', g.away.abbr, g.home.abbr, `${g.home.abbr} sprd`, 'Age'].map((s) => [s, t.mute]),
      )}
      {rows.map((r) =>
        line(
          r.b.key,
          [
            [r.b.title, t.ink],
            [r.a ? am(r.a.price) : '–', r.a?.price === bestA ? t.green : t.ink2],
            [r.h ? am(r.h.price) : '–', r.h?.price === bestH ? t.green : t.ink2],
            [r.s ? `${r.s.point > 0 ? '+' : ''}${r.s.point} ${am(r.s.price)}` : '–', t.ink2],
            [r.age == null ? '–' : `${Math.max(0, Math.round(r.age))}s`, t.mute],
          ],
          (r.age ?? 0) > (live ? 75 : 900),
          r.b.key === target,
        ),
      )}
    </Card>
  );
}
function Stats({ g }: { g: Any }) {
  const n = (v: string) => parseFloat(v.replace(/,/g, ''));
  if (!g.stats?.length)
    return (
      <Card>
        <Body muted>Stats appear when the game starts.</Body>
      </Card>
    );
  return (
    <Card>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Label>{g.away.abbr}</Label>
        <Label>{g.home.abbr}</Label>
      </View>
      {g.stats.slice(0, 14).map((s: Any) => {
        const a = n(s.away),
          h = n(s.home),
          ok = a + h > 0;
        return (
          <View key={s.label} style={{ paddingVertical: 5 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={[type.mono, { color: t.ink, fontSize: 13 }]}>{s.away}</Text>
              <Text style={[type.small, { color: t.ink2 }]}>{s.label}</Text>
              <Text style={[type.mono, { color: t.ink, fontSize: 13 }]}>{s.home}</Text>
            </View>
            {ok && (
              <View style={{ flexDirection: 'row', height: 4, gap: 2, marginTop: 3 }}>
                <View
                  style={{
                    flex: a,
                    backgroundColor: a >= h ? t.ink : t.mute,
                    opacity: a >= h ? 1 : 0.4,
                  }}
                />
                <View
                  style={{
                    flex: h,
                    backgroundColor: h >= a ? t.ink : t.mute,
                    opacity: h >= a ? 1 : 0.4,
                  }}
                />
              </View>
            )}
          </View>
        );
      })}
      {(g.leaders ?? []).slice(0, 8).map((l: Any, i: number) => (
        <View
          key={i}
          style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, paddingTop: 8 }}
        >
          <Text style={[type.small, { color: t.ink2, flex: 1 }]}>
            {l.name} · {g[l.side].abbr} {l.cat}
          </Text>
          <Text style={[type.small, { color: t.ink }]}>{l.val}</Text>
        </View>
      ))}
    </Card>
  );
}
function Ledger({ tick }: { tick: number }) {
  const [rows, setRows] = useState<Any[]>([]);
  useEffect(() => {
    let on = true;
    supabase
      .from('live_picks')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(1000)
      .then(({ data }) => {
        if (on) setRows(data ?? []);
      });
    return () => {
      on = false;
    };
  }, [tick]);
  const sum = (a: Any[]) => {
    const d = a.filter((x) => x.result === 'W' || x.result === 'L'),
      w = d.filter((x) => x.result === 'W');
    const pl = w.reduce((s, x) => s + dec(x.price) - 1, 0) - (d.length - w.length);
    const mv = a.filter((x) => x.later_p != null);
    return {
      n: d.length,
      rec: `${w.length}-${d.length - w.length}`,
      roi: d.length ? pl / d.length : null,
      hit: d.length ? w.length / d.length : null,
      exp: d.length ? d.reduce((s, x) => s + Number(x.p), 0) / d.length : null,
      move: mv.length
        ? mv.reduce((s, x) => s + Number(x.later_p) * dec(x.price) - 1, 0) / mv.length
        : null,
    };
  };
  const all = sum(rows),
    t1 = sum(rows.filter((x) => x.tier === 1)),
    t2 = sum(rows.filter((x) => x.tier === 2));
  return (
    <>
      <H2>Is it working?</H2>
      <Card>
        <View style={[row, { gap: space.xl }]}>
          {[
            [sg(all.roi), 'Return, 1u flat'],
            [all.rec, 'Record'],
            [`${pc(all.hit)} / ${pc(all.exp)}`, 'Hit / expected'],
            [sg(all.move), 'Value a minute later'],
          ].map(([v, l]) => (
            <View key={l}>
              <Label>{l}</Label>
              <Text style={[type.h1, { color: t.ink }]}>{v}</Text>
            </View>
          ))}
        </View>
        <Body small muted>
          Tier 1 {sg(t1.roi)} on {t1.n}. Tier 2 {sg(t2.roi)} on {t2.n}. {rows.length} logged in all.
          {all.n < 200 ? ' Under about 200 graded bets, this is mostly luck.' : ''}
        </Body>
        {rows.slice(0, 12).map((x) => (
          <View key={x.key} style={{ flexDirection: 'row', gap: 8, paddingTop: 10 }}>
            <Text style={[type.small, { color: t.ink, flex: 1 }]}>
              {x.label} {am(x.price)} · {x.game}, {x.clock}
            </Text>
            <Text style={[type.small, { color: x.result === 'W' ? t.green : t.mute }]}>
              {({ W: 'Won', L: 'Lost', P: 'Push' } as Any)[x.result] ?? 'Open'}
            </Text>
          </View>
        ))}
      </Card>
    </>
  );
}

/* ---------- screen ---------- */
export default function LiveScreen() {
  const { isAdmin } = useBoard();
  if (!isAdmin)
    return (
      <View style={{ flex: 1, backgroundColor: t.bg, padding: space.lg }}>
        <Card>
          <Body>
            This board is for operators. Sign in on the Settings tab with an operator account.
          </Body>
        </Card>
      </View>
    );
  return <Live />;
}
function Live() {
  const oddsKey = useBoard().settings.oddsApiKey;
  const wide = useWindowDimensions().width >= 800;
  const [sport, setSport] = useState('nfl');
  const [book, setBook] = useState('fanduel');
  const [props, setProps] = useState(true);
  const [sort, setSort] = useState<'ev' | 'p'>('ev');
  const [gid, setGid] = useState<string | null>(null);
  const [slate, setSlate] = useState<Any[] | null>(null);
  const [d, setD] = useState<Any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [graded, setGraded] = useState(0);
  const [ready, setReady] = useState(false);
  const memo = useRef(new Map<string, Any>());
  const seen = useRef(new Map<string, Any>());

  useEffect(() => {
    AsyncStorage.getItem('live_prefs')
      .then((s) => {
        try {
          const p = JSON.parse(s ?? '{}');
          if (LEAGUES[p.sport]) setSport(p.sport);
          if (BOOKS.some(([k]) => k === p.book)) setBook(p.book);
          if (typeof p.props === 'boolean') setProps(p.props);
        } catch {}
        setReady(true);
      })
      .catch(() => setReady(true));
    const settle = () =>
      settleOpen()
        .then(() => setGraded((n) => n + 1))
        .catch(() => {});
    settle();
    const i = setInterval(settle, 300000);
    return () => clearInterval(i);
  }, []);
  useEffect(() => {
    if (ready)
      AsyncStorage.setItem('live_prefs', JSON.stringify({ sport, book, props })).catch(() => {});
  }, [ready, sport, book, props]);

  const load = useCallback(async () => {
    const list = ((await board(sport)).events ?? []).map(slimEvent);
    const rank: Any = { in: 0, pre: 1, post: 2 };
    list.sort((a: Any, b: Any) => rank[a.state] - rank[b.state] || a.date.localeCompare(b.date));
    const g0 = list.find((x: Any) => x.id === gid) ?? list[0];
    if (!g0) return { list, d: null };
    const m = memo.current.get(g0.id) ?? { hist: [] };
    memo.current.set(g0.id, m);
    let note = '';
    const s = await summary(sport, g0.id).catch(() => {
      note = 'ESPN box score is not loading. ';
      return {};
    });
    const g = addSummary(sport, g0, s, m, Date.now()),
      live = g.state === 'in';
    let books: Any[] = [],
      credits: number | null = null;
    if (g.state !== 'post')
      try {
        const o = await liveOdds({ action: 'odds', sport, live }, oddsKey);
        credits = o.credits;
        const hit = matchEvent(o.payload, g);
        if (!hit) note += 'The odds feed has no line up for this game right now.';
        else {
          books = normBooks(hit.ev, hit);
          if (props)
            try {
              const p = await liveOdds({ action: 'props', sport, live, event: hit.ev.id }, oddsKey);
              credits = p.credits ?? credits;
              for (const b of normBooks(p.payload, hit)) {
                const x = books.find((y) => y.key === b.key);
                if (x) x.markets.push(...b.markets);
                else books.push(b);
              }
            } catch (e: Any) {
              note += `Props: ${e.message}. `;
            }
        }
      } catch (e: Any) {
        note += e.message;
      }
    const now = Date.now(),
      an = analyze({ sport, game: g, books, target: book, now });
    if (live && an.marketHome != null && an.model) {
      const x = 1 - an.model.t;
      if (!m.hist.length || m.hist[m.hist.length - 1][0] !== x) m.hist.push([x, an.marketHome]);
    }
    return { list, d: { g, books, an, note, credits, now, hist: m.hist.slice() } };
  }, [sport, book, props, gid, oddsKey]);

  useEffect(() => {
    if (!ready) return;
    let on = true,
      timer: Any;
    setD(null);
    const go = async () => {
      let wait = 5000;
      // No polling behind a hidden tab: nobody is looking, so no credits are spent.
      if (AppState.currentState === 'active' || AppState.currentState == null)
        try {
          const r = await load();
          if (!on) return;
          setSlate(r.list);
          setD(r.d);
          setErr(null);
          if (r.d?.g.state !== 'in') wait = 30000;
          if (r.d)
            await logPicks(sport, r.d.g, book, r.d.an.bets, seen.current).catch(
              (e) => on && setErr(e.message),
            );
        } catch (e: Any) {
          if (!on) return;
          setErr(`${e.message}. Do not bet off this screen until it clears.`);
          setD(
            (p: Any) =>
              p && {
                ...p,
                an: {
                  ...p.an,
                  bets: p.an.bets.map((b: Any) =>
                    b.status === 'fire'
                      ? { ...b, status: 'hold', holds: ['Connection lost', ...b.holds] }
                      : b,
                  ),
                },
              },
          );
        }
      if (on) timer = setTimeout(go, wait);
    };
    go();
    return () => {
      on = false;
      clearTimeout(timer);
    };
  }, [ready, load, sport, book]);

  const picks = useMemo(() => {
    const by = (s: string) =>
      (d?.an.bets ?? [])
        .filter((b: Any) => b.status === s)
        .sort((a: Any, b: Any) => b[sort] - a[sort]);
    return { fire: by('fire'), hold: by('hold') };
  }, [d, sort]);
  const g = d?.g,
    n = picks.fire.length;
  const copy = async () => {
    if (!n) return;
    const day = new Date()
      .toLocaleDateString('en-US', {
        timeZone: 'America/Chicago',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      })
      .replace(',', '');
    const f = picks.fire.slice(0, 6),
      vs = `${g.away.abbr} @ ${g.home.abbr}`;
    const text = `${LEAGUES[sport].icon} LIVE BOARD — ${day} | ${vs}\n*Times CT. Reconfirm odds before firing.*\n\n${f.map((b: Any) => `• ${b.label} — ${vs} — ${am(b.price)} — ${g.detail} (${b.units}u)`).join('\n')}\n\n🧠 ${f.map((b: Any) => `${b.label}: hits ${pc(b.p)}, needs ${pc(b.be)}`).join(' | ')}\n⚠️ RISK: live price. Pass if it drops below fair: ${f.map((b: Any) => `${b.label} ${am(b.fair)}`).join(' | ')}`;
    try {
      await (globalThis as Any).navigator.clipboard.writeText(text.slice(0, 1990));
      setCopied('Copied');
    } catch {
      setCopied('Copy blocked');
    }
    setTimeout(() => setCopied(''), 1600);
  };

  return (
    <ScrollView
      style={{ backgroundColor: t.bg }}
      contentContainerStyle={{
        padding: space.lg,
        paddingBottom: 60,
        maxWidth: 1200,
        width: '100%',
        alignSelf: 'center',
      }}
    >
      <View style={row}>
        {Object.entries(LEAGUES).map(([k, l]) => (
          <Chip
            key={k}
            on={k === sport}
            label={l.name}
            onPress={() => {
              setSport(k);
              setGid(null);
              setSlate(null);
            }}
          />
        ))}
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={{ marginTop: space.sm }}
        contentContainerStyle={{ gap: space.sm }}
      >
        {(slate ?? []).map((x) => (
          <Chip
            key={x.id}
            on={x.id === (g?.id ?? gid)}
            label={
              x.state === 'pre'
                ? `${x.away.abbr} @ ${x.home.abbr}`
                : `${x.away.abbr} ${x.away.score} @ ${x.home.abbr} ${x.home.score}`
            }
            sub={
              x.state === 'pre'
                ? new Date(x.date).toLocaleString('en-US', {
                    timeZone: 'America/Chicago',
                    weekday: 'short',
                    hour: 'numeric',
                    minute: '2-digit',
                  }) + ' CT'
                : x.detail
            }
            onPress={() => setGid(x.id)}
          />
        ))}
      </ScrollView>
      <View style={[row, { marginVertical: space.md }]}>
        {BOOKS.map(([k, l]) => (
          <Chip key={k} on={k === book} label={l} onPress={() => setBook(k)} />
        ))}
        <Chip on={props} label="Props" onPress={() => setProps(!props)} />
      </View>
      {!!err && (
        <Card accent="contrarian">
          <Body bold>{err}</Body>
        </Card>
      )}
      {!g && (
        <Card>
          <Body muted>
            {slate?.length === 0 ? 'No games on the board for this league.' : 'Loading.'}
          </Body>
        </Card>
      )}
      {g && (
        <>
          <Card>
            <View
              style={{
                flexDirection: 'row',
                justifyContent: 'space-between',
                alignItems: 'center',
              }}
            >
              {[g.away, g.home].map((x: Any, i: number) => (
                <React.Fragment key={x.id}>
                  {i === 1 && (
                    <Text style={[type.h2, { color: t.green, textAlign: 'center' }]}>
                      {g.detail}
                    </Text>
                  )}
                  <View style={{ alignItems: i ? 'flex-end' : 'flex-start' }}>
                    <Label>
                      {x.abbr} {x.record}
                    </Label>
                    <Text
                      style={{
                        fontFamily: fonts.display,
                        fontSize: 56,
                        lineHeight: 60,
                        color: t.ink,
                      }}
                    >
                      {g.state === 'pre' ? '–' : x.score}
                    </Text>
                  </View>
                </React.Fragment>
              ))}
            </View>
            <Chart g={g} mkt={d.hist} />
            {d.an.model && d.an.marketHome != null && (
              <Body small muted>
                Model has {g.home.abbr} at {pc(d.an.model.ml, 1)}, other books say{' '}
                {pc(d.an.marketHome, 1)}. Your book needs {pc(d.an.targetHome, 1)}.
              </Body>
            )}
          </Card>
          <H2>{n ? `${n} bet${n > 1 ? 's' : ''} worth firing` : 'Nothing worth firing'}</H2>
          <View style={[row, { marginBottom: space.md }]}>
            <Chip on={sort === 'ev'} label="Best value" onPress={() => setSort('ev')} />
            <Chip on={sort === 'p'} label="Most likely" onPress={() => setSort('p')} />
            <Chip label={copied || 'Copy for Discord'} onPress={copy} />
          </View>
          {!n && (
            <Card>
              <Body muted>
                {g.state === 'post'
                  ? 'Game over.'
                  : d.note ||
                    (picks.hold.length
                      ? 'Value is showing below, but every price is on hold. Wait for it to clear.'
                      : 'No price beats fair odds by 2% right now. An empty board is a valid board.')}
              </Body>
            </Card>
          )}
          {/No odds key/.test(d.note) && (
            <View style={[row, { marginBottom: space.md }]}>
              <Chip on label="Add your odds key" onPress={() => router.push('/settings')} />
            </View>
          )}
          <View style={[row, { gap: space.md }]}>
            {[...picks.fire.slice(0, 6), ...picks.hold.slice(0, 3)].map((b: Any) => (
              <Bet key={b.id} b={b} />
            ))}
          </View>
          <Body small muted>
            The tick is the hit rate your price needs. Green dot: other books' fair odds. White dot:
            ESPN and score model. Edges are estimates, not promises.
          </Body>
          <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? space.lg : 0 }}>
            <View style={{ flex: wide ? 1.2 : undefined }}>
              <H2>Sportsbooks</H2>
              {d.books.length ? (
                <Books g={g} books={d.books} target={book} now={d.now} live={g.state === 'in'} />
              ) : (
                <Card>
                  <Body muted>{d.note || 'No prices up.'}</Body>
                </Card>
              )}
              {d.credits != null && (
                <Body small muted>
                  {Number(d.credits).toLocaleString()} odds credits left.
                </Body>
              )}
            </View>
            <View style={{ flex: wide ? 1 : undefined }}>
              <H2>ESPN game stats</H2>
              <Stats g={g} />
            </View>
          </View>
        </>
      )}
      <Ledger tick={graded} />
    </ScrollView>
  );
}
