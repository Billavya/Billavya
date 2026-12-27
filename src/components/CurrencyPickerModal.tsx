import React from "react";
import { text } from "@/theme/type";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { CURRENCIES } from "@/services/fxRates";

interface Props {
  visible: boolean;
  /** The currency amounts are shown in right now. */
  current: string;
  /** The home currency from sign-up — listed first and marked as the default. */
  homeCode: string;
  onClose: () => void;
  onSelect: (code: string) => void;
}

/**
 * Profile → Show amounts in. Same sheet structure as the app's other pickers:
 * an overlay, a separate tap-outside zone, and the sheet. The list is every
 * currency the Bank of Canada publishes daily rates for, home currency first.
 */
export function CurrencyPickerModal({ visible, current, homeCode, onClose, onSelect }: Props) {
  const insets = useSafeAreaInsets();
  const ordered = [...CURRENCIES].sort((a, b) => Number(b.code === homeCode) - Number(a.code === homeCode));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <Pressable style={styles.dismissZone} onPress={onClose} accessibilityLabel="Close" />
        <View style={[styles.sheet, { paddingBottom: 20 + insets.bottom }]}>
          <View style={styles.handle} />
          <Text style={styles.title}>Show amounts in</Text>
          <Text style={styles.sub}>
            Totals and bills from every country are shown in this currency, each converted at the Bank of Canada rate on
            the day you paid. Receipts keep the currency they were paid in.
          </Text>

          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {ordered.map((c) => {
              const active = c.code === current;
              return (
                <Pressable
                  key={c.code}
                  style={[styles.row, active && styles.rowActive]}
                  onPress={() => onSelect(c.code)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: active }}
                  accessibilityLabel={`${c.name}, ${c.code}${c.code === homeCode ? ", home currency" : ""}`}
                >
                  <View style={styles.symbol}>
                    <Text style={styles.symbolText}>{c.symbol.trim()}</Text>
                  </View>
                  <View style={styles.meta}>
                    <Text style={styles.name}>
                      {c.code} · {c.name}
                    </Text>
                    {c.code === homeCode && <Text style={styles.cur}>Home currency (default)</Text>}
                  </View>
                  {active ? (
                    <View style={styles.check}>
                      <Text style={styles.checkMark}>✓</Text>
                    </View>
                  ) : (
                    <View style={styles.radio} />
                  )}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(11,37,69,0.45)", justifyContent: "flex-end" },
  dismissZone: { flex: 1 },
  sheet: {
    backgroundColor: colors.card,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    padding: 20,
    maxHeight: "80%",
  },
  handle: { width: 36, height: 4, borderRadius: 99, backgroundColor: colors.line, alignSelf: "center", marginBottom: 14 },
  title: { fontFamily: fonts.displayBold, fontSize: text.callout, color: colors.navy },
  sub: { fontFamily: fonts.bodyMedium, fontSize: text.caption, lineHeight: 16, color: colors.muted, marginTop: 2, marginBottom: 12 },
  list: { flexGrow: 0 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
    padding: 11,
    borderRadius: 14,
    marginBottom: 6,
    borderWidth: 1.5,
    borderColor: "transparent",
  },
  rowActive: { backgroundColor: colors.tealTint, borderColor: colors.teal },
  symbol: {
    minWidth: 38,
    height: 30,
    paddingHorizontal: 6,
    borderRadius: 9,
    backgroundColor: colors.appBg,
    alignItems: "center",
    justifyContent: "center",
  },
  symbolText: { fontFamily: fonts.bodyBold, fontSize: text.meta, color: colors.navy },
  meta: { flex: 1, minWidth: 0 },
  name: { fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.navy },
  cur: { fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.tealDark, marginTop: 1 },
  check: { width: 22, height: 22, borderRadius: 999, backgroundColor: colors.teal, alignItems: "center", justifyContent: "center" },
  checkMark: { color: "#fff", fontSize: text.small, fontWeight: "700" },
  radio: { width: 22, height: 22, borderRadius: 999, borderWidth: 1.5, borderColor: colors.line },
});
