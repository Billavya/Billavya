import React, { useEffect, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import QRCode from "react-native-qrcode-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useProfileId } from "@/utils/profileId";
import { useDynamicQr, formatRemaining, REFRESH_LEAD_MS } from "@/utils/dynamicQr";
import { useAccount } from "@/utils/account";
import { usePendingCharge, resolvePendingCharge, formatCents } from "@/utils/pendingCharge";
import { LOCALE } from "@/config/locale";

interface Props {
  visible: boolean;
  onClose: () => void;
}

/** Quick-access sheet for your own Avyaya QR — one tap from anywhere, for handing to a checkout. */
export function QuickQrModal({ visible, onClose }: Props) {
  const { id, qrValue } = useProfileId();
  const { account } = useAccount();
  // 34 was a guessed constant matching typical notched-iPhone home-indicator
  // insets — replaced with the device's real value so it's correct on every
  // device instead of by coincidence on some of them.
  const insets = useSafeAreaInsets();

  // Only asks the backend when the sheet is open AND the account opted in —
  // the backend re-checks the flag itself, this just avoids pointless calls.
  const dynamic = useDynamicQr(visible && !!account?.dynamicQr);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!visible) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [visible]);

  // An account opted into rotating codes must NEVER silently fall back to the
  // permanent one. That fallback is how a Flex came to scan AVY-2ZK4-HNRP on
  // 4 Dec and log "dynamic QR not matched (static_id)" while the app was
  // minting valid aliases at the same moment — the privacy property was off
  // and nothing said so. Accounts not opted in still get the static code,
  // which is the only one they have.
  const wantsDynamic = !!account?.dynamicQr;
  const shownValue = wantsDynamic ? dynamic?.qrValue ?? null : qrValue;
  const minting = wantsDynamic && !dynamic;

  // The merchant's scan opens a charge server-side; this arrives over the
  // Firestore connection the app already holds, so the sheet flips without a
  // push notification and without the customer touching anything.
  const charge = usePendingCharge(visible, id);
  const [declining, setDeclining] = useState(false);
  const [declined, setDeclined] = useState(false);
  const [walletNote, setWalletNote] = useState(false);

  // Which wallet this device could use. Apple requires the Apple Pay button be
  // hidden outright where it cannot be used, so this is a real check, not
  // decoration — and on a device with no wallet, "Pay at the counter" is the
  // customer's only route and must read as a normal choice, not a cancel.
  const wallet: "apple" | "google" | null =
    Platform.OS === "ios" ? "apple" : Platform.OS === "android" ? "google" : null;
  useEffect(() => {
    if (!visible) { setDeclined(false); setDeclining(false); setWalletNote(false); }
  }, [visible]);

  const chargeLeft = charge ? Math.max(0, Math.ceil((charge.expiresAtMs - now) / 1000)) : 0;

  async function decline() {
    if (!charge || declining) return;
    setDeclining(true);
    // Optimistic: the customer has made their choice and the queue is moving.
    // The server is still the authority — if the call fails the subscription
    // simply keeps the charge alive and the sheet comes back.
    const r = await resolvePendingCharge(charge.id, "dismiss");
    setDeclining(false);
    if (r.ok) setDeclined(true);
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={[styles.sheet, { paddingBottom: 22 + insets.bottom }]} onPress={() => {}}>
          <View style={styles.handle} />
          {charge && !declined ? (
            <>
              <Text style={styles.title}>{charge.merchant}</Text>
              <Text style={styles.subtitle}>Your bill is ready. Pay at the counter, or tap below.</Text>

              <View style={styles.chargeCard}>
                {charge.lines.map((l, i) => (
                  <View key={`${l.label}-${i}`} style={styles.chargeLine}>
                    <Text style={styles.chargeLabel}>{l.label}</Text>
                    <Text style={[styles.chargeAmt, l.amountCents < 0 && styles.chargeSave]}>
                      {formatCents(l.amountCents, LOCALE.currencyCode, LOCALE.numberLocale)}
                    </Text>
                  </View>
                ))}
                <View style={styles.chargeTotalRow}>
                  <Text style={styles.chargeTotalLabel}>Total due</Text>
                  <Text style={styles.chargeTotal}>
                    {formatCents(charge.billCents, LOCALE.currencyCode, LOCALE.numberLocale)}
                  </Text>
                </View>
              </View>

              <Text style={styles.chargeExpiry}>
                {chargeLeft > 0 ? `Expires in 0:${String(chargeLeft).padStart(2, "0")}` : "Expired"}
              </Text>

              {wallet === "apple" && (
                <Pressable
                  style={[styles.walletBtn, styles.walletApple]}
                  onPress={() => setWalletNote(true)}
                  accessibilityRole="button"
                  accessibilityLabel="Pay with Apple Pay"
                >
                  <Text style={styles.walletAppleText}>&#63743;  Pay</Text>
                </Pressable>
              )}
              {wallet === "google" && (
                <Pressable
                  style={[styles.walletBtn, styles.walletGoogle]}
                  onPress={() => setWalletNote(true)}
                  accessibilityRole="button"
                  accessibilityLabel="Pay with Google Pay"
                >
                  <Text style={styles.walletGoogleText}>G Pay</Text>
                </Pressable>
              )}

              {walletNote && (
                <Text style={styles.walletNote}>
                  Card payment isn&apos;t switched on yet — please pay at the counter. Your
                  offer and points are already applied to the total.
                </Text>
              )}

              <Pressable
                style={styles.declineBtn}
                onPress={decline}
                disabled={declining}
                accessibilityRole="button"
                accessibilityLabel="Pay at the counter instead"
              >
                <Text style={styles.declineText}>
                  {declining ? "Telling the counter…" : "✕   Pay at the counter"}
                </Text>
              </Pressable>
            </>
          ) : declined ? (
            <>
              <Text style={styles.title}>Pay at the counter</Text>
              <Text style={styles.subtitle}>
                The till has been told. Your invoice still arrives here once the sale is closed.
              </Text>
            </>
          ) : (
          <>
          <Text style={styles.title}>Your Avyaya QR</Text>
          <Text style={styles.subtitle}>Show this at any partner checkout to receive the digital invoice.</Text>

          <View style={styles.qrWrap}>
            {id && shownValue ? (
              <QRCode value={shownValue} size={176} color={colors.navy} backgroundColor={colors.card} />
            ) : (
              <View style={[styles.qrPlaceholder, { width: 176, height: 176 }]}>
                <Text style={styles.qrPlaceholderText}>
                  {minting ? "Preparing your code…" : "Can't reach Billavya.\nCheck your connection."}
                </Text>
              </View>
            )}
          </View>

          {dynamic && (
            <Text style={styles.dynamicNote}>
              Dynamic code · refreshes in {formatRemaining(dynamic.expiresAtMs - REFRESH_LEAD_MS - now)}
            </Text>
          )}

          {/* The permanent Avyaya ID is deliberately NOT shown here. This sheet
              is held up to a cashier, so anything on it is readable by the
              merchant — which is exactly what the rotating code exists to
              prevent. Your own ID lives on the Profile screen, masked. */}
          </>
          )}

          <Pressable style={styles.button} onPress={onClose}>
            <Text style={styles.buttonText}>Done</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(11,37,69,0.45)", justifyContent: "flex-end" },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 22,
    paddingTop: 12,
    paddingBottom: 34,
    alignItems: "center",
  },
  handle: { width: 38, height: 4, borderRadius: 2, backgroundColor: colors.line, marginBottom: 14 },
  title: { fontFamily: fonts.displayBold, fontSize: 18, color: colors.navy },
  subtitle: {
    marginTop: 4,
    fontFamily: fonts.bodyRegular,
    fontSize: 13,
    lineHeight: 19,
    color: colors.muted,
    textAlign: "center",
    maxWidth: 260,
  },
  qrWrap: {
    marginTop: 18,
    padding: 14,
    backgroundColor: colors.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
  },
  dynamicNote: { marginTop: 10, fontFamily: fonts.bodySemibold, fontSize: 11, color: colors.tealDark },
  chargeCard: {
    width: "100%",
    marginTop: 16,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  chargeLine: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
  },
  chargeLabel: { fontFamily: fonts.bodyRegular, fontSize: 13.5, color: colors.muted, flexShrink: 1 },
  chargeAmt: { fontFamily: fonts.bodySemibold, fontSize: 13.5, color: colors.navy },
  chargeSave: { color: colors.tealDark },
  chargeTotalRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    paddingVertical: 13,
  },
  chargeTotalLabel: { fontFamily: fonts.bodyRegular, fontSize: 13.5, color: colors.muted },
  chargeTotal: { fontFamily: fonts.displayBold, fontSize: 25, color: colors.navy },
  chargeExpiry: { marginTop: 10, fontFamily: fonts.bodySemibold, fontSize: 11, color: colors.muted2 },
  walletBtn: {
    marginTop: 16,
    width: "100%",
    paddingVertical: 15,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  // Apple and Google both require their own button treatment; neither may be
  // restyled, which is why these are literal colours rather than theme tokens.
  walletApple: { backgroundColor: "#000000" },
  walletAppleText: { fontFamily: fonts.bodySemibold, fontSize: 16, color: "#FFFFFF" },
  walletGoogle: { backgroundColor: "#FFFFFF", borderWidth: 1, borderColor: "#DADCE0" },
  walletGoogleText: { fontFamily: fonts.bodySemibold, fontSize: 16, color: "#3C4043" },
  walletNote: {
    marginTop: 10,
    fontFamily: fonts.bodyRegular,
    fontSize: 12.5,
    lineHeight: 18,
    color: colors.muted,
    textAlign: "center",
  },
  declineBtn: {
    marginTop: 16,
    width: "100%",
    paddingVertical: 14,
    borderRadius: 13,
    borderWidth: 1.5,
    borderColor: colors.line,
    alignItems: "center",
  },
  declineText: { fontFamily: fonts.bodySemibold, fontSize: 14.5, color: colors.muted },
  qrPlaceholder: { alignItems: "center", justifyContent: "center", paddingHorizontal: 16 },
  qrPlaceholderText: {
    fontFamily: fonts.bodyRegular,
    fontSize: 13,
    lineHeight: 19,
    color: colors.muted,
    textAlign: "center",
  },
  button: {
    marginTop: 20,
    width: "100%",
    paddingVertical: 13,
    borderRadius: 13,
    backgroundColor: colors.navy,
    alignItems: "center",
  },
  buttonText: { fontFamily: fonts.bodySemibold, fontSize: 14.5, color: "#fff" },
});
