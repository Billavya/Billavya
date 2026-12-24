import React, { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import Svg, { Circle, Path } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { AppHeader } from "@/components/AppHeader";
import { StatStrip } from "@/components/StatStrip";
import { FolderCard } from "@/components/FolderCard";
import { Folder, formatINR, maskDigits } from "@/data/folders";
import { useAmountVisibility } from "@/components/AmountVisibility";
import { useToast } from "@/components/Toast";
import { useCombinedInvoices, CombinedInvoice } from "@/hooks/useCombinedInvoices";
import { useAccount } from "@/utils/account";
import { LiveInvoice } from "@/services/invoices";
import { CountryCode, LOCALES } from "@/config/locale";
import { CountryChips, CountryFilter, FLAG, useAboutTotal, useShowCountries } from "@/components/TravelBits";
import { useActiveSpotlights } from "@/hooks/useActiveSpotlights";
import { useTabBarInset } from "@/navigation/CustomTabBar";
import { CARD_RADIUS, Glass, IS_IOS, Sheen } from "@/components/Glass";

type SortKey = "default" | "amount" | "count" | "az";
const SORTS: { key: SortKey; label: string; cmp: ((a: Folder, b: Folder) => number) | null }[] = [
  { key: "default", label: "Default order", cmp: null },
  { key: "amount", label: "Sorted by highest spend", cmp: (a, b) => b.amount - a.amount },
  { key: "count", label: "Sorted by most invoices", cmp: (a, b) => b.count - a.count },
  { key: "az", label: "Sorted A to Z", cmp: (a, b) => a.name.localeCompare(b.name) },
];

export function HomeScreen() {
  const tabInset = useTabBarInset();
  const navigation = useNavigation<any>();
  const { showToast } = useToast();
  const [sortIndex, setSortIndex] = useState(0);

  const combined = useCombinedInvoices();
  const { invoices, homeCountry, byCountry, travel, travelling, currentlyAbroad } = combined;
  const aboutTotal = useAboutTotal();
  // The eye button on the stat strip hides amounts; the travel lines follow it.
  const { hidden } = useAmountVisibility();
  const money = (n: number, c: CountryCode) => (hidden ? maskDigits(formatINR(n, c)) : formatINR(n, c));

  // Travel view: All / home / each country visited this calendar year. Only
  // shown while `travelling`; snaps back to All when that country drops out
  // (e.g. on 1 January).
  const [chosenFilter, setFilter] = useState<CountryFilter>("All");
  // The eye beside the chips hides every country detail on this screen.
  const { show, visible: countriesVisible, toggle: toggleCountries } = useShowCountries(travelling);
  const filter: CountryFilter = show ? chosenFilter : "All";
  const travelCountries = useMemo(() => travel.map((t) => t.country), [travel]);
  useEffect(() => {
    if (chosenFilter !== "All" && chosenFilter !== homeCountry && !travelCountries.includes(chosenFilter)) setFilter("All");
  }, [chosenFilter, homeCountry, travelCountries]);
  // Which country's figures the strip and folder cards show. "All" shows
  // home, with spending abroad added as separate lines — never summed in.
  const viewCountry: CountryCode = filter === "All" ? homeCountry : filter;
  const view = byCountry[viewCountry] ?? combined;
  const { folders: allFolders, currentMonthCount, currentMonthAmount, trendPercent } = view;

  // Spending abroad per folder, shown as an extra line on each card in "All".
  const abroadLine = (folderName: string): string | null => {
    if (filter !== "All" || !show) return null;
    const parts = travel
      .map((t) => {
        const amt = byCountry[t.country]?.byFolder[folderName]?.amount ?? 0;
        return amt > 0 ? `+ ${formatINR(amt, t.country)} ${t.country}` : null;
      })
      .filter(Boolean);
    return parts.length ? parts.join(" · ") : null;
  };

  const startOfThisMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime();
  const { account } = useAccount();
  const name = account?.firstName ?? "there";

  const activeSpotlights = useActiveSpotlights();

  // Folders with at least one real (POS-pushed) invoice in the last 90 days —
  // used below to push folders nobody's actually used lately to the bottom
  // of the grid, independent of whatever sort mode is currently selected.
  // Only live invoices carry an exact timestamp to check, same convention as
  // last30Count below.
  const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;
  const recentFolderNames = useMemo(() => {
    const cutoff = Date.now() - NINETY_DAYS_MS;
    const set = new Set<string>();
    for (const inv of invoices) {
      if (filter !== "All" && inv.country !== filter) continue;
      if (inv.live && inv.detail && !inv.transferredTo && inv.detail.createdAtMs >= cutoff) {
        set.add(inv.folder);
      }
    }
    return set;
  }, [invoices, filter]);

  const folders = useMemo(() => {
    let list = allFolders;
    const cmp = SORTS[sortIndex].cmp;
    if (cmp) list = [...list].sort(cmp);
    // Stable partition on top of whatever order is above: folders used in
    // the last 90 days stay first (keeping their relative order), everything
    // else sinks to the bottom (also keeping its relative order).
    list = [...list].sort((a, b) => {
      const aRecent = recentFolderNames.has(a.name) ? 0 : 1;
      const bRecent = recentFolderNames.has(b.name) ? 0 : 1;
      return aRecent - bRecent;
    });
    return list;
  }, [allFolders, sortIndex, recentFolderNames]);

  // Count for the pinned "Latest Bills" folder tile below — the full list
  // itself lives on its own screen (LatestBillsScreen), which subscribes
  // independently, same pattern as FolderDetailScreen. Only live invoices
  // (pushed by a real POS) carry an exact timestamp (createdAtMs) to filter
  // by; transferred invoices are excluded, same as every other total here.
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  const last30Count = useMemo(() => {
    const cutoff = Date.now() - THIRTY_DAYS_MS;
    return invoices.filter(
      (inv): inv is CombinedInvoice & { detail: LiveInvoice } =>
        !!inv.live && !!inv.detail && !inv.transferredTo && inv.detail.createdAtMs >= cutoff
    ).length;
  }, [invoices]);

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <AppHeader />

      <FlatList
        data={folders}
        keyExtractor={(item) => item.name}
        numColumns={2}
        columnWrapperStyle={styles.gridRow}
        contentContainerStyle={[styles.gridContent, { paddingBottom: 12 + tabInset }]}
        renderItem={({ item }) => {
          const spot = activeSpotlights.find((s) => s.category === item.name);
          return (
            <FolderCard
              folder={item}
              country={viewCountry}
              extraLine={abroadLine(item.name)}
              onPress={() => navigation.navigate("FolderDetail", { folderName: item.name })}
              spotlight={spot ? { badgeLabel: spot.badgeLabel } : undefined}
            />
          );
        }}
        ListHeaderComponent={
          <>
            <View style={styles.greeting}>
              <Text style={styles.greetingTitle}>Hi, {name ?? "there"}</Text>
              <Text style={styles.greetingSub}>Here's your spending, organized by folder.</Text>
            </View>

            {travelling && (
              <View style={styles.chipsRow}>
                <CountryChips
                  countries={[homeCountry, ...travelCountries]}
                  value={filter}
                  onChange={setFilter}
                  visible={countriesVisible}
                  onToggleVisible={toggleCountries}
                />
              </View>
            )}

            <StatStrip
              invoiceCount={currentMonthCount}
              totalTracked={formatINR(currentMonthAmount, viewCountry)}
              totalTrackedMasked={`${LOCALES[viewCountry].currencySymbol}••,•••`}
              monthLabel={new Date().toLocaleString("en-US", { month: "short" })}
              trendPercent={trendPercent}
            />

            {/* Spending abroad this month, in its own currency — never added
                into the home total above. */}
            {show &&
              filter === "All" &&
              travel
                .filter((t) => t.currentMonth.count > 0)
                .map((t) => {
                  const about = aboutTotal(
                    invoices.filter((i) => i.live && !i.transferredTo && i.country === t.country && (i.paidAtMs ?? 0) >= startOfThisMonth)
                  );
                  return (
                    <Pressable
                      key={t.country}
                      style={styles.abroadRow}
                      onPress={() => setFilter(t.country)}
                      accessibilityLabel={`Show only bills from ${t.country}`}
                    >
                      <Text style={styles.abroadText} numberOfLines={1}>
                        {FLAG[t.country]} {t.country} this month · {t.currentMonth.count} bill{t.currentMonth.count === 1 ? "" : "s"} ·{" "}
                        <Text style={styles.abroadAmt}>{money(t.currentMonth.amount, t.country)}</Text>
                        {about ? ` · ${about}` : ""}
                      </Text>
                    </Pressable>
                  );
                })}

            {/* Back home: each trip this year gets a card that opens just
                those bills. Not shown while the shopper is still there. */}
            {show &&
              filter === "All" &&
              travel
                .filter((t) => t.country !== currentlyAbroad)
                .map((t) => {
                  const about = aboutTotal(
                    invoices.filter((i) => i.live && !i.transferredTo && i.country === t.country && (i.paidAtMs ?? 0) >= t.firstMs)
                  );
                  const range = `${shortDate(t.firstMs)} to ${shortDate(t.lastMs)}`;
                  return (
                    <Pressable
                      key={`trip-${t.country}`}
                      style={styles.tripCard}
                      onPress={() =>
                        navigation.navigate("SearchResults", {
                          query: "",
                          categories: [],
                          city: null,
                          country: t.country,
                          fromMs: startOfDayMs(t.firstMs),
                          toMs: endOfDayMs(t.lastMs),
                          title: `${t.country} trip`,
                        })
                      }
                      accessibilityLabel={`${t.country} trip, ${t.thisYear.count} bills, ${range}`}
                    >
                      <View style={styles.tripTop}>
                        <Text style={styles.tripTitle}>
                          {FLAG[t.country]} {t.country} trip
                        </Text>
                        <Text style={styles.tripAmt}>{money(t.thisYear.amount, t.country)}</Text>
                      </View>
                      <View style={styles.tripTop}>
                        <Text style={styles.tripSub} numberOfLines={1}>
                          {range} · {t.thisYear.count} bill{t.thisYear.count === 1 ? "" : "s"}
                        </Text>
                        {!!about && <Text style={styles.tripSub}>{about}</Text>}
                      </View>
                    </Pressable>
                  );
                })}

            <View style={styles.searchRow}>
              {/* Opens the full search (stores, items, amounts, location,
                  dates, categories). This box used to filter only the folder
                  names below, while the real search sat on its own tab —
                  two searches that did different things. */}
              <Glass radius={CONTROL / 2} interactive style={styles.searchGlass}>
                <Pressable
                  style={styles.searchBox}
                  onPress={() => navigation.navigate("Search")}
                  accessibilityRole="search"
                  accessibilityLabel="Search invoices, stores, items and amounts"
                >
                  <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                    <Circle cx="11" cy="11" r="7" stroke={colors.muted} strokeWidth={2} />
                    <Path d="m20 20-3.5-3.5" stroke={colors.muted} strokeWidth={2} strokeLinecap="round" />
                  </Svg>
                  <Text style={styles.searchBoxText} numberOfLines={1}>
                    Search invoices, stores…
                  </Text>
                </Pressable>
              </Glass>
              <Pressable
                style={styles.sortBtn}
                accessibilityRole="button"
                accessibilityLabel="Change folder sort order"
                onPress={() => {
                  const next = (sortIndex + 1) % SORTS.length;
                  setSortIndex(next);
                  showToast(SORTS[next].label);
                }}
              >
                <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                  <Path
                    d="M7 4v16M7 4 3.5 7.5M7 4l3.5 3.5M17 20V4M17 20l3.5-3.5M17 20l-3.5-3.5"
                    stroke="#fff"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </Svg>
              </Pressable>
            </View>

            <Pressable style={styles.pinnedCard} onPress={() => navigation.navigate("LatestBills")}>
              <Sheen radius={CARD_RADIUS} />
              <View style={styles.pinnedIconWrap}>
                <Svg width={15.73} height={15.73} viewBox="0 0 24 24" fill="none">
                  <Circle cx="12" cy="12" r="9" stroke="#fff" strokeWidth={2} />
                  <Path d="M12 7v5l3.5 2" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
              </View>
              <View style={styles.pinnedMeta}>
                <Text style={styles.pinnedTitle}>Latest Bills</Text>
                <Text style={styles.pinnedSub}>
                  Last 30 days · {last30Count} invoice{last30Count === 1 ? "" : "s"}
                </Text>
              </View>
              <Svg width={11.55} height={11.55} viewBox="0 0 24 24" fill="none">
                <Path d="m9 6 6 6-6 6" stroke="#fff" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
              </Svg>
            </Pressable>

            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle}>Your Folders</Text>
              <Text style={styles.sectionCount}>
                {allFolders.length} folders
              </Text>
            </View>
          </>
        }
      />
    </SafeAreaView>
  );
}

function shortDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
function startOfDayMs(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}
function endOfDayMs(ms: number): number {
  return startOfDayMs(ms) + 24 * 60 * 60 * 1000 - 1;
}

/** Height of the search box and sort button: 40 on iPhone, Material's 48 on Android. */
const CONTROL = IS_IOS ? 40 : 48;

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.appBg },
  greeting: { paddingHorizontal: 15, paddingTop: 9 },
  greetingTitle: { fontFamily: fonts.displayBold, fontSize: 16.1, color: colors.navy },
  greetingSub: { fontFamily: fonts.bodyRegular, fontSize: 10.1, color: colors.muted, marginTop: 1.5 },
  // A glass capsule on iPhone, a Material search bar on Android. Both are
  // a comfortable tap target with readable 14pt text (it was 30pt tall
  // with 10pt text, below Apple's 11pt floor).
  searchGlass: { flex: 1, height: CONTROL },
  searchBox: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14 },
  searchBoxText: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: 14, color: colors.muted },
  searchRow: { flexDirection: "row", gap: 8, paddingHorizontal: 15, marginTop: 10 },
  sortBtn: {
    width: CONTROL,
    height: CONTROL,
    borderRadius: IS_IOS ? CONTROL / 2 : 16,
    backgroundColor: colors.navy,
    alignItems: "center",
    justifyContent: "center",
  },
  sectionHead: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    paddingHorizontal: 15,
    marginTop: 12,
    marginBottom: 4.5,
  },
  sectionTitle: { fontFamily: fonts.displayBold, fontSize: 12, color: colors.navy },
  sectionCount: { fontFamily: fonts.bodyMedium, fontSize: 9, color: colors.muted2 },
  // Sizes below are the original "Latest Bills" pinned-card values scaled
  // up 10% (not a fresh redesign) — same proportions, just larger.
  pinnedCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9.9,
    marginHorizontal: 15,
    marginTop: 12,
    padding: 11.55,
    backgroundColor: colors.navy,
    borderRadius: CARD_RADIUS,
    shadowColor: colors.navy,
    shadowOpacity: 0.3,
    shadowRadius: 9.9,
    shadowOffset: { width: 0, height: 4.95 },
  },
  pinnedIconWrap: {
    width: 33,
    height: 33,
    borderRadius: 9.9,
    backgroundColor: "rgba(255,255,255,0.14)",
    alignItems: "center",
    justifyContent: "center",
  },
  pinnedMeta: { flex: 1, minWidth: 0 },
  pinnedTitle: { fontFamily: fonts.displayBold, fontSize: 12.43, color: "#fff" },
  pinnedSub: { marginTop: 1.65, fontFamily: fonts.bodyMedium, fontSize: 9.46, color: "rgba(255,255,255,0.7)" },
  // The spotlight badge now sits inside its card (FolderCard nameRow), so
  // nothing pokes above the first row any more; the top padding is spacing.
  gridContent: { paddingHorizontal: 15, paddingTop: 8, paddingBottom: 12, gap: 6 },
  gridRow: { gap: 6 },
  chipsRow: { marginTop: 10, marginHorizontal: -15 },
  abroadRow: { marginHorizontal: 15, marginTop: 8, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12, backgroundColor: colors.tealTint },
  abroadText: { fontFamily: fonts.bodyMedium, fontSize: 11.5, color: colors.navy2 },
  abroadAmt: { fontFamily: fonts.bodyBold, color: colors.navy },
  tripCard: {
    marginHorizontal: 15,
    marginTop: 10,
    padding: 12,
    borderRadius: CARD_RADIUS,
    backgroundColor: colors.navy2,
    gap: 3,
  },
  tripTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: 10 },
  tripTitle: { fontFamily: fonts.displayBold, fontSize: 13, color: "#fff" },
  tripAmt: { fontFamily: fonts.displayBold, fontSize: 13, color: "#fff", fontVariant: ["tabular-nums"] },
  tripSub: { fontFamily: fonts.bodyMedium, fontSize: 10.5, color: "rgba(255,255,255,0.75)", flexShrink: 1 },
});
