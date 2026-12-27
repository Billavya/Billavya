import React, { useEffect, useRef } from "react";
import { text } from "@/theme/type";
import { Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { Folder, formatINR, maskDigits } from "@/data/folders";
import { FolderIcon } from "@/components/FolderIcon";
import { useAmountVisibility } from "@/components/AmountVisibility";
import { IS_IOS, material } from "@/components/Glass";
import { CountryCode } from "@/config/locale";

function subText(folder: Folder, hidden: boolean, country?: CountryCode, formatAmount?: (n: number) => string): string {
  const amount = formatAmount ? formatAmount(folder.amount) : formatINR(folder.amount, country);
  if (!hidden) return `${folder.count} · ${amount}`;
  return `${maskDigits(String(folder.count))} · ${maskDigits(amount)}`;
}

export interface FolderSpotlight {
  badgeLabel: "SPOTLIGHT" | "FESTIVAL";
}

/** Soft pulsing ring behind the folder icon, looping while a spotlight is active — same "glance-able, not flashing" treatment as the Peak-Hours Spotlight demo. */
function PulseRing({ color }: { color: string }) {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    anim.setValue(0);
    const loop = Animated.loop(
      Animated.timing(anim, { toValue: 1, duration: 2200, easing: Easing.out(Easing.ease), useNativeDriver: true })
    );
    loop.start();
    return () => loop.stop();
  }, [anim]);
  const scale = anim.interpolate({ inputRange: [0, 1], outputRange: [1, 1.4] });
  const opacity = anim.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0.55, 0.25, 0] });
  return (
    <Animated.View pointerEvents="none" style={[styles.pulseRing, { borderColor: color, opacity, transform: [{ scale }] }]} />
  );
}

interface CardProps {
  folder: Folder;
  onPress: () => void;
  spotlight?: FolderSpotlight | null;
  /** Whose currency `folder.amount` is in. Omitted: the home country. */
  country?: CountryCode;
  /** Travel view: spending abroad in this folder, e.g. "+ ₹8,400.00 in India". */
  extraLine?: string | null;
  /** Formats `folder.amount` when it's in a currency that isn't a country's, e.g. the Profile display currency. */
  formatAmount?: (n: number) => string;
}

/** Only these two folders are wired up to real, live campaign matching today — every other folder shows greyed-out and non-interactive until it is. */
const ACTIVE_FOLDERS = new Set(["Groceries", "Food"]);

export function FolderCard({ folder, onPress, spotlight, country, extraLine, formatAmount }: CardProps) {
  const { hidden } = useAmountVisibility();
  const festival = spotlight?.badgeLabel === "FESTIVAL";
  const isActive = ACTIVE_FOLDERS.has(folder.name);
  return (
    <Pressable
      style={({ pressed }) => [styles.card, pressed && isActive && styles.pressed, !isActive && styles.cardDisabled]}
      onPress={onPress}
      disabled={!isActive}
      accessibilityState={{ disabled: !isActive }}
    >
      <View style={styles.icon}>
        <FolderIcon name={folder.name} size={12.88} color={colors.gold} />
        {spotlight && <PulseRing color={festival ? colors.gold : colors.teal} />}
      </View>
      <View style={styles.meta}>
        {/* The badge sits in the name's own line, inside the card. It used to
            float off the icon's corner (top/right −7 on a 24pt icon), and a
            ~48pt "SPOTLIGHT" label hanging off a 24pt anchor spilled past the
            card's top and left edges onto whatever was next to it. The name
            shrinks and truncates first, so the badge always stays whole. */}
        <View style={styles.nameRow}>
          <Text style={styles.name} numberOfLines={1}>
            {folder.name}
          </Text>
          {spotlight && (
            <View style={[styles.spotlightBadge, festival && styles.spotlightBadgeFestival]}>
              <Text style={styles.spotlightBadgeText} numberOfLines={1}>
                {spotlight.badgeLabel}
              </Text>
            </View>
          )}
        </View>
        <Text style={styles.sub} numberOfLines={1}>
          {subText(folder, hidden, country, formatAmount)}
        </Text>
        {!!extraLine && (
          <Text style={styles.extra} numberOfLines={1}>
            {hidden ? maskDigits(extraLine) : extraLine}
          </Text>
        )}
      </View>
    </Pressable>
  );
}

interface RowProps {
  folder: Folder;
  onPress: () => void;
}

export function FolderRow({ folder, onPress }: RowProps) {
  const { hidden } = useAmountVisibility();
  return (
    <Pressable style={({ pressed }) => [styles.row, pressed && styles.pressed]} onPress={onPress}>
      <View style={[styles.icon, styles.rowIcon]}>
        <FolderIcon name={folder.name} size={18} color={colors.gold} />
      </View>
      <View style={styles.meta}>
        <Text style={[styles.name, styles.rowName]}>{folder.name}</Text>
        <Text style={[styles.sub, styles.rowSub]}>{subText(folder, hidden)}</Text>
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Sizes below are the original FolderCard values scaled up 12% (not a
  // fresh redesign) — keeps the same proportions/precision convention
  // already established here, just larger.
  card: {
    flex: 1,
    // Material 3 on Android: a tinted surface with no outline.
    backgroundColor: IS_IOS ? colors.card : material.containerLow,
    borderWidth: IS_IOS ? 1 : 0,
    borderColor: colors.line,
    borderRadius: IS_IOS ? 14 : 16,
    paddingVertical: 6.83,
    paddingHorizontal: 7.62,
    flexDirection: "row",
    alignItems: "center",
    gap: 6.83,
  },
  cardDisabled: { opacity: 0.45 },
  extra: { fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.tealDark, marginTop: 1 },
  row: {
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 14,
    paddingVertical: 11,
    paddingHorizontal: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  pressed: { borderColor: colors.teal },
  icon: {
    width: 24.19,
    height: 24.19,
    borderRadius: 7.62,
    backgroundColor: colors.navy,
    alignItems: "center",
    justifyContent: "center",
  },
  rowIcon: { width: 36, height: 36 },
  pulseRing: { position: "absolute", top: -2, left: -2, right: -2, bottom: -2, borderRadius: 8.8, borderWidth: 2 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  spotlightBadge: {
    flexShrink: 0,
    backgroundColor: colors.teal,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
    borderRadius: 999,
  },
  spotlightBadgeFestival: { backgroundColor: colors.gold },
  spotlightBadgeText: { fontFamily: fonts.bodyBold, fontSize: text.tag, color: "#fff", letterSpacing: 0.3 },
  meta: { flex: 1, minWidth: 0 },
  name: {
    flexShrink: 1,
    fontFamily: fonts.bodyBold,
    fontSize: text.caption,
    color: colors.navy2,
  },
  rowName: { fontSize: text.callout },
  sub: {
    marginTop: 1.57,
    fontFamily: fonts.bodyMedium,
    fontSize: text.caption,
    // Explicitly black, not colors.muted2 (too low-contrast against the
    // card's white background to read comfortably) — this is a local
    // override, not a change to the shared muted2 token, which is reused in
    // ~80 other places across the app that weren't reported as hard to read.
    color: "#000000",
  },
  rowSub: { fontSize: text.meta },
  chevron: {
    fontFamily: fonts.bodyBold,
    fontSize: text.heading,
    color: colors.muted2,
  },
});
