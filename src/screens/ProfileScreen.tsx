import React, { useState } from "react";
import { text } from "@/theme/type";
import { Alert, LayoutAnimation, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, UIManager, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import QRCode from "react-native-qrcode-svg";
import Svg, { Circle, Path } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useToast } from "@/components/Toast";
import { useProfileId } from "@/utils/profileId";
import { useAccount } from "@/utils/account";
import { formatDeviceLabel } from "@/utils/device";
import { buildLabel, useUpdateCheck } from "@/utils/updateCheck";
import { LOCALES, useLocaleCountry } from "@/config/locale";
import { CURRENCIES, setDisplayCurrency, useFx } from "@/services/fxRates";
import { CurrencyPickerModal } from "@/components/CurrencyPickerModal";
import { useTabBarInset } from "@/navigation/CustomTabBar";

if (Platform.OS === "android" && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

/** "ksphanindra@gmail.com" -> "ks*********@gmail.com" — keeps the domain
 *  (useful to recognize the account at a glance) but hides the rest of the
 *  local part so a shoulder-surfer can't read the full address straight off
 *  this screen. The real email still appears in the Log out confirmation,
 *  where showing it is the whole point. */
function maskEmail(email: string): string {
  const at = email.indexOf("@");
  if (at <= 0) return email;
  const local = email.slice(0, at);
  const domain = email.slice(at);
  const visible = local.slice(0, 2);
  const hiddenCount = Math.max(local.length - visible.length, 3);
  return visible + "*".repeat(hiddenCount) + domain;
}

/** "AVY-2ZK4-HNRP" -> "AVY-••••-••••". Keeps the prefix so the code is still
 *  recognizable as an Avyaya ID, hides both payload groups. Anything that
 *  isn't the expected shape is masked wholesale rather than half-exposed. */
function maskAvyayaId(id: string): string {
  const m = /^([A-Z]{3})-([A-Z0-9]{4})-([A-Z0-9]{4})$/i.exec(id.trim());
  if (!m) return "••••••••";
  return `${m[1].toUpperCase()}-••••-••••`;
}

// Rows that open a real screen. "Account details" used to sit in TOP_ROWS
// firing a "not built in this preview" toast; it is now Personal details and
// actually works, so it moved out of the placeholder list.
const NAV_ROWS: { label: string; route: string; glyph: string }[] = [
  { label: "Personal details", route: "PersonalDetails", glyph: "👤" },
  { label: "Loyalty cards", route: "LoyaltyCards", glyph: "🎟️" },
];
const TOP_ROWS: { label: string; value?: string }[] = [{ label: "Notifications" }];
const BOTTOM_ROWS: { label: string; value?: string }[] = [
  { label: "Appearance", value: "Light" },
  { label: "Export & backup" },
  { label: "Help & support" },
];

const FLAG: Record<string, string> = { India: "🇮🇳", Canada: "🇨🇦" };

/** Eye glyph for the identity reveals — `off` draws the struck-through
 *  variant, matching StatStrip's amount toggle so one gesture means one
 *  thing across the app. */
function EyeIcon({ off }: { off: boolean }) {
  return (
    <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
      <Path
        d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z"
        stroke={colors.muted2}
        strokeWidth={1.9}
        strokeLinejoin="round"
      />
      <Circle cx="12" cy="12" r="3" stroke={colors.muted2} strokeWidth={1.9} />
      {off && <Path d="M4 20 20 4" stroke={colors.muted2} strokeWidth={1.9} strokeLinecap="round" />}
    </Svg>
  );
}

export function ProfileScreen() {
  const tabInset = useTabBarInset();
  const navigation = useNavigation<any>();
  const { showToast } = useToast();
  const { id, qrValue } = useProfileId();
  const { account, setDynamicQr, logout } = useAccount();
  const [showId, setShowId] = useState(false);
  // Per-field reveals for the identity block. Deliberately component state,
  // not persisted: a reveal lasts while you're looking at the screen and is
  // gone next time, which is the point of masking them at all.
  const [showEmail, setShowEmail] = useState(false);
  const [showIdText, setShowIdText] = useState(false);
  const activeCountry = useLocaleCountry();
  // Travel view: the estimate switch only appears once there are bills from
  // another country in the last 12 months.
  // Profile → Show amounts in: the currency every total and bill is shown in,
  // across all countries (each bill converted at its own day's rate). Null
  // means the home currency chosen at sign-up.
  const { displayCode } = useFx();
  const homeCode = LOCALES[activeCountry].currencyCode;
  const shownCode = displayCode ?? homeCode;
  const shown = CURRENCIES.find((c) => c.code === shownCode);
  const [currencyPickerOpen, setCurrencyPickerOpen] = useState(false);
  const { checking: checkingUpdate, checkForUpdateNow: runUpdateCheck } = useUpdateCheck();

  function checkForUpdateNow() {
    return runUpdateCheck(() => showToast("Update found — restarting…"));
  }
  const displayName = account ? `${account.firstName} ${account.lastName}` : "Generating…";
  const cardCount = account?.loyaltyCards?.length ?? 0;
  const initial = account?.firstName?.[0]?.toUpperCase() ?? "?";

  function toggleId() {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setShowId((v) => !v);
  }


  function confirmLogout() {
    Alert.alert(
      "Log out?",
      `You'll need your User ID or email (${account?.email ?? ""}) and password to log back in. You'll stay logged in indefinitely otherwise — this is the only way to sign out.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Log out", style: "destructive", onPress: () => logout() },
      ]
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <ScrollView contentContainerStyle={[styles.scrollContent, { paddingBottom: 24 + tabInset }]}>
        <Pressable
          style={({ pressed }) => [styles.avatar, pressed && styles.avatarPressed]}
          onPress={toggleId}
          accessibilityRole="button"
          accessibilityLabel={showId ? "Hide your GiN ID" : "Show your GiN ID"}
        >
          <Text style={styles.avatarText}>{initial}</Text>
        </Pressable>
        <Text style={styles.tapHint}>{showId ? "Tap to hide your ID" : "Tap your initial to view your ID"}</Text>

        {showId && (
          <View style={styles.idCard}>
            <View style={styles.qrWrap}>
              {id ? (
                <QRCode value={qrValue} size={148} color={colors.navy} backgroundColor={colors.card} />
              ) : (
                <View style={[styles.qrWrap, { width: 148, height: 148 }]} />
              )}
            </View>
            <Text style={styles.idLabel}>YOUR GiN ID</Text>
            <Text style={styles.idValue}>{id ?? "Generating…"}</Text>
            <Text style={styles.idCaption}>Your permanent profile code. For checkouts, use the QR tab — that one rotates per transaction.</Text>
          </View>
        )}

        <View style={styles.identity}>
          <Text style={styles.name}>{displayName}</Text>

          {/* Email and Avyaya ID are masked by default, each with its own
              reveal. Previously the email was masked with NO way to read it
              back (awkward when you need to tell support which account you
              are), and the ID was only visible via the QR card above — so
              neither could be checked without either guessing or showing a
              scannable code. Revealing is per-field and resets on leaving
              the screen; nothing is persisted. */}
          {!!account?.email && (
            <Pressable
              style={styles.secretRow}
              onPress={() => setShowEmail((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel={showEmail ? "Hide your email address" : "Show your email address"}
            >
              <Text style={styles.email}>{showEmail ? account.email : maskEmail(account.email)}</Text>
              <EyeIcon off={showEmail} />
            </Pressable>
          )}

          {!!id && (
            <Pressable
              style={styles.secretRow}
              onPress={() => setShowIdText((v) => !v)}
              accessibilityRole="button"
              accessibilityLabel={showIdText ? "Hide your GiN ID" : "Show your GiN ID"}
            >
              <Text style={styles.idInline}>{showIdText ? id : maskAvyayaId(id)}</Text>
              <EyeIcon off={showIdText} />
            </Pressable>
          )}

          {account?.city && <Text style={styles.meta}>{account.city}</Text>}
          {account?.device && <Text style={styles.deviceMeta}>{formatDeviceLabel(account.device)}</Text>}
        </View>

        <View style={styles.list}>
          {NAV_ROWS.map((row) => (
            <Pressable
              key={row.route}
              style={styles.row}
              onPress={() => navigation.navigate(row.route)}
              accessibilityRole="button"
            >
              <View style={styles.rowIcon}>
                <Text style={styles.rowGlyph}>{row.glyph}</Text>
              </View>
              <Text style={styles.rowLabel}>{row.label}</Text>
              {row.route === "LoyaltyCards" && !!cardCount && <Text style={styles.rowValue}>{cardCount}</Text>}
              <Text style={styles.rowChevron}>›</Text>
            </Pressable>
          ))}

          {TOP_ROWS.map((row) => (
            <Pressable key={row.label} style={styles.row} onPress={() => showToast(`${row.label} isn't built in this preview.`)}>
              <View style={styles.rowIcon}>
                <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                  <Circle cx="12" cy="12" r="8" stroke={colors.navy} strokeWidth={1.8} />
                </Svg>
              </View>
              <Text style={styles.rowLabel}>{row.label}</Text>
              {row.value && <Text style={styles.rowValue}>{row.value}</Text>}
            </Pressable>
          ))}

          {/* Fixed: chosen at sign-up. Bills from other countries still show
              (the travel view), so there's no need to switch it. */}
          <View style={styles.row} accessible accessibilityLabel={`Home country ${activeCountry}, set when you signed up`}>
            <View style={styles.rowIcon}>
              <Text style={styles.rowFlag}>{FLAG[activeCountry]}</Text>
            </View>
            <View style={styles.rowLabelCol}>
              <Text style={styles.rowLabel}>Home country</Text>
              <Text style={styles.rowHint}>Set at sign-up. To change it, contact GiN support.</Text>
            </View>
            <Text style={styles.rowValue}>{activeCountry}</Text>
          </View>

          <Pressable
            style={styles.row}
            onPress={() => setCurrencyPickerOpen(true)}
            accessibilityRole="button"
            accessibilityLabel={`Show amounts in ${shown?.name ?? shownCode}. Change`}
          >
            <View style={styles.rowIcon}>
              <Text style={styles.rowFlag}>{shown?.symbol.trim() ?? shownCode}</Text>
            </View>
            <View style={styles.rowLabelCol}>
              <Text style={styles.rowLabel}>Show amounts in</Text>
              <Text style={styles.rowHint}>Bills from other countries convert at each day's rate.</Text>
            </View>
            <Text style={styles.rowValue}>{shownCode}</Text>
            <Text style={styles.rowChevron}>›</Text>
          </Pressable>

          {/* Rotating per-transaction QR — off by default. The backend only
              issues codes for accounts with this on (see issueTransactionQr),
              so flipping it here is the whole opt-in, nothing else to set up. */}
          <View style={styles.row}>
            <View style={styles.rowIcon}>
              <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                <Path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z" stroke={colors.navy} strokeWidth={1.6} strokeLinejoin="round" />
              </Svg>
            </View>
            <Text style={styles.rowLabel}>Dynamic QR (beta)</Text>
            <Switch
              value={!!account?.dynamicQr}
              onValueChange={(v) => {
                setDynamicQr(v);
                showToast(v ? "Dynamic QR on — your code now rotates every 10 minutes" : "Dynamic QR off — back to your static code");
              }}
              trackColor={{ true: colors.teal, false: colors.line }}
              accessibilityLabel="Toggle rotating per-transaction QR codes"
            />
          </View>

          {BOTTOM_ROWS.map((row) => (
            <Pressable key={row.label} style={styles.row} onPress={() => showToast(`${row.label} isn't built in this preview.`)}>
              <View style={styles.rowIcon}>
                <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                  <Circle cx="12" cy="12" r="8" stroke={colors.navy} strokeWidth={1.8} />
                </Svg>
              </View>
              <Text style={styles.rowLabel}>{row.label}</Text>
              {row.value && <Text style={styles.rowValue}>{row.value}</Text>}
            </Pressable>
          ))}

          <Pressable
            style={styles.row}
            onPress={() => navigation.navigate("ChangePassword")}
            accessibilityRole="button"
          >
            <View style={styles.rowIcon}>
              <Text style={styles.rowGlyph}>🔒</Text>
            </View>
            <Text style={styles.rowLabel}>Change password</Text>
            <Text style={styles.rowChevron}>›</Text>
          </Pressable>

          <Pressable style={styles.row} onPress={() => navigation.navigate("ContactUs")} accessibilityRole="button">
            <View style={styles.rowIcon}>
              <Text style={styles.rowGlyph}>💬</Text>
            </View>
            <Text style={styles.rowLabel}>Contact us</Text>
            <Text style={styles.rowChevron}>›</Text>
          </Pressable>

          <Pressable style={[styles.row, styles.logoutRow]} onPress={confirmLogout}>
            <View style={[styles.rowIcon, styles.logoutIcon]}>
              <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                <Path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" stroke={colors.dangerBright} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
              </Svg>
            </View>
            <Text style={styles.logoutLabel}>Log out</Text>
          </Pressable>
          <Text style={styles.logoutHint}>You'll stay logged in until you log out here — no automatic timeouts.</Text>
        </View>

        <Pressable onPress={checkForUpdateNow} disabled={checkingUpdate} hitSlop={10}>
          <Text style={styles.buildLabel}>
            {checkingUpdate ? "Checking for updates…" : buildLabel() + "  ·  tap to check for updates"}
          </Text>
        </Pressable>
      </ScrollView>

      <CurrencyPickerModal
        visible={currencyPickerOpen}
        current={shownCode}
        homeCode={homeCode}
        onClose={() => setCurrencyPickerOpen(false)}
        onSelect={(code) => {
          setCurrencyPickerOpen(false);
          setDisplayCurrency(code === homeCode ? null : code);
          showToast(`Showing amounts in ${code}`);
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.appBg },
  scrollContent: { alignItems: "center", paddingTop: 24, paddingBottom: 24 },
  avatar: {
    width: 72,
    height: 72,
    borderRadius: 20,
    backgroundColor: colors.tealTint,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 2,
    borderColor: "transparent",
  },
  avatarPressed: { borderColor: colors.teal },
  avatarText: { fontFamily: fonts.displayBold, fontSize: text.hero, color: colors.tealDark },
  tapHint: {
    marginTop: 8,
    fontFamily: fonts.bodyMedium,
    fontSize: text.small,
    color: colors.muted2,
  },
  idCard: {
    marginTop: 16,
    width: "100%",
    paddingHorizontal: 20,
    paddingVertical: 20,
    marginHorizontal: 20,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 18,
    alignItems: "center",
    maxWidth: 340,
  },
  qrWrap: {
    padding: 12,
    backgroundColor: colors.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.line,
  },
  idLabel: {
    marginTop: 14,
    fontFamily: fonts.bodySemibold,
    fontSize: text.tag,
    letterSpacing: 1.2,
    color: colors.muted2,
  },
  idValue: {
    marginTop: 4,
    fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }),
    fontSize: text.title,
    fontWeight: "700",
    color: colors.navy,
    letterSpacing: 1,
  },
  idCaption: {
    marginTop: 10,
    fontFamily: fonts.bodyRegular,
    fontSize: text.small,
    lineHeight: 18,
    color: colors.muted,
    textAlign: "center",
    maxWidth: 240,
  },
  identity: { alignItems: "center", marginTop: 18, marginBottom: 20 },
  name: { fontFamily: fonts.displayBold, fontSize: text.heading, color: colors.navy },
  email: { fontFamily: fonts.bodyMedium, fontSize: text.small, color: colors.muted2 },
  // hitSlop-ish padding so the eye is comfortably tappable without the row
  // growing enough to shift the block below it.
  secretRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3, paddingVertical: 2 },
  idInline: {
    fontFamily: Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" }),
    fontSize: text.small,
    letterSpacing: 0.6,
    color: colors.muted2,
  },
  meta: { fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.muted2, marginTop: 4 },
  deviceMeta: { fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.muted2, marginTop: 2 },
  list: { width: "100%", paddingHorizontal: 20, gap: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 14,
    padding: 13,
  },
  rowIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: colors.appBg,
    alignItems: "center",
    justifyContent: "center",
  },
  rowLabel: { fontFamily: fonts.bodySemibold, fontSize: text.body, color: colors.navy2 },
  rowLabelCol: { flex: 1, minWidth: 0 },
  rowHint: { marginTop: 1, fontFamily: fonts.bodyRegular, fontSize: text.caption, color: colors.muted },
  rowFlag: { fontSize: text.callout },
  rowGlyph: { fontSize: text.callout },
  rowChevron: { marginLeft: "auto", fontFamily: fonts.bodyMedium, fontSize: text.title, color: colors.muted2 },
  rowValue: { marginLeft: "auto", fontFamily: fonts.bodyMedium, fontSize: text.small, color: colors.muted2 },
  logoutRow: { marginTop: 6, borderColor: colors.dangerLine },
  logoutIcon: { backgroundColor: colors.dangerTint },
  logoutLabel: { fontFamily: fonts.bodySemibold, fontSize: text.body, color: colors.dangerBright },
  logoutHint: { marginTop: 8, fontFamily: fonts.bodyRegular, fontSize: text.caption, color: colors.muted2, textAlign: "center" },
  buildLabel: { marginTop: 22, fontFamily: fonts.bodyRegular, fontSize: text.caption, color: colors.muted2, opacity: 0.8, textAlign: "center", textDecorationLine: "underline" },
});
