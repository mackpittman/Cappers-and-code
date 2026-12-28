// Lets a signed-in account choose its own password. The new one goes straight from this box to
// Supabase Auth; the app never stores or logs it.
import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { Body, Label } from '@/components/ui';
import { supabase } from '@/lib/supabase';
import { radius, space, type, useTheme } from '@/theme';

const WEAK = /^(password|admin|cappers|qwerty|letmein|12345678)/i;

export function SetPassword({ email }: { email?: string }) {
  const t = useTheme();
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const save = async () => {
    if (pw.length < 10) return setMsg('Use at least 10 characters.');
    if (WEAK.test(pw)) return setMsg('That one is too easy to guess. Pick another.');
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) return setMsg(error.message);
    setPw('');
    setMsg(`Password saved. Next time sign in with ${email ?? 'your email'} and this password.`);
  };
  const btn = (label: string, onPress: () => void) => (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      style={{
        minHeight: 44,
        justifyContent: 'center',
        paddingHorizontal: 14,
        borderRadius: radius.sm,
        borderWidth: 1,
        borderColor: t.line,
        backgroundColor: t.surface2,
        opacity: busy ? 0.6 : 1,
      }}
    >
      <Text style={[type.bodyBold, { color: t.ink }]}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ gap: space.sm, marginVertical: space.sm }}>
      <Label>Set or change password</Label>
      <TextInput
        id="newPassword"
        value={pw}
        onChangeText={setPw}
        secureTextEntry={!show}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="new-password"
        accessibilityLabel="New password"
        placeholder="New password (10+ characters)"
        placeholderTextColor={t.mute}
        style={{
          borderWidth: 1,
          borderColor: t.line,
          borderRadius: radius.sm,
          padding: 12,
          fontSize: 16,
          color: t.ink,
          backgroundColor: t.surface2,
        }}
      />
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        {btn(busy ? 'Saving' : 'Save password', save)}
        {btn(show ? 'Hide' : 'Show', () => setShow(!show))}
      </View>
      {!!msg && <Body small>{msg}</Body>}
    </View>
  );
}
