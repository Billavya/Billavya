import React, { useState } from "react";
import { text } from "@/theme/type";
import { StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { EmailAuthProvider, reauthenticateWithCredential, updatePassword } from "@firebase/auth";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { auth } from "@/config/firebase";
import { useAccount } from "@/utils/account";
import { useToast } from "@/components/Toast";
import { ErrorNote, Field, PrimaryButton, SectionNote, SettingsScreenFrame } from "@/components/SettingsForm";

const MIN_LENGTH = 8;

/** Three coarse bands, deliberately not a score out of 100 — the point is to
 *  nudge away from an obviously weak password, not to rank them. */
function strengthOf(pw: string): { label: string; color: string; fill: number } {
  if (pw.length < MIN_LENGTH) return { label: "Too short", color: colors.danger, fill: 0.25 };
  const varieties = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(pw)).length;
  if (varieties >= 3 && pw.length >= 12) return { label: "Strong", color: colors.green, fill: 1 };
  if (varieties >= 2) return { label: "Good", color: colors.amberInk2, fill: 0.65 };
  return { label: "Weak — add a number or symbol", color: colors.danger, fill: 0.4 };
}

/** Firebase's own error codes, translated into something a customer can act
 *  on. Anything unmapped falls through to a generic message rather than
 *  leaking a raw SDK string onto the screen. */
function messageFor(code: string): string {
  switch (code) {
    case "auth/wrong-password":
    case "auth/invalid-credential":
      return "That current password isn't right.";
    case "auth/weak-password":
      return "Firebase rejected that password as too weak — try a longer one.";
    case "auth/too-many-requests":
      return "Too many attempts. Wait a few minutes and try again.";
    case "auth/network-request-failed":
      return "Couldn't reach the server — check your connection.";
    case "auth/requires-recent-login":
      return "For security, sign out and back in, then change your password.";
    default:
      return "Couldn't change your password. Try again.";
  }
}

export function ChangePasswordScreen() {
  const navigation = useNavigation<any>();
  const { account } = useAccount();
  const { showToast } = useToast();

  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const strength = strengthOf(next);

  async function submit() {
    setError("");
    if (!current) return setError("Enter your current password.");
    if (next.length < MIN_LENGTH) return setError(`Your new password needs at least ${MIN_LENGTH} characters.`);
    if (next !== confirm) return setError("The two new passwords don't match.");
    if (next === current) return setError("That's the same as your current password.");

    const user = auth?.currentUser;
    if (!auth || !user || !user.email) {
      return setError("You're not signed in on this device. Sign out and back in, then try again.");
    }

    setBusy(true);
    try {
      // Firebase requires a recent sign-in before updatePassword. Doing the
      // re-auth here, with the password the customer just typed, is also what
      // makes "enter your current password" an actual check rather than a
      // field we collect and ignore.
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, current));
      await updatePassword(user, next);
      showToast("Password updated");
      navigation.goBack();
    } catch (e: any) {
      setError(messageFor(e?.code ?? ""));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsScreenFrame
      title="Change password"
      onBack={() => navigation.goBack()}
      footer={<PrimaryButton title={busy ? "Updating…" : "Update password"} onPress={submit} disabled={busy} />}
    >
      <ErrorNote>{error}</ErrorNote>

      <Field
        label="Current password"
        value={current}
        onChangeText={setCurrent}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="current-password"
        placeholder="••••••••"
      />

      <Field
        label="New password"
        value={next}
        onChangeText={setNext}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="new-password"
        placeholder={`At least ${MIN_LENGTH} characters`}
      />

      {next.length > 0 && (
        <View style={styles.strength}>
          <View style={styles.meter}>
            <View style={[styles.meterFill, { width: `${strength.fill * 100}%`, backgroundColor: strength.color }]} />
          </View>
          <Text style={[styles.strengthLabel, { color: strength.color }]}>{strength.label}</Text>
        </View>
      )}

      <Field
        label="Confirm new password"
        value={confirm}
        onChangeText={setConfirm}
        secureTextEntry
        autoCapitalize="none"
        autoComplete="new-password"
        placeholder="Repeat it"
      />

      <SectionNote>
        We ask for your current password first — that's what proves it's you. You'll stay signed in on this device
        afterwards{account?.email ? `, as ${account.email}` : ""}.
      </SectionNote>
    </SettingsScreenFrame>
  );
}

const styles = StyleSheet.create({
  strength: { marginTop: -4, marginBottom: 14 },
  meter: { height: 5, borderRadius: 3, backgroundColor: colors.line, overflow: "hidden" },
  meterFill: { height: "100%", borderRadius: 3 },
  strengthLabel: { marginTop: 5, fontFamily: fonts.bodySemibold, fontSize: text.caption },
});
