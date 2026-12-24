import React, { useMemo } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { formatINR } from "@/data/folders";
import { SpendPieChart } from "@/components/SpendPieChart";
import { useCombinedInvoices } from "@/hooks/useCombinedInvoices";
import { useTabBarInset } from "@/navigation/CustomTabBar";
import { FLAG, useAboutTotal, useShowCountries } from "@/components/TravelBits";

export function InsightsScreen() {
  const tabInset = useTabBarInset();
  const { totalCount, totalAmount, byFolder, invoices, homeCountry, travel, travelling } = useCombinedInvoices();
  const { show: showCountries } = useShowCountries(travelling);
  const aboutTotal = useAboutTotal();
  // The chart is in home currency only; spending abroad this year is listed
  // under the title in its own currency instead of being mixed in.
  const homeInvoices = useMemo(() => invoices.filter((i) => i.country === homeCountry), [invoices, homeCountry]);
  const yearStart = new Date(new Date().getFullYear(), 0, 1).getTime();

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <ScrollView contentContainerStyle={[styles.scrollContent, { paddingBottom: 24 + tabInset }]} showsVerticalScrollIndicator={false}>
        <View style={styles.titleBlock}>
          <Text style={styles.title}>Insights</Text>
          <Text style={styles.subtitle}>
            {totalCount} invoices tracked · {formatINR(totalAmount)} total
          </Text>
          {showCountries && travel.map((t) => {
            const about = aboutTotal(
              invoices.filter((i) => i.live && !i.transferredTo && i.country === t.country && (i.paidAtMs ?? 0) >= yearStart)
            );
            return (
              <Text key={t.country} style={styles.abroad}>
                Plus {FLAG[t.country]} {t.thisYear.count} in {t.country} this year · {formatINR(t.thisYear.amount, t.country)}
                {about ? ` · ${about}` : ""}
              </Text>
            );
          })}
        </View>

        <SpendPieChart byFolder={byFolder} invoices={homeInvoices} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.appBg },
  scrollContent: { paddingBottom: 24 },
  titleBlock: { paddingHorizontal: 20, paddingTop: 12 },
  title: { fontFamily: fonts.displayBold, fontSize: 21.5, color: colors.navy },
  abroad: { fontFamily: fonts.bodySemibold, fontSize: 12, color: colors.tealDark, marginTop: 4 },
  subtitle: { fontFamily: fonts.bodyRegular, fontSize: 13.5, color: colors.muted, marginTop: 2 },
});
