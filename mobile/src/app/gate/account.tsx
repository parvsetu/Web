// Account: who is signed in, sign out, and delete the account (Apple 5.1.1(v)).
// Deleting removes the person's name, mobile, email and password; the records they made for a
// mandal (donations recorded, passes scanned or issued…) stay and show "Deleted user". The
// server refuses while it would strand a mandal or money owed, and says why.

import { Redirect, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Alert as NativeAlert, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { ApiError, errorMessage, request } from '../../lib/api';
import { useAuth, type DeletionCheck } from '../../lib/auth';
import { Alert, Button, C, Card, Field, Loading, s } from '../../components/ui';

export default function Account() {
  const router = useRouter();
  const { loading, user, logout, deleteAccount } = useAuth();
  const [check, setCheck] = useState<DeletionCheck | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!deleting) return;
    setCheck(null);
    setError(null);
    request<DeletionCheck>('GET', '/auth/me/deletion-check', { auth: true })
      .then(setCheck)
      .catch((e) => setError(errorMessage(e)));
  }, [deleting]);

  if (loading) return <Loading />;
  if (!user) return <Redirect href="/" />;

  function submit() {
    NativeAlert.alert('Delete your account?', 'This can’t be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setBusy(true);
          setError(null);
          try {
            await deleteAccount(password);
            router.replace('/');
            NativeAlert.alert('Account deleted', 'Your account has been deleted. Thank you for using Parvsetu.');
          } catch (e) {
            const blockers = e instanceof ApiError ? (e as ApiError & { body?: { blockers?: DeletionCheck['blockers'] } }).body?.blockers : undefined;
            if (blockers) setCheck({ canDelete: false, blockers });
            setError(errorMessage(e));
            setBusy(false);
          }
        },
      },
    ]);
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView style={s.screen} contentContainerStyle={s.pad} keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="automatic">
        <Card style={{ gap: 4 }}>
          <Text style={s.h2}>{user.name}</Text>
          <Text style={s.muted}>{[user.mobile, user.email].filter(Boolean).join(' · ')}</Text>
        </Card>
        <Button kind="secondary" title="Sign out" onPress={() => void logout().then(() => router.replace('/'))} />

        <Card style={{ gap: 8, marginTop: 8 }}>
          <Text style={[s.h2, { color: C.red }]}>Delete account</Text>
          {!deleting ? (
            <>
              <Text style={s.muted}>Permanently remove your name, mobile number and email from Parvsetu.</Text>
              <Button kind="danger" title="Delete my account" onPress={() => setDeleting(true)} />
            </>
          ) : (
            <View style={{ gap: 8 }}>
              <Text style={s.body}>• Your name, mobile number, email and password are removed and you can’t sign in again.</Text>
              <Text style={s.body}>• You lose access to every mandal and festival.</Text>
              <Text style={s.body}>
                • Records you made — donations you recorded, passes you issued or scanned, expenses — are kept for the mandal’s accounts and tax filings, and will show “Deleted user”.
              </Text>
              <Text style={s.body}>• You can sign up again later with the same mobile number as a new account.</Text>
              {!check && !error ? <Loading label="Checking your account…" /> : null}
              {check && !check.canDelete ? (
                <Alert>{`Before you can delete your account:\n${check.blockers.map((b) => `• ${b.message}`).join('\n')}`}</Alert>
              ) : null}
              {check?.canDelete ? (
                <>
                  <Field
                    label="Password"
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoComplete="current-password"
                    textContentType="password"
                  />
                  <Field label="Type DELETE to confirm" value={confirm} onChangeText={setConfirm} autoCapitalize="characters" autoCorrect={false} />
                  <Button kind="danger" title="Delete my account" loading={busy} disabled={!password || confirm !== 'DELETE'} onPress={submit} />
                </>
              ) : null}
              {error ? <Alert>{error}</Alert> : null}
              <Button kind="secondary" title="Cancel" onPress={() => { setDeleting(false); setPassword(''); setConfirm(''); setError(null); }} />
            </View>
          )}
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
