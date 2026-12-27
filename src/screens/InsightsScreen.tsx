import React, { useMemo } from "react";
import { text } from "@/theme/type";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { formatINR } from "@/data/folders";
import { SpendPieChart } from "@/components/SpendPieChart";
import { useCombinedInvoices } from "@/hooks/useCombinedInvoices";
import { useTabBarInset } from "@/navigation/CustomTabBar";
import { FLAG, useShowCountries } from "@/components/TravelBits";
import { formatCurrency } from "@/services/fxRates";

export function InsightsScreen() {
  const tabInset = useTabBarInset();
  const combined = useCombinedInvoices();
  const { invoices, homeCountry, travel, travelling, displayView, displayCode, toDisplay } = combined;
  const { show: showCountries } = useShowCountries(travelling);
  // Every bill from every country in the display currency (Profile → Show
  // amounts in), each at the rate on the day it was paid. Until rates load,
  // home-country bills only, in the home currency.
  const view = displayView ?? combined;
  const { totalCount, totalAmount, byFolder } = view;
  const chartInvoices = useMemo(
    () =>
      displayView
        ? invoices.map((i) => ({ ...i, amount: toDisplay(i.amount, i.country, i.paidAtMs) ?? 0 }))
        : invoices.filter((i) => i.country === homeCountry),
    [invoices, homeCountry, displayView, toDisplay]
  );
  const fmt = (n: number) => (displayView ? formatCurrency(n, displayCode) : formatINR(n));

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <ScrollView contentContainerStyle={[styles.scrollContent, { paddingBottom: 24 + tabInset }]} showsVerticalScrollIndicator={false}>
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Insights</Text>
          <Text style={styles.subtitle}>
            {totalCount} invoices tracked · {fmt(totalAmount)} total
          </Text>
          {showCountries &&
            !!displayView &&
            travel.map((t) => (
              <Text key={t.country} style={styles.abroad}>
                Includes {FLAG[t.country]} {t.last12Months.count} bill{t.last12Months.count === 1 ? "" : "s"} from {t.country}, converted at each day's rate
              </Text>
            ))}
        </View>

        <SpendPieChart byFolder={byFolder} invoices={chartInvoices} formatAmount={fmt} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.appBg },
  scrollContent: { paddingBottom: 24 },
  titleBlock: { paddingHorizontal: 20, paddingTop: 12 },
  title: { fontFamily: fonts.displayBold, fontSize: text.large, color: colors.navy },
  abroad: { fontFamily: fonts.bodySemibold, fontSize: text.small, color: colors.tealDark, marginTop: 4 },
  subtitle: { fontFamily: fonts.bodyRegular, fontSize: text.body, color: colors.muted, marginTop: 2 },
});
