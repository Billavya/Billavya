import React, { useState } from "react";
import { text } from "@/theme/type";
import { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { QuickQrModal } from "@/components/QuickQrModal";
import { Glass, IS_IOS, material } from "@/components/Glass";

// Inactive tabs were INACTIVE (#C3B2B7), about 1.9:1 on white — below
// what most people can read comfortably. muted passes on glass and on the
// Android surface alike.
const INACTIVE = colors.muted;

/** Height of the floating glass bar on iPhone. */
export const IOS_BAR_HEIGHT = 64;

/**
 * How much room a tab screen's scrolling content should leave at its
 * bottom. On iPhone the glass bar floats over the content — that is what
 * lets things scroll visibly underneath it — so the last row needs space to
 * clear it. On Android the bar sits below the content and takes its own
 * space, so nothing extra is needed.
 */
export function useTabBarInset(): number {
  const insets = useSafeAreaInsets();
  return IS_IOS ? IOS_BAR_HEIGHT + iosBarGap(insets.bottom) + 16 : 0;
}
function iosBarGap(bottomInset: number) {
  // Sit just above the home indicator; on phones without one, a little air.
  return Math.max(bottomInset - 10, 10);
}

const ICONS: Record<string, (active: boolean) => React.ReactNode> = {
  Home: (active) => (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Path d="M4 11 12 4l8 7" stroke={active ? colors.tealDark : INACTIVE} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      <Path d="M6 10v9a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-9" stroke={active ? colors.tealDark : INACTIVE} strokeWidth={2} strokeLinejoin="round" />
    </Svg>
  ),
  Insights: (active) => (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Path d="M4 19V11M10 19V5M16 19v-7M20 19V9" stroke={active ? colors.tealDark : INACTIVE} strokeWidth={2} strokeLinecap="round" />
    </Svg>
  ),
  Search: (active) => (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Circle cx="11" cy="11" r="7" stroke={active ? colors.tealDark : INACTIVE} strokeWidth={2} />
      <Path d="m20 20-3.5-3.5" stroke={active ? colors.tealDark : INACTIVE} strokeWidth={2} strokeLinecap="round" />
    </Svg>
  ),
  Folders: (active) => (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Path
        d="M3 8a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8Z"
        stroke={active ? colors.tealDark : INACTIVE}
        strokeWidth={2}
        strokeLinejoin="round"
      />
    </Svg>
  ),
  Profile: (active) => (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
      <Circle cx="12" cy="8" r="3.4" stroke={active ? colors.tealDark : INACTIVE} strokeWidth={2} />
      <Path d="M5 20c1.2-3.4 4-5 7-5s5.8 1.6 7 5" stroke={active ? colors.tealDark : INACTIVE} strokeWidth={2} strokeLinecap="round" />
    </Svg>
  ),
};

// Search is no longer a tab: it opens from the search box on Home.
const LEFT_TABS = ["Home", "Insights"];
const RIGHT_TABS = ["Folders", "Profile"];

// The "Folders" route/screen is unchanged — only its bottom-bar label reads "Special".
const TAB_LABELS: Record<string, string> = { Folders: "Special" };

export function CustomTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  const [qrOpen, setQrOpen] = useState(false);

  function renderTab(routeName: string) {
    const route = state.routes.find((r) => r.name === routeName);
    if (!route) return null;
    const index = state.routes.indexOf(route);
    const isFocused = state.index === index;

    return (
      <Pressable
        key={route.key}
        accessibilityRole="button"
        accessibilityState={isFocused ? { selected: true } : {}}
        onPress={() => {
          const event = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
          if (!isFocused && !event.defaultPrevented) navigation.navigate(route.name);
        }}
        style={[styles.tab, IS_IOS && isFocused && styles.tabActiveIos]}
      >
        {/* Android's Material 3 bar shows the selected tab as a pill behind
            its icon; on iPhone the whole tab gets a lighter piece of glass. */}
        <View style={[styles.iconWrap, !IS_IOS && isFocused && styles.indicator]}>{ICONS[routeName]?.(isFocused)}</View>
        <Text style={[styles.tabLabel, isFocused && styles.tabLabelActive]} numberOfLines={1}>
          {TAB_LABELS[routeName] ?? routeName}
        </Text>
      </Pressable>
    );
  }

  function renderQrTab() {
    return (
      <Pressable
        key="qr"
        accessibilityRole="button"
        accessibilityLabel="Show your GiN QR code"
        onPress={() => setQrOpen(true)}
        style={styles.tab}
      >
        <View style={styles.qrBadge}>
          <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
            <Rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.2" stroke="#FFFFFF" strokeWidth={2} />
            <Rect x="14" y="3.5" width="6.5" height="6.5" rx="1.2" stroke="#FFFFFF" strokeWidth={2} />
            <Rect x="3.5" y="14" width="6.5" height="6.5" rx="1.2" stroke="#FFFFFF" strokeWidth={2} />
            <Rect x="14.5" y="14.5" width="2.2" height="2.2" rx="0.4" fill={colors.teal} />
            <Rect x="18.5" y="14.5" width="2.2" height="2.2" rx="0.4" fill={colors.teal} />
            <Rect x="14.5" y="18.5" width="2.2" height="2.2" rx="0.4" fill={colors.teal} />
            <Rect x="18.5" y="18.5" width="2.2" height="2.2" rx="0.4" fill={colors.teal} />
          </Svg>
        </View>
        <Text style={[styles.tabLabel, styles.qrLabel]}>QR</Text>
      </Pressable>
    );
  }

  const tabs = (
    <>
      {LEFT_TABS.map(renderTab)}
      {renderQrTab()}
      {RIGHT_TABS.map(renderTab)}
    </>
  );

  if (IS_IOS) {
    return (
      <View pointerEvents="box-none" style={[styles.wrapIos, { paddingBottom: iosBarGap(insets.bottom) }]}>
        <View style={styles.barShadowIos}>
          <Glass radius={IOS_BAR_HEIGHT / 2} style={styles.barIos}>
            {tabs}
          </Glass>
        </View>
        <QuickQrModal visible={qrOpen} onClose={() => setQrOpen(false)} />
      </View>
    );
  }

  return (
    <View style={[styles.wrapAndroid, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      <View style={styles.barAndroid}>{tabs}</View>
      <QuickQrModal visible={qrOpen} onClose={() => setQrOpen(false)} />
    </View>
  );
}

const styles = StyleSheet.create({
  // iPhone: a floating capsule of glass over the content.
  wrapIos: { position: "absolute", left: 0, right: 0, bottom: 0, paddingHorizontal: 18 },
  barShadowIos: {
    borderRadius: IOS_BAR_HEIGHT / 2,
    shadowColor: colors.navy,
    shadowOpacity: 0.18,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
  },
  barIos: {
    height: IOS_BAR_HEIGHT,
    paddingHorizontal: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
  },
  tabActiveIos: { backgroundColor: "rgba(255,255,255,0.6)" },
  // Android: Material 3's full-width navigation bar on a tonal surface.
  wrapAndroid: { backgroundColor: material.container, paddingTop: 10 },
  barAndroid: {
    height: 64,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-around",
  },
  tab: { alignItems: "center", justifyContent: "center", gap: 3, minWidth: 60, height: 54, borderRadius: 27, paddingHorizontal: 6 },
  iconWrap: { width: 56, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  indicator: { backgroundColor: material.indicator },
  tabLabel: { fontFamily: fonts.bodySemibold, fontSize: text.caption, color: INACTIVE },
  tabLabelActive: { color: colors.tealDark },
  qrBadge: {
    width: 34,
    height: 34,
    borderRadius: IS_IOS ? 17 : 12,
    backgroundColor: colors.navy,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: colors.navy,
    shadowOpacity: 0.3,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 3 },
    elevation: 3,
  },
  qrLabel: { color: colors.tealDark },
});
