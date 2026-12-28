import React, { useEffect, useState } from 'react';
import { Alert, Linking, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { Screen } from '@/components/Screen';
import { openPortal, pushTest } from '@/lib/supabase';
import { disablePush, enablePush, pushState, type PushState } from '@/lib/push';
import { planLabel } from '@/lib/plans';
import { LegalLinks } from '@/components/LegalLinks';
import { SetPassword } from '@/components/SetPassword';
import { SITE_URL } from '@/lib/site';
import { Body, Card, H2, Label } from '@/components/ui';
import { useBoard } from '@/lib/store';
import { ago } from '@/lib/format';
import { space, type, useTheme } from '@/theme';

export default function SettingsScreen() {
  const t = useTheme();
  const {
    settings,
    saveSettings,
    refreshBoard,
    refreshLines,
    refreshPrices,
    board,
    loading,
    lastSync,
    session,
    entitlement,
    isAdmin,
    signOut,
  } = useBoard();
  const [key, setKey] = useState(settings.oddsApiKey);
  const [url, setUrl] = useState(settings.boardUrl);
  const [token, setToken] = useState(settings.boardToken);
  const [msg, setMsg] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<PushState | 'loading'>('loading');
  const [alertMsg, setAlertMsg] = useState<string | null>(null);
  const [alertBusy, setAlertBusy] = useState(false);
  useEffect(() => {
    let live = true;
    pushState().then((s) => live && setAlerts(s));
    return () => {
      live = false;
    };
  }, [session?.user?.id]);
  const runAlerts = async (work: () => Promise<PushState | void>, done: string) => {
    setAlertBusy(true);
    setAlertMsg(null);
    try {
      const next = await work();
      if (next) setAlerts(next);
      setAlertMsg(done);
    } catch (e: any) {
      setAlertMsg(e.message ?? String(e));
    } finally {
      setAlertBusy(false);
    }
  };
  const input = {
    borderWidth: 1,
    borderColor: t.line,
    borderRadius: 6,
    padding: 10,
    color: t.ink,
    backgroundColor: t.surface,
    ...type.mono,
  } as const;
  const button = (label: string, onPress: () => void, primary = false, disabled = false) => (
    <Pressable
      onPress={onPress}
      disabled={loading || disabled}
      style={({ pressed }) => ({
        backgroundColor: primary ? t.green : t.surface2,
        padding: 12,
        borderRadius: 6,
        alignItems: 'center',
        opacity: pressed || loading || disabled ? 0.6 : 1,
      })}
    >
      <Text style={[type.body, { color: primary ? t.onGreen : t.ink, fontWeight: '700' }]}>
        {label}
      </Text>
    </Pressable>
  );
  const pull = async () => {
    try {
      await saveSettings({ oddsApiKey: key.trim() });
      const r = await refreshPrices();
      setMsg(
        `Pulled props for ${r.propsFetched} games. Credits remaining: ${r.creditsRemaining ?? 'unknown'}.${r.errors.length ? ` Errors: ${r.errors.join('; ')}` : ''}`,
      );
    } catch (e: any) {
      Alert.alert('Could not refresh prices', e.message ?? String(e));
    }
  };
  return (
    <Screen
      title="Settings"
      subtitle="Where the daily board comes from and how live prices are pulled."
    >
      <H2>Alerts</H2>
      <Card accent={alerts === 'on' ? 'green' : undefined}>
        <Label>Discord posts</Label>
        {!session && alerts === 'on' ? (
          <>
            <Body small muted>
              Alerts are still on for this device from an earlier sign-in. Sign in on the Edge tab
              to keep them, or turn them off here.
            </Body>
            <View style={{ height: space.sm }} />
            {button(
              'Turn off alerts on this device',
              () => runAlerts(disablePush, 'Alerts are off for this device.'),
              false,
              alertBusy,
            )}
          </>
        ) : !session ? (
          <Body small muted>
            Sign in on the Edge tab to turn on alerts. Every post that lands in the members' Discord
            can reach this device the minute it is posted.
          </Body>
        ) : alerts === 'loading' ? (
          <Body small muted>
            Checking this device…
          </Body>
        ) : alerts === 'needs-install' ? (
          <Body small muted>
            On iPhone and iPad, alerts only reach an app on your Home Screen. In Safari tap Share,
            then Add to Home Screen, open Cappers &amp; Code from there and come back to this screen
            to turn alerts on.
          </Body>
        ) : alerts === 'unsupported' ? (
          <Body small muted>
            {Platform.OS === 'web'
              ? 'This browser cannot show push alerts. New posts still badge the Feed tab while the app is open.'
              : 'Push alerts arrive with the App Store build. New posts badge the Feed tab while the app is open.'}
          </Body>
        ) : alerts === 'denied' ? (
          <Body small muted>
            Alerts are blocked for this site in your browser or system settings. Allow notifications
            for cappersandcode.com, then come back here.
          </Body>
        ) : alerts === 'on' ? (
          <>
            <Body small muted>
              Alerts are on for this device. Every post in the members' Discord shows up here within
              a minute, even with the app closed.
              {!entitlement?.active ? ' They start the moment your membership is active.' : ''}
            </Body>
            <View style={{ height: space.sm }} />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                {button(
                  'Send a test alert',
                  () =>
                    runAlerts(async () => {
                      const r = await pushTest();
                      if (!r.sent)
                        throw new Error('The test could not be delivered to this device.');
                    }, 'Test sent. It should show up on this device now.'),
                  false,
                  alertBusy,
                )}
              </View>
              <View style={{ flex: 1 }}>
                {button(
                  'Turn off',
                  () => runAlerts(disablePush, 'Alerts are off for this device.'),
                  false,
                  alertBusy,
                )}
              </View>
            </View>
          </>
        ) : (
          <>
            <Body small muted>
              Get a notification on this device the minute a post lands in the members' Discord.
              {!entitlement?.active
                ? ' Alerts go out to active members; turn them on now and they start with your membership.'
                : ''}
            </Body>
            <View style={{ height: space.sm }} />
            {button(
              'Turn on Discord alerts',
              () =>
                runAlerts(async () => {
                  const next = await enablePush();
                  if (next === 'denied')
                    throw new Error('Notifications were not allowed. Check your browser settings.');
                  if (next !== 'on')
                    throw new Error('Alerts could not be turned on on this device.');
                  return next;
                }, 'Alerts are on for this device.'),
              true,
              alertBusy,
            )}
          </>
        )}
        {alertBusy && (
          <Body small muted>
            Working…
          </Body>
        )}
        {!!alertMsg && <Body small>{alertMsg}</Body>}
      </Card>
      <H2>Membership</H2>
      <Card>
        {session ? (
          <>
            <Label>{session.user.email}</Label>
            <Body small muted>
              {entitlement?.active
                ? `Active · ${planLabel(entitlement.plan)}${entitlement.current_period_end ? ` · ${entitlement.cancel_at_period_end ? 'through' : 'renews'} ${new Date(entitlement.current_period_end).toLocaleDateString()}` : ''}`
                : 'No active membership. Open the Edge tab to start one.'}
            </Body>
            <SetPassword email={session.user.email} />
            {button('Sign out', async () => {
              await signOut();
              setMsg('Signed out.');
            })}
          </>
        ) : (
          <Body small muted>
            Not signed in. Open the Edge tab to sign in with your email.
          </Body>
        )}
        <View style={{ height: space.sm }} />
        {button('Get my Discord invite', () => router.push('/discord'))}
        <View style={{ height: space.sm }} />
        {button('Membership on the web', () => Linking.openURL(SITE_URL))}
        <LegalLinks />
      </Card>
      <H2>Game lines (free)</H2>
      <Card>
        <Body small muted>
          Spread, total, moneyline, scores and status come from ESPN's public scoreboard and cost
          nothing. Refresh as often as you like.
        </Body>
        <View style={{ height: space.sm }} />
        {button('Refresh lines and scores', async () => {
          await refreshLines();
          setMsg('Lines refreshed from ESPN.');
        })}
        <Body small muted>
          Board generated {ago(board.generatedAt)} · research as of{' '}
          {new Date(board.researchAsOf).toLocaleString()} · last sync {ago(lastSync)}
        </Body>
        {!!msg && <Body small>{msg}</Body>}
      </Card>
      {/*
        Everything below is operator plumbing: where the board comes from, the token that reads it,
        our Odds API key and our remaining credit balance. A member has no use for any of it, and
        showing it invites them to buy an API key to run machinery we already run for them. The
        answer comes from the server (is_admin), never from comparing an email in the client.
      */}
      {isAdmin && (
        <>
          <H2>Edge Board</H2>
          <Card accent="green">
            <Body small muted>
              Live games beside live prices, with the bets worth firing ranked. Operators only.
            </Body>
            <View style={{ height: space.sm }} />
            {button('Open the Edge Board', () => router.push('/live'), true)}
          </Card>
          <H2>Daily board</H2>
          <Card>
            <Label>Board URL</Label>
            <Body small muted>
              The daily GitHub Action rebuilds board.json every morning (schedule, injuries, odds,
              research). The app pulls it on launch and on pull-to-refresh.
            </Body>
            <View style={{ height: space.sm }} />
            <TextInput
              id="boardUrl"
              value={url}
              onChangeText={setUrl}
              autoCapitalize="none"
              autoCorrect={false}
              style={input}
              placeholder="https://.../board.json"
              placeholderTextColor={t.mute}
            />
            <View style={{ height: space.sm }} />
            <Label>GitHub token (only if the repo is private)</Label>
            <Body small muted>
              A fine-grained token with read access to Contents lets the app pull board.json from a
              private repo. Leave blank for a public repo or a public Gist/Pages URL.
            </Body>
            <View style={{ height: space.sm }} />
            <TextInput
              id="boardToken"
              value={token}
              onChangeText={setToken}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={input}
              placeholder="github_pat_..."
              placeholderTextColor={t.mute}
            />
            <View style={{ height: space.sm }} />
            {button('Save and refresh board', async () => {
              await saveSettings({ boardUrl: url.trim(), boardToken: token.trim() });
              await refreshBoard();
              setMsg('Board refreshed.');
            })}
          </Card>
          <H2>Live prices (The Odds API)</H2>
          <Card>
            <Label>API key</Label>
            <Body small muted>
              Free tier is 500 credits a month. One pull here costs about 3 credits for game lines
              plus 1 per game inside the props window. The daily Action spends roughly 16 a day, so
              keep manual pulls for game day.
            </Body>
            <View style={{ height: space.sm }} />
            <TextInput
              id="oddsApiKey"
              value={key}
              onChangeText={setKey}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={input}
              placeholder="paste key"
              placeholderTextColor={t.mute}
            />
            <View style={{ height: space.sm }} />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>{button('Pull live prices now', pull, true)}</View>
              <View style={{ flex: 1 }}>
                {button('Get a free key', () => Linking.openURL('https://the-odds-api.com/'))}
              </View>
            </View>
            <View style={{ height: space.sm }} />
            <Label>Manual pull window (hours before kickoff)</Label>
            <Body small muted>
              A manual pull refreshes anytime-TD prices only for games kicking off inside this
              window, 1 credit per game, never below the reserve.
            </Body>
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 6 }}>
              {[3, 8, 24].map((d) => (
                <Pressable
                  key={d}
                  onPress={() => saveSettings({ hoursAhead: d })}
                  style={{
                    paddingHorizontal: 12,
                    paddingVertical: 6,
                    borderRadius: 4,
                    backgroundColor: settings.hoursAhead === d ? t.green : t.surface2,
                  }}
                >
                  <Text
                    style={[
                      type.small,
                      { color: settings.hoursAhead === d ? t.onGreen : t.ink, fontWeight: '700' },
                    ]}
                  >
                    {d}h
                  </Text>
                </Pressable>
              ))}
            </View>
            {board.oddsCredits?.remaining != null && (
              <Body small muted>
                Credits remaining after last pull: {board.oddsCredits.remaining}
              </Body>
            )}
          </Card>
        </>
      )}
      <H2>About</H2>
      <Card>
        <Body small muted>
          Research is rebuilt weekly from each team's offseason moves, the offense-vs-defense
          matchup, and practice reports. Odds and injuries update daily. Estimates are opinions, not
          guarantees; bet responsibly.
        </Body>
      </Card>
    </Screen>
  );
}
