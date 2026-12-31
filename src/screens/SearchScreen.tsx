import React, { useEffect, useMemo, useState } from "react";
import { control, text } from "@/theme/type";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation } from "@react-navigation/native";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { FOLDERS, formatINR } from "@/data/folders";
import { FolderIcon } from "@/components/FolderIcon";
import { useToast } from "@/components/Toast";
import { useCombinedInvoices } from "@/hooks/useCombinedInvoices";
import { DatePickerModal } from "@/components/DatePickerModal";
import { formatDDMonYYYY, parseDateLabel, startOfDay, endOfDay } from "@/utils/dateLabel";
import { CountryCode, LOCALE, LOCALES, useLocaleCountry } from "@/config/locale";
import { BillAmount, FLAG, useMoney, useShowCountries } from "@/components/TravelBits";
import { InvoiceDetailModal } from "@/components/InvoiceDetailModal";
import { LiveInvoice } from "@/services/invoices";
import { amountInRange, amountRange, cleanAmountTyping, invoiceMatchesQuery, parseAmountInput } from "@/utils/invoiceSearch";
import { Glass, IS_IOS } from "@/components/Glass";

/** Earliest date either field can be set to — nothing before Avyaya's own launch month. */
const EARLIEST_SEARCH_DATE = new Date(2026, 0, 1);

// Was "1st of the current calendar month" — looked broken right at a month
// boundary: on Oct 2, that default is a 2-day-wide window (Oct 1-2), so any
// invoice from late September (even yesterday-ish) silently fell outside it
// and the screen showed "0" even though the invoices were real and recent.
// A rolling 30-day lookback never resets to near-zero just because the
// calendar flipped a page.
function defaultFromDate(): Date {
  const d = new Date();
  d.setDate(d.getDate() - 30);
  return d;
}

function laterOf(a: Date, b: Date): Date {
  return a.getTime() > b.getTime() ? a : b;
}

/** "1250.5" → "1,250.50"; whole amounts without decimals. */
function fmtAmount(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
}

export function SearchScreen() {
  const navigation = useNavigation<any>();
  const { showToast } = useToast();
  const { invoices, markSeen, travel, travelling, homeCountry } = useCombinedInvoices();
  const { show: showCountries } = useShowCountries(travelling);
  const money = useMoney();
  // Travel view: the COUNTRY field cycles All countries / home / each country
  // visited in the last 12 months. For everyone else it just names the home country.
  const COUNTRY_OPTIONS: (CountryCode | null)[] = useMemo(
    () => (travelling ? [null, homeCountry, ...travel.map((t) => t.country)] : [homeCountry]),
    [travelling, homeCountry, travel]
  );
  const [countryIndex, setCountryIndex] = useState(0);
  const countryKey = COUNTRY_OPTIONS.join("|");
  useEffect(() => {
    setCountryIndex(0);
  }, [countryKey]);
  const selectedCountry: CountryCode | null = travelling ? COUNTRY_OPTIONS[countryIndex] ?? null : null;
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState<LiveInvoice | null>(null);
  const country = useLocaleCountry();
  // Only towns the customer has an actual transaction in show up here — not
  // a fixed per-country list. Every invoice already carries a `location`
  // (inferred from the merchant's address, see useCombinedInvoices.ts), and
  // `invoices` itself is already scoped to whichever country is currently
  // selected, so this naturally becomes "the towns you've actually spent in,
  // in the country you're currently viewing."
  const CITY_OPTIONS = useMemo(() => {
    const present = Array.from(
      new Set(invoices.filter((inv) => !selectedCountry || inv.country === selectedCountry).map((inv) => inv.location).filter(Boolean))
    ).sort();
    return ["All Cities", ...present];
  }, [invoices, selectedCountry]);
  const [query, setQuery] = useState("");
  const [cityIndex, setCityIndex] = useState(0);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [fromDate, setFromDate] = useState<Date>(defaultFromDate);
  const [toDate, setToDate] = useState<Date>(() => new Date());
  const [pickerOpen, setPickerOpen] = useState<"from" | "to" | null>(null);
  // Amount between ____ to ____ (typed text; either box may be empty).
  const [amountFrom, setAmountFrom] = useState("");
  const [amountTo, setAmountTo] = useState("");

  // A city index selected before (e.g. Calgary at index 3) would silently
  // point at a different, wrong city if the set of available towns changes
  // underneath it (country switch, or a new town shows up in real
  // transaction data) — reset to "All Cities" instead. Keyed off the actual
  // set of options, not just country, so it doesn't reset on every unrelated
  // invoice update.
  const cityOptionsKey = CITY_OPTIONS.join("|");
  useEffect(() => {
    setCityIndex(0);
  }, [cityOptionsKey]);

  const selectedCount = Object.keys(selected).length;
  const selectedCity = cityIndex === 0 ? null : CITY_OPTIONS[cityIndex];
  const rangeStartMs = startOfDay(fromDate).getTime();
  const rangeEndMs = endOfDay(toDate).getTime();
  const amountMin = parseAmountInput(amountFrom);
  const amountMax = parseAmountInput(amountTo);
  const amountShown = amountRange(amountMin, amountMax);
  // The selected country's currency; with all countries shown, each bill is compared in its own currency.
  const amountSymbol = selectedCountry ? LOCALES[selectedCountry].currencySymbol : LOCALE.currencySymbol;

  // The invoices the current query and filters select. Shown live under the
  // filters, and its length is the number on Apply Filters.
  const matches = useMemo(() => {
    return invoices.filter((inv) => {
      if (inv.transferredTo) return false; // transferred invoices aren't counted anywhere
      if (selectedCount && !selected[inv.folder]) return false;
      if (selectedCountry && inv.country !== selectedCountry) return false;
      if (selectedCity && inv.location !== selectedCity) return false;
      // The exact time paid when there is one: the date text often has no year.
      const ts = inv.paidAtMs ?? parseDateLabel(inv.date);
      if (ts != null && (ts < rangeStartMs || ts > rangeEndMs)) return false;
      if (!amountInRange(inv.amount, amountMin, amountMax)) return false;
      return invoiceMatchesQuery(inv, query);
    });
  }, [invoices, query, selected, selectedCount, selectedCity, selectedCountry, rangeStartMs, rangeEndMs, amountMin, amountMax]);
  const matchCount = matches.length;
  // Enough to see you're on the right track; the full list is one tap away.
  const PREVIEW_LIMIT = 20;

  function toggleCategory(name: string) {
    setSelected((prev) => {
      const next = { ...prev };
      if (next[name]) delete next[name];
      else next[name] = true;
      return next;
    });
  }

  function applyFilters() {
    navigation.navigate("SearchResults", {
      query,
      categories: Object.keys(selected),
      city: selectedCity,
      country: selectedCountry,
      fromMs: rangeStartMs,
      toMs: rangeEndMs,
      amountMin,
      amountMax,
    });
  }

  function clearAll() {
    setQuery("");
    setSelected({});
    setCityIndex(0);
    setCountryIndex(0);
    setFromDate(defaultFromDate());
    setToDate(new Date());
    setAmountFrom("");
    setAmountTo("");
  }

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        {/* Search opens from the search box on Home now, not from a tab, so
            it needs its own way back. */}
        {navigation.canGoBack() && (
          <Pressable
            style={styles.backBtn}
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
            accessibilityLabel="Back to Home"
            hitSlop={6}
          >
            <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
              <Path d="M15 5 8 12l7 7" stroke={colors.navy} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
          </Pressable>
        )}
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Search</Text>
          <Text style={styles.subtitle}>Find any invoice in seconds.</Text>
        </View>
      </View>

      <Glass radius={FIELD_H / 2} style={styles.searchGlass}>
      <View style={styles.searchActive}>
        <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
          <Circle cx="11" cy="11" r="7" stroke={colors.navy2} strokeWidth={2} />
          <Path d="m20 20-3.5-3.5" stroke={colors.navy2} strokeWidth={2} strokeLinecap="round" />
        </Svg>
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search invoices, stores…"
          placeholderTextColor={colors.muted2}
          autoCorrect={false}
          autoFocus
          returnKeyType="search"
          // The keyboard opens straight away and covers Apply Filters, so the
          // keyboard's own Search key does the same thing.
          onSubmitEditing={applyFilters}
          accessibilityLabel="Search stores, items, amounts and invoice numbers"
        />
        {query.length > 0 && (
          <Pressable style={styles.clearBtn} onPress={() => setQuery("")} accessibilityLabel="Clear search">
            <Svg width={10} height={10} viewBox="0 0 24 24" fill="none">
              <Path d="M5 5l14 14M19 5 5 19" stroke={colors.muted2} strokeWidth={2.4} strokeLinecap="round" />
            </Svg>
          </Pressable>
        )}
      </View>
      </Glass>

      <ScrollView
        style={styles.filters}
        contentContainerStyle={styles.filtersContent}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.filterGroup}>
          <View style={styles.flabel}>
            <Text style={styles.flabelName}>Location</Text>
          </View>
          <View style={styles.fieldRow}>
            <Pressable style={styles.field} onPress={() => setCityIndex((i) => (i + 1) % CITY_OPTIONS.length)}>
              <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                <Path d="M12 21s7-7.4 7-12.4A7 7 0 0 0 5 8.6C5 13.6 12 21 12 21Z" stroke={colors.tealDark} strokeWidth={1.8} strokeLinejoin="round" />
                <Circle cx="12" cy="8.6" r="2.4" stroke={colors.tealDark} strokeWidth={1.8} />
              </Svg>
              <View style={styles.ftext}>
                <Text style={styles.flab}>CITY</Text>
                <Text style={styles.fval}>{CITY_OPTIONS[cityIndex]}</Text>
              </View>
              <Chevron />
            </Pressable>
            <Pressable
              style={styles.field}
              onPress={() =>
                travelling
                  ? setCountryIndex((i) => (i + 1) % COUNTRY_OPTIONS.length)
                  : showToast(`Only ${LOCALE.country} is supported right now.`)
              }
            >
              <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                <Circle cx="12" cy="12" r="8.2" stroke={colors.tealDark} strokeWidth={1.8} />
                <Path d="M3.8 12h16.4M12 3.8c2.4 2.3 3.4 5 3.4 8.2s-1 5.9-3.4 8.2c-2.4-2.3-3.4-5-3.4-8.2s1-5.9 3.4-8.2Z" stroke={colors.tealDark} strokeWidth={1.8} />
              </Svg>
              <View style={styles.ftext}>
                <Text style={styles.flab}>COUNTRY</Text>
                <Text style={styles.fval} numberOfLines={1}>
                  {travelling ? (selectedCountry ? `${FLAG[selectedCountry]} ${selectedCountry}` : "All countries") : LOCALE.country}
                </Text>
              </View>
              <Chevron />
            </Pressable>
          </View>
        </View>

        <View style={styles.filterGroup}>
          <View style={styles.flabel}>
            <Text style={styles.flabelName}>Date Range</Text>
          </View>
          <View style={styles.fieldRow}>
            <Pressable style={styles.field} onPress={() => setPickerOpen("from")}>
              <CalendarIcon />
              <View style={styles.ftext}>
                <Text style={styles.flab}>FROM</Text>
                <Text style={styles.fval}>{formatDDMonYYYY(fromDate)}</Text>
              </View>
            </Pressable>
            <Pressable style={styles.field} onPress={() => setPickerOpen("to")}>
              <CalendarIcon />
              <View style={styles.ftext}>
                <Text style={styles.flab}>TO</Text>
                <Text style={styles.fval}>{formatDDMonYYYY(toDate)}</Text>
              </View>
            </Pressable>
          </View>
        </View>

        <View style={styles.filterGroup}>
          <View style={styles.flabel}>
            <Text style={styles.flabelName}>Amount</Text>
            {(amountShown.lo != null || amountShown.hi != null) && (
              <Text style={styles.flabelHint}>
                {amountShown.lo != null && amountShown.hi != null
                  ? `${amountSymbol}${fmtAmount(amountShown.lo)} – ${amountSymbol}${fmtAmount(amountShown.hi)}`
                  : amountShown.lo != null
                  ? `${amountSymbol}${fmtAmount(amountShown.lo)} and above`
                  : `up to ${amountSymbol}${fmtAmount(amountShown.hi as number)}`}
              </Text>
            )}
          </View>
          <View style={styles.amountRow}>
            <View style={styles.amountField}>
              <Text style={styles.amountSymbol}>{amountSymbol}</Text>
              <TextInput
                style={styles.amountInput}
                value={amountFrom}
                onChangeText={(t) => setAmountFrom(cleanAmountTyping(t))}
                placeholder="From"
                placeholderTextColor={colors.muted2}
                keyboardType="decimal-pad"
                returnKeyType="done"
                accessibilityLabel="Amount from"
              />
            </View>
            <Text style={styles.amountTo}>to</Text>
            <View style={styles.amountField}>
              <Text style={styles.amountSymbol}>{amountSymbol}</Text>
              <TextInput
                style={styles.amountInput}
                value={amountTo}
                onChangeText={(t) => setAmountTo(cleanAmountTyping(t))}
                placeholder="To"
                placeholderTextColor={colors.muted2}
                keyboardType="decimal-pad"
                returnKeyType="done"
                accessibilityLabel="Amount to"
              />
            </View>
          </View>
          <Text style={styles.amountNote}>
            {amountShown.swapped
              ? `Read as ${amountSymbol}${fmtAmount(amountShown.lo as number)} to ${amountSymbol}${fmtAmount(amountShown.hi as number)}.`
              : "Leave a box empty for no limit."}
          </Text>
        </View>

        <View style={styles.filterGroup}>
          <View style={styles.flabel}>
            <Text style={styles.flabelName}>Category</Text>
            <Text style={styles.flabelHint}>{selectedCount} selected</Text>
          </View>
          <View style={styles.chipWrap}>
            {FOLDERS.map((f) => {
              const on = !!selected[f.name];
              return (
                <Pressable key={f.name} style={[styles.chip, on && styles.chipOn]} onPress={() => toggleCategory(f.name)}>
                  <View style={[styles.chipIcon, on && styles.chipIconOn]}>
                    <FolderIcon name={f.name} size={11} color={colors.gold} />
                  </View>
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>{f.name}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <View style={styles.filterGroup}>
          <View style={styles.flabel}>
            <Text style={styles.flabelName}>Matching invoices</Text>
            <Text style={styles.flabelHint}>{matchCount}</Text>
          </View>
          {matches.length === 0 ? (
            <Text style={styles.noMatch}>No invoices match. Try another word or widen the dates.</Text>
          ) : (
            <View style={styles.matchList}>
              {matches.slice(0, PREVIEW_LIMIT).map((inv) => {
                const hasCopy = !!inv.live && !!inv.detail;
                const row = (
                  <View style={styles.matchRow}>
                    <View style={styles.matchIcon}>
                      <FolderIcon name={inv.folder} size={16} color={colors.gold} />
                    </View>
                    <View style={styles.matchMeta}>
                      <Text style={styles.matchStore} numberOfLines={1}>{inv.store}</Text>
                      <Text style={styles.matchSub} numberOfLines={1}>
                        {inv.folder} · {showCountries ? `${FLAG[inv.country]} ` : ""}
                        {inv.location} · {inv.date}
                      </Text>
                    </View>
                    <BillAmount amount={inv.amount} country={inv.country} paidAtMs={inv.paidAtMs} style={styles.matchAmt} />
                  </View>
                );
                return hasCopy ? (
                  <Pressable
                    key={inv.key}
                    onPress={() => {
                      markSeen(inv.key);
                      setOpen(inv.detail!);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={`Open ${inv.store} invoice, ${money.bill(inv.amount, inv.country, inv.paidAtMs)}`}
                  >
                    {row}
                  </Pressable>
                ) : (
                  <View key={inv.key}>{row}</View>
                );
              })}
              {matches.length > PREVIEW_LIMIT && (
                <Text style={styles.moreHint}>
                  {matches.length - PREVIEW_LIMIT} more — tap Apply Filters to see them all.
                </Text>
              )}
            </View>
          )}
        </View>
      </ScrollView>

      <View style={[styles.applyBar, { marginBottom: 16 + insets.bottom }]}>
        <Pressable onPress={clearAll}>
          <Text style={styles.clearAll}>Clear all</Text>
        </Pressable>
        <Pressable
          style={styles.applyBtn}
          onPress={applyFilters}
        >
          <Text style={styles.applyBtnText}>Apply Filters</Text>
          <View style={styles.applyCount}>
            <Text style={styles.applyCountText}>{matchCount}</Text>
          </View>
        </Pressable>
      </View>

      <InvoiceDetailModal invoice={open} onClose={() => setOpen(null)} />

      <DatePickerModal
        visible={pickerOpen === "from"}
        label="From"
        initialDate={fromDate}
        minDate={EARLIEST_SEARCH_DATE}
        maxDate={toDate}
        onClose={() => setPickerOpen(null)}
        onSelect={(d) => {
          setFromDate(d);
          setPickerOpen(null);
        }}
      />
      <DatePickerModal
        visible={pickerOpen === "to"}
        label="To"
        initialDate={toDate}
        minDate={laterOf(fromDate, EARLIEST_SEARCH_DATE)}
        onClose={() => setPickerOpen(null)}
        onSelect={(d) => {
          setToDate(d);
          setPickerOpen(null);
        }}
      />
    </SafeAreaView>
  );
}

function Chevron() {
  return (
    <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
      <Path d="m6 9 6 6 6-6" stroke={colors.muted2} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
}

function CalendarIcon() {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
      <Rect x="3.5" y="5" width="17" height="15.5" rx="2.5" stroke={colors.tealDark} strokeWidth={1.8} />
      <Path d="M8 3v4M16 3v4M3.5 10h17" stroke={colors.tealDark} strokeWidth={1.8} strokeLinecap="round" />
    </Svg>
  );
}

const FIELD_H = IS_IOS ? 46 : 56;

const styles = StyleSheet.create({
  matchAmtCol: { alignItems: "flex-end" },
  container: { flex: 1, backgroundColor: colors.appBg },
  header: { flexDirection: "row", alignItems: "center", gap: 11, paddingHorizontal: 20, paddingTop: 12 },
  backBtn: {
    width: control.backButton,
    height: control.backButton,
    borderRadius: control.backRadius,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
  },
  titleBlock: { flex: 1 },
  title: { fontFamily: fonts.displayBold, fontSize: text.large, color: colors.navy },
  subtitle: { fontFamily: fonts.bodyRegular, fontSize: text.body, color: colors.muted, marginTop: 2 },
  // A glass capsule on iPhone (with the orange ring that says "typing
  // here"), Material's 56pt search bar on Android.
  searchGlass: { marginHorizontal: 20, marginTop: 12, height: FIELD_H },
  searchActive: {
    flex: 1,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: FIELD_H / 2,
    ...(IS_IOS ? { borderWidth: 1.5, borderColor: colors.teal } : {}),
  },
  searchInput: { flex: 1, fontFamily: fonts.bodyMedium, fontSize: text.body, color: colors.navy2, padding: 0 },
  clearBtn: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.appBg,
    alignItems: "center",
    justifyContent: "center",
  },
  filters: { flex: 1, marginHorizontal: 20, marginTop: 16 },
  filtersContent: { gap: 16, paddingBottom: 8 },
  filterGroup: {},
  flabel: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  flabelName: { fontFamily: fonts.bodyBold, fontSize: text.small, letterSpacing: 0.6, textTransform: "uppercase", color: colors.muted },
  flabelHint: { fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.tealDark },
  fieldRow: { flexDirection: "row", gap: 9 },
  field: {
    flex: 1,
    minWidth: 0,
    height: 50,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  ftext: { flex: 1, minWidth: 0 },
  flab: { fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.muted2, marginBottom: 2 },
  fval: { fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.navy2 },
  amountRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  amountField: {
    flex: 1,
    minWidth: 0,
    height: 50,
    paddingHorizontal: 12,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  amountSymbol: { fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.tealDark },
  amountInput: { flex: 1, minWidth: 0, fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.navy2, paddingVertical: 0 },
  amountTo: { fontFamily: fonts.bodySemibold, fontSize: text.small, color: colors.muted },
  amountNote: { fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.muted, marginTop: 7 },
  chipWrap: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 6,
    paddingLeft: 8,
    paddingRight: 11,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
  },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipIcon: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.navy,
    alignItems: "center",
    justifyContent: "center",
  },
  chipIconOn: { backgroundColor: "rgba(255,255,255,0.16)" },
  chipText: { fontFamily: fonts.bodySemibold, fontSize: text.small, color: colors.navy2 },
  chipTextOn: { color: "#fff" },
  noMatch: { fontFamily: fonts.bodyMedium, fontSize: text.meta, color: colors.muted, paddingVertical: 8 },
  matchList: { gap: 8 },
  matchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 14,
    padding: 11,
  },
  matchIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: colors.navy,
    alignItems: "center",
    justifyContent: "center",
  },
  matchMeta: { flex: 1, minWidth: 0 },
  matchStore: { fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.navy },
  matchSub: { marginTop: 2, fontFamily: fonts.bodyMedium, fontSize: text.small, color: colors.muted },
  matchAmt: { fontFamily: fonts.displaySemibold, fontSize: text.body, color: colors.navy },
  moreHint: { fontFamily: fonts.bodyMedium, fontSize: text.small, color: colors.muted, textAlign: "center", paddingVertical: 6 },
  applyBar: { flexDirection: "row", alignItems: "center", gap: 14, marginHorizontal: 20, marginTop: 14, marginBottom: 16 },
  clearAll: { fontFamily: fonts.bodyBold, fontSize: text.meta, color: colors.muted },
  applyBtn: {
    flex: 1,
    height: IS_IOS ? 50 : 56,
    borderRadius: IS_IOS ? 25 : 28,
    backgroundColor: colors.tealDark,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  applyBtnText: { fontFamily: fonts.bodyBold, fontSize: text.body, color: "#fff" },
  applyCount: { backgroundColor: "rgba(255,255,255,0.22)", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  applyCountText: { fontFamily: fonts.bodyBold, fontSize: text.meta, color: "#fff" },
});
