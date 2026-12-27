import React, { useState } from "react";
import { text } from "@/theme/type";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useAccount } from "@/utils/account";
import { useToast } from "@/components/Toast";
import { ErrorNote, Field, PrimaryButton, SectionNote, SettingsScreenFrame } from "@/components/SettingsForm";

const SUPPORT_EMAIL = "support@avyaya.com";

export function ContactUsScreen() {
  const navigation = useNavigation<any>();
  const { account } = useAccount();
  const { showToast } = useToast();

  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  /**
   * Hands off to the device's own mail app rather than posting to a support
   * endpoint. That is deliberate: there is no support inbox service in this
   * backend yet, and a Send button that silently dropped the message would
   * be worse than none. This way the customer keeps a copy in their sent
   * folder and can see it actually left.
   */
  async function openMail(presetSubject?: string, body?: string) {
    const subj = encodeURIComponent(presetSubject ?? "GiN support");
    const lines = [
      body ?? "",
      "",
      "—",
      // Identifying the account saves the first round of support questions.
      // The Avyaya ID is the customer's own, and this is their mail client.
      `Account: ${account?.email ?? "(unknown)"}`,
      `GiN ID: ${account?.avyayaId ?? "(unknown)"}`,
    ];
    const url = `mailto:${SUPPORT_EMAIL}?subject=${subj}&body=${encodeURIComponent(lines.join("\n"))}`;
    try {
      const ok = await Linking.canOpenURL(url);
      if (!ok) throw new Error("no mail client");
      await Linking.openURL(url);
      return true;
    } catch {
      setError(`No mail app is set up on this device. Email us directly at ${SUPPORT_EMAIL}.`);
      return false;
    }
  }

  async function send() {
    setError("");
    if (!subject.trim()) return setError("Add a subject so we can route it to the right person.");
    if (!message.trim()) return setError("Tell us what happened — even a sentence helps.");
    const opened = await openMail(subject.trim(), message.trim());
    if (opened) {
      showToast("Opening your mail app…");
      navigation.goBack();
    }
  }

  return (
    <SettingsScreenFrame
      title="Contact us"
      onBack={() => navigation.goBack()}
      footer={<PrimaryButton title="Send message" onPress={send} />}
    >
      <ErrorNote>{error}</ErrorNote>

      <Method
        glyph="✉️"
        title="Email support"
        subtitle={`${SUPPORT_EMAIL} · replies within a day`}
        onPress={() => openMail()}
      />
      <Method
        glyph="🧾"
        title="Report a missing invoice"
        subtitle="A sale that never appeared in your folders"
        onPress={() => openMail("Missing invoice", "A purchase didn't appear in my folders.\n\nMerchant:\nDate:\nAmount:")}
      />
      <Method
        glyph="🔒"
        title="Report a security concern"
        subtitle="Something about your account looks wrong"
        onPress={() => openMail("Security concern", "I noticed something that looks wrong with my account:\n\n")}
      />

      <Text style={styles.orLabel}>OR SEND A MESSAGE</Text>

      <Field label="Subject" value={subject} onChangeText={setSubject} placeholder="What is this about?" />
      <Field label="Message" value={message} onChangeText={setMessage} multiline placeholder="Tell us what happened…" />

      <SectionNote>
        This opens your own mail app with the message ready to send, so you keep a copy. Your email and GiN ID are
        added at the bottom so we can find your account.
      </SectionNote>
    </SettingsScreenFrame>
  );
}

function Method({
  glyph,
  title,
  subtitle,
  onPress,
}: {
  glyph: string;
  title: string;
  subtitle: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [styles.method, pressed && styles.methodPressed]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={title}
    >
      <View style={styles.methodIcon}>
        <Text style={styles.methodGlyph}>{glyph}</Text>
      </View>
      <View style={styles.methodMeta}>
        <Text style={styles.methodTitle}>{title}</Text>
        <Text style={styles.methodSub} numberOfLines={2}>
          {subtitle}
        </Text>
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  method: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 13,
    padding: 13,
    marginBottom: 10,
  },
  methodPressed: { borderColor: colors.teal, opacity: 0.9 },
  methodIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: colors.tealTint,
    alignItems: "center",
    justifyContent: "center",
  },
  methodGlyph: { fontSize: text.callout },
  methodMeta: { flex: 1, minWidth: 0 },
  methodTitle: { fontFamily: fonts.bodySemibold, fontSize: text.body, color: colors.navy },
  methodSub: { fontFamily: fonts.bodyRegular, fontSize: text.caption, color: colors.muted, marginTop: 2, lineHeight: 16 },
  chevron: { fontFamily: fonts.bodyMedium, fontSize: text.title, color: colors.muted2 },
  orLabel: {
    fontFamily: fonts.bodySemibold,
    fontSize: text.tag,
    letterSpacing: 1.1,
    color: colors.muted2,
    marginTop: 16,
    marginBottom: 9,
  },
});
