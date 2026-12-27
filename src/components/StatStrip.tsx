import React from "react";
import { text } from "@/theme/type";
import { LinearGradient } from "expo-linear-gradient";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, { Circle, Path } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useAmountVisibility } from "@/components/AmountVisibility";
import { CARD_RADIUS, Sheen } from "@/components/Glass";

interface Props {
  invoiceCount: number;
  totalTracked: string;
  totalTrackedMasked: string;
  monthLabel: string;
  trendPercent: number;
}

export function StatStrip({ invoiceCount, totalTracked, totalTrackedMasked, monthLabel, trendPercent }: Props) {
  const { hidden, toggle } = useAmountVisibility();
  const isDown = trendPercent < 0;

  return (
    <LinearGradient
      colors={[colors.navy, "#123A63", colors.tealDark]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      locations={[0, 0.62, 1]}
      style={styles.strip}
    >
      <Sheen radius={CARD_RADIUS} />
      <View style={styles.top}>
        <Text style={styles.label}>THIS MONTH</Text>
        <Pressable
          onPress={toggle}
          accessibilityRole="button"
          accessibilityLabel="Show or hide amounts"
          style={[styles.visToggle, hidden && styles.visToggleActive]}
        >
          {hidden ? (
            <Svg width={11} height={11} viewBox="0 0 24 24" fill="none">
              <Path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z" stroke="#052B26" strokeWidth={1.9} strokeLinejoin="round" />
              <Circle cx="12" cy="12" r="3" stroke="#052B26" strokeWidth={1.9} />
              <Path d="M4 20 20 4" stroke="#052B26" strokeWidth={1.9} strokeLinecap="round" />
            </Svg>
          ) : (
            <Svg width={11} height={11} viewBox="0 0 24 24" fill="none">
              <Path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z" stroke="#fff" strokeWidth={1.9} strokeLinejoin="round" />
              <Circle cx="12" cy="12" r="3" stroke="#fff" strokeWidth={1.9} />
            </Svg>
          )}
        </Pressable>
      </View>

      <View style={styles.row}>
        <View style={styles.stat}>
          <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
            {hidden ? "•••" : String(invoiceCount)}
          </Text>
          <Text style={styles.statLabel} numberOfLines={2}>
            {monthLabel.toUpperCase()} - INVOICES
          </Text>
        </View>
        <View style={[styles.stat, styles.statDivider]}>
          <Text style={styles.statValue} numberOfLines={1} adjustsFontSizeToFit>
            {hidden ? totalTrackedMasked : totalTracked}
          </Text>
          <Text style={styles.statLabel} numberOfLines={2}>
            {monthLabel.toUpperCase()} - TOTAL SPEND
          </Text>
        </View>
        <View style={styles.spacer} />
        <View style={[styles.trend, isDown && styles.trendDown]}>
          <Svg width={7.6} height={7.6} viewBox="0 0 24 24" fill="none">
            <Path
              d={isDown ? "M4 8 10 14 14 10 20 18" : "M4 16 10 10 14 14 20 6"}
              stroke={isDown ? colors.dangerSoft : "#8FF4E3"}
              strokeWidth={3}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
          <Text style={[styles.trendText, isDown && styles.trendTextDown]}>
            {trendPercent > 0 ? "+" : ""}
            {trendPercent}%
          </Text>
        </View>
      </View>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  // paddingTop/paddingBottom trimmed by 2.2 each (4.4 total) to exactly
  // offset the eye button growing by that same amount below — keeps the
  // banner's own height unchanged even though the button inside it grows.
  strip: {
    marginHorizontal: 13.5,
    marginTop: 8.1,
    borderRadius: CARD_RADIUS,
    paddingHorizontal: 9.5,
    paddingTop: 5.9,
    paddingBottom: 7.3,
  },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6.8 },
  label: {
    fontFamily: fonts.bodyBold,
    fontSize: text.tag,
    letterSpacing: 1.4,
    color: colors.gold,
  },
  // +25% on its own, per explicit request — banner height compensated
  // above in `strip`, not left to grow along with it.
  visToggle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "rgba(255,255,255,0.16)",
    alignItems: "center",
    justifyContent: "center",
  },
  visToggleActive: { backgroundColor: colors.teal },
  row: { flexDirection: "row", alignItems: "center" },
  // flexShrink + minWidth: 0 let a stat block actually shrink instead of
  // forcing the row to overflow — combined with numberOfLines + adjusts-
  // FontSizeToFit on statValue in the JSX, a wide total (₹1,45,230-style)
  // shrinks itself down rather than pushing the trend pill off-screen.
  stat: { gap: 2, flexShrink: 1, minWidth: 0 },
  statDivider: {
    marginLeft: 10.8,
    paddingLeft: 10.8,
    borderLeftWidth: 1,
    borderLeftColor: "rgba(255,255,255,0.18)",
  },
  // Pulled back a little from the full app-wide scale (18 -> 21 was every
  // other value's ratio) — this is the widest, riskiest text in the strip
  // (a comma-formatted rupee total in bold), and the shrink safety above is
  // a fallback, not the primary fit strategy. Scaled down another 10%, then
  // another 25% on top of that, both per request.
  // +25% (no percentage was specified, matching the figure used elsewhere
  // in this same request) so the invoice count and total-spend numbers are
  // actually easy to read at a glance.
  statValue: {
    fontFamily: fonts.displayBold,
    fontSize: text.callout,
    color: "#fff",
    fontVariant: ["tabular-nums"],
  },
  // numberOfLines={2} in the JSX (not 1) — "<MON> - INVOICES"/"<MON> - TOTAL
  // SPEND" is exactly long enough to ellipsize at this width once the stat
  // block above has shrunk for a wide total; wrapping to a second line
  // keeps every word readable instead of clipping it. adjustsFontSizeToFit
  // doesn't fix this the way it does for statValue — react-native-web
  // doesn't implement it at all, and even natively the constraint here is
  // the shrunk container width, not the font size.
  statLabel: {
    fontFamily: fonts.bodyMedium,
    fontSize: text.caption,
    lineHeight: 9.5,
    color: "rgba(255,255,255,0.68)",
  },
  spacer: { flex: 1, minWidth: 8 },
  // flexShrink: 0 — this pill should never get squeezed into unreadable
  // text; the stat blocks give up room first.
  // Trend pill sized up 25% on its own, on top of everything else — this
  // field specifically, not the rest of the strip, per explicit request.
  trend: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3.8,
    flexShrink: 0,
    backgroundColor: "rgba(0,194,168,0.22)",
    borderWidth: 1,
    borderColor: "rgba(0,194,168,0.5)",
    paddingHorizontal: 6.8,
    paddingVertical: 4.3,
    borderRadius: 999,
  },
  trendText: {
    fontFamily: fonts.bodyBold,
    fontSize: text.caption, // 7.8 (prior sizing pass) -> +25%, this field only
    color: "#fff",
    fontVariant: ["tabular-nums"],
  },
  trendDown: {
    backgroundColor: "rgba(248,113,113,0.2)",
    borderColor: "rgba(248,113,113,0.5)",
  },
  // White regardless of direction — matches trendText above, requested
  // explicitly rather than keeping the down-state in a softer red.
  trendTextDown: { color: "#fff" },
});
