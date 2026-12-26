import React, { useEffect, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Svg, { Circle, Path } from "react-native-svg";
import { Pressable, ScrollView, StyleSheet, Text, TextStyle, StyleProp, View } from "react-native";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { CountryCode, LOCALES } from "@/config/locale";
import { maskDigits } from "@/data/folders";
import { formatCurrency, formatRate, useFx } from "@/services/fxRates";
import { useCombinedInvoices } from "@/hooks/useCombinedInvoices";
import { useAmountVisibility } from "@/components/AmountVisibility";
import { IS_IOS, material } from "@/components/Glass";

/**
 * Small pieces of the travel view, shared by every screen that lists bills:
 * a flag per country, the "about $X" line under a foreign amount, and the
 * All / Canada / India chips. None of them render anything for a shopper
 * who hasn't paid abroad in the last 12 months.
 */

export const FLAG: Record<CountryCode, string> = { India: "🇮🇳", Canada: "🇨🇦" };

// ---- Country privacy ----
// The eye beside the country chips hides where the shopper has been: the
// chips, trip cards, "India this month" lines, the "+ ₹… India" lines on
// folders, flags on bill rows and the Insights travel line. Remembered on
// the phone, so it stays hidden until they tap the eye again.
const SHOW_COUNTRIES_KEY = "gin.showCountries.v1";
let countriesVisible = true;
let countriesLoaded = false;
const countryListeners = new Set<() => void>();
function setCountriesVisible(v: boolean) {
  countriesVisible = v;
  countryListeners.forEach((l) => l());
  AsyncStorage.setItem(SHOW_COUNTRIES_KEY, v ? "1" : "0").catch(() => {});
}
function subscribeCountries(cb: () => void) {
  countryListeners.add(cb);
  return () => countryListeners.delete(cb);
}

/** Whether the travel view's country details are on screen. Call with the
 *  screen's `travelling` from useCombinedInvoices. */
export function useShowCountries(travelling: boolean): { show: boolean; visible: boolean; toggle: () => void } {
  const visible = useSyncExternalStore(subscribeCountries, () => countriesVisible, () => countriesVisible);
  useEffect(() => {
    if (countriesLoaded) return;
    countriesLoaded = true;
    AsyncStorage.getItem(SHOW_COUNTRIES_KEY)
      .then((v) => {
        if (v === "0") {
          countriesVisible = false;
          countryListeners.forEach((l) => l());
        }
      })
      .catch(() => {});
  }, []);
  return { show: travelling && visible, visible, toggle: () => setCountriesVisible(!countriesVisible) };
}

function EyeIcon({ off }: { off: boolean }) {
  return (
    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
      <Path d="M2 12s3.8-7 10-7 10 7 10 7-3.8 7-10 7-10-7-10-7Z" stroke={colors.navy} strokeWidth={1.9} strokeLinejoin="round" />
      <Circle cx="12" cy="12" r="3" stroke={colors.navy} strokeWidth={1.9} />
      {off && <Path d="M4 20 20 4" stroke={colors.navy} strokeWidth={1.9} strokeLinecap="round" />}
    </Svg>
  );
}

/**
 * Money in the display currency — the one picked in Profile ("Show amounts
 * in"), else the home currency chosen at sign-up. Bills paid in another
 * currency are converted at the Bank of Canada rate for the day they were
 * paid; their original amount stays available as a second line.
 */
export function useMoney(opts: { masked?: boolean } = {}) {
  const { displayCode, toDisplay } = useCombinedInvoices();
  const fx = useFx();
  const { hidden } = useAmountVisibility();
  const mask = (s: string) => (opts.masked && hidden ? maskDigits(s) : s);
  const billCode = (country: CountryCode) => LOCALES[country].currencyCode;
  return {
    displayCode,
    /** An amount already in the display currency. */
    display: (n: number) => mask(formatCurrency(n, displayCode)),
    /** A bill's amount in the display currency (its own currency if no rate is available yet). */
    bill: (amount: number, country: CountryCode, paidAtMs?: number) => {
      const v = toDisplay(amount, country, paidAtMs);
      return mask(v == null ? formatCurrency(amount, billCode(country)) : formatCurrency(v, displayCode));
    },
    /** The rate this bill was converted at, e.g. "₹1 = $0.01511" — the
     *  Bank of Canada rate for the day it was paid. Null for bills already in
     *  the display currency, or before rates have loaded. */
    rate: (country: CountryCode, paidAtMs?: number) => {
      const from = billCode(country);
      if (from === displayCode) return null;
      const r = fx.rate(from, displayCode, paidAtMs ?? Date.now());
      return r ? formatRate(from, displayCode, r.rate) : null;
    },
    /** The bill's original amount, only when it was paid in another currency. */
    original: (amount: number, country: CountryCode) =>
      billCode(country) === displayCode ? null : mask(formatCurrency(amount, billCode(country))),
    /** Several bills added up in the display currency, each at its own day's rate. */
    total: (bills: { amount: number; country: CountryCode; paidAtMs?: number }[]) => {
      let sum = 0;
      for (const b of bills) {
        const v = toDisplay(b.amount, b.country, b.paidAtMs);
        if (v == null) return null;
        sum += v;
      }
      return mask(formatCurrency(sum, displayCode));
    },
  };
}

/** A bill row's amount: display currency on top, the original (e.g. "₹1,260.00") under it when different. */
export function BillAmount({
  amount,
  country,
  paidAtMs,
  style,
  prefix = "",
  masked,
  align = "right",
}: {
  amount: number;
  country: CountryCode;
  paidAtMs?: number;
  style?: StyleProp<TextStyle>;
  prefix?: string;
  masked?: boolean;
  align?: "left" | "right";
}) {
  const money = useMoney({ masked });
  const original = money.original(amount, country);
  const rate = money.rate(country, paidAtMs);
  return (
    <View style={align === "right" ? styles.amountCol : undefined}>
      <Text style={style} numberOfLines={1}>
        {prefix}
        {money.bill(amount, country, paidAtMs)}
      </Text>
      {!!original && (
        <Text style={styles.about} numberOfLines={1}>
          {prefix}
          {original} paid
        </Text>
      )}
      {!!original && !!rate && (
        <Text style={styles.about} numberOfLines={1}>
          {rate}
        </Text>
      )}
    </View>
  );
}

export type CountryFilter = "All" | CountryCode;

/** All · home · each country visited in the last 12 months, with the privacy eye in front.
 *  Hidden, it collapses to the eye and "Countries hidden". */
export function CountryChips({
  countries,
  value,
  onChange,
  visible,
  onToggleVisible,
}: {
  countries: CountryCode[];
  value: CountryFilter;
  onChange: (v: CountryFilter) => void;
  visible: boolean;
  onToggleVisible: () => void;
}) {
  const options: CountryFilter[] = ["All", ...countries];
  const eye = (
    <Pressable
      onPress={onToggleVisible}
      hitSlop={6}
      style={[styles.chip, styles.eyeChip]}
      accessibilityRole="button"
      accessibilityLabel={visible ? "Hide countries" : "Show countries"}
    >
      <EyeIcon off={!visible} />
      {!visible && <Text style={styles.chipText}>Countries hidden</Text>}
    </Pressable>
  );
  if (!visible) return <View style={styles.chips}>{eye}</View>;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.chips}
      accessibilityRole="tablist"
    >
      {eye}
      {options.map((o) => {
        const on = o === value;
        return (
          <Pressable
            key={o}
            onPress={() => onChange(o)}
            hitSlop={6}
            style={[styles.chip, on && styles.chipOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={o === "All" ? "Show bills from every country" : `Show bills from ${o}`}
          >
            <Text style={[styles.chipText, on && styles.chipTextOn]}>{o === "All" ? "All" : `${FLAG[o]} ${o}`}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  amountCol: { alignItems: "flex-end" },
  about: { fontFamily: fonts.bodyMedium, fontSize: 11, color: colors.muted, fontVariant: ["tabular-nums"] },
  chips: { flexDirection: "row", gap: 8, paddingHorizontal: 15 },
  chip: {
    height: IS_IOS ? 34 : 40,
    paddingHorizontal: 14,
    borderRadius: IS_IOS ? 17 : 10,
    borderWidth: IS_IOS ? 1 : 0,
    borderColor: colors.line,
    backgroundColor: IS_IOS ? colors.card : material.containerLow,
    alignItems: "center",
    justifyContent: "center",
  },
  eyeChip: { flexDirection: "row", gap: 6, paddingHorizontal: 11 },
  chipOn: { backgroundColor: colors.navy, borderColor: colors.navy },
  chipText: { fontFamily: fonts.bodySemibold, fontSize: 13, color: colors.navy2 },
  chipTextOn: { color: "#fff" },
});
