import React, { useEffect, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import QRCode from "react-native-qrcode-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useProfileId } from "@/utils/profileId";
import { useDynamicQr, formatRemaining, REFRESH_LEAD_MS } from "@/utils/dynamicQr";
import { useAccount } from "@/utils/account";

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
    if (!dynamic) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [dynamic]);

  // An account opted into rotating codes must NEVER silently fall back to the
  // permanent one. That fallback is how a Flex came to scan AVY-2ZK4-HNRP on
  // 4 Dec and log "dynamic QR not matched (static_id)" while the app was
  // minting valid aliases at the same moment — the privacy property was off
  // and nothing said so. Accounts not opted in still get the static code,
  // which is the only one they have.
  const wantsDynamic = !!account?.dynamicQr;
  const shownValue = wantsDynamic ? dynamic?.qrValue ?? null : qrValue;
  const minting = wantsDynamic && !dynamic;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={[styles.sheet, { paddingBottom: 22 + insets.bottom }]} onPress={() => {}}>
          <View style={styles.handle} />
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
