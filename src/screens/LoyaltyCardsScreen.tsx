import React, { useState } from "react";
import { text } from "@/theme/type";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import Svg, { Path } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useAccount } from "@/utils/account";
import { useToast } from "@/components/Toast";
import { LoyaltyCard } from "@/services/profiles";
import { ErrorNote, Field, GhostButton, PrimaryButton, SectionNote, SettingsScreenFrame } from "@/components/SettingsForm";

/** Deterministic-enough id without pulling in a uuid dependency: the
 *  timestamp orders them and the random suffix stops two cards added in the
 *  same millisecond from colliding. */
function cardId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Colour for a card's chip, picked from the brand name so the same store
 *  always gets the same colour on every device — no colour is stored. */
const CHIP_COLORS = ["#C8102E", "#C2560F", "#15803D", "#1D4ED8", "#7C2D83", "#B45309"];
function chipColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return CHIP_COLORS[h % CHIP_COLORS.length];
}

export function LoyaltyCardsScreen() {
  const navigation = useNavigation<any>();
  const { account, setLoyaltyCards } = useAccount();
  const { showToast } = useToast();

  const cards = account?.loyaltyCards ?? [];
  const [adding, setAdding] = useState(cards.length === 0);
  const [name, setName] = useState("");
  const [number, setNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function addCard() {
    setError("");
    if (!name.trim()) return setError("Give the card a store or brand name.");
    if (!number.trim()) return setError("Enter the number printed on the card.");

    const next: LoyaltyCard[] = [
      ...cards,
      { id: cardId(), name: name.trim(), number: number.trim(), addedAtMs: Date.now() },
    ];
    setBusy(true);
    try {
      await setLoyaltyCards(next);
      // Cleared so the form is immediately ready for the next card — adding
      // several in a row is the common case, which is why the form stays
      // open rather than closing on each save.
      setName("");
      setNumber("");
      showToast(`${next[next.length - 1].name} added`);
    } catch {
      setError("Couldn't save that card — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function confirmRemove(card: LoyaltyCard) {
    Alert.alert("Remove card?", `${card.name} will be removed from your account.`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: async () => {
          try {
            await setLoyaltyCards(cards.filter((c) => c.id !== card.id));
            showToast(`${card.name} removed`);
          } catch {
            showToast("Couldn't remove that card — try again");
          }
        },
      },
    ]);
  }

  return (
    <SettingsScreenFrame
      title="Loyalty cards"
      onBack={() => navigation.goBack()}
      footer={
        adding ? (
          <View style={styles.footerRow}>
            <View style={styles.flex}>
              <GhostButton
                title="Close"
                disabled={busy}
                onPress={() => {
                  setAdding(false);
                  setName("");
                  setNumber("");
                  setError("");
                }}
              />
            </View>
            <View style={styles.flex}>
              <PrimaryButton title={busy ? "Adding…" : "Add card"} onPress={addCard} disabled={busy} />
            </View>
          </View>
        ) : (
          <PrimaryButton title="+ Add a loyalty card" onPress={() => setAdding(true)} />
        )
      }
    >
      <ErrorNote>{error}</ErrorNote>

      {adding && (
        <View style={styles.addForm}>
          <Text style={styles.addTitle}>New loyalty card</Text>
          <Field
            label="Store or brand"
            value={name}
            onChangeText={setName}
            autoCapitalize="words"
            placeholder="e.g. Tim Hortons"
          />
          <Field
            label="Card number"
            value={number}
            onChangeText={setNumber}
            placeholder="Digits on the card or barcode"
            autoCapitalize="characters"
          />
          <Text style={styles.addHint}>Add as many as you like — the form stays open. Close it when you're done.</Text>
        </View>
      )}

      {cards.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyGlyph}>🎟️</Text>
          <Text style={styles.emptyText}>No loyalty cards yet.</Text>
          <Text style={styles.emptySub}>Add the ones you carry so you always have the number with you.</Text>
        </View>
      ) : (
        cards.map((card) => (
          <View key={card.id} style={styles.card}>
            <View style={[styles.chip, { backgroundColor: chipColor(card.name) }]}>
              <Text style={styles.chipText}>{card.name.slice(0, 2).toUpperCase()}</Text>
            </View>
            <View style={styles.cardMeta}>
              <Text style={styles.cardName} numberOfLines={1}>
                {card.name}
              </Text>
              <Text style={styles.cardNumber} numberOfLines={1}>
                {card.number}
              </Text>
            </View>
            <Pressable
              onPress={() => confirmRemove(card)}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${card.name}`}
              style={({ pressed }) => [styles.remove, pressed && styles.removePressed]}
            >
              <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
                <Path d="M6 6l12 12M18 6 6 18" stroke={colors.muted2} strokeWidth={2.2} strokeLinecap="round" />
              </Svg>
            </Pressable>
          </View>
        ))
      )}

      {cards.length > 0 && (
        <SectionNote>
          Cards are stored on your account only. Nothing is shared with a merchant unless you show it yourself.
        </SectionNote>
      )}
    </SettingsScreenFrame>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  footerRow: { flexDirection: "row", gap: 9 },
  addForm: {
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderColor: colors.teal,
    borderRadius: 15,
    backgroundColor: colors.amberTint2,
    padding: 14,
    marginBottom: 14,
  },
  addTitle: { fontFamily: fonts.displayBold, fontSize: text.body, color: colors.navy, marginBottom: 11 },
  addHint: { fontFamily: fonts.bodyRegular, fontSize: text.caption, color: colors.muted, lineHeight: 16 },

  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 14,
    padding: 13,
    marginBottom: 10,
  },
  chip: { width: 42, height: 30, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  chipText: { fontFamily: fonts.displayBold, fontSize: text.caption, color: "#fff" },
  cardMeta: { flex: 1, minWidth: 0 },
  cardName: { fontFamily: fonts.bodySemibold, fontSize: text.body, color: colors.navy },
  cardNumber: { fontFamily: fonts.bodyRegular, fontSize: text.small, color: colors.muted, marginTop: 2, letterSpacing: 0.5 },
  remove: { padding: 5, borderRadius: 8 },
  removePressed: { backgroundColor: colors.dangerTint },

  empty: { alignItems: "center", paddingVertical: 34, paddingHorizontal: 20 },
  emptyGlyph: { fontSize: text.display, marginBottom: 9 },
  emptyText: { fontFamily: fonts.bodySemibold, fontSize: text.body, color: colors.navy },
  emptySub: { fontFamily: fonts.bodyRegular, fontSize: text.small, color: colors.muted, textAlign: "center", marginTop: 4, lineHeight: 18 },
});
