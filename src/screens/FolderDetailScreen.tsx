import React, { useEffect, useMemo, useState } from "react";
import { control, text } from "@/theme/type";
import { Linking, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useNavigation, useRoute } from "@react-navigation/native";
import Svg, { Circle, Path } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { OFFERS_BY_FOLDER, formatINR, FolderIconKey } from "@/data/folders";
import { FolderIcon } from "@/components/FolderIcon";
import { InvoiceDetailModal } from "@/components/InvoiceDetailModal";
import { OfferDetailModal } from "@/components/OfferDetailModal";
import { LiveInvoice } from "@/services/invoices";
import { LiveOffer, subscribeOffers, effectiveCountry as offerCountry } from "@/services/offers";
import { useCombinedInvoices } from "@/hooks/useCombinedInvoices";
import { useProfileId } from "@/utils/profileId";
import { useToast } from "@/components/Toast";
import { CountryCode, useLocaleCountry } from "@/config/locale";
import { BillAmount, FLAG, useMoney, useShowCountries } from "@/components/TravelBits";
import { formatCurrency } from "@/services/fxRates";
import { useActiveSpotlights } from "@/hooks/useActiveSpotlights";

const CURRENT_MONTH = new Date().toLocaleString("en-US", { month: "short" });
const PREVIOUS_MONTH = new Date(
  new Date().getFullYear(),
  new Date().getMonth() - 1,
  1
).toLocaleString("en-US", { month: "short" });

interface DisplayOffer {
  key: string;
  pct: string;
  merchant: string;
  desc: string;
  exp: string;
  expired: boolean;
  live?: boolean;
  /** Travel view: set on offers that can only be used in another country. */
  useIn?: string | null;
  detail?: LiveOffer;
}

export function FolderDetailScreen() {
  const navigation = useNavigation();
  const route = useRoute<any>();
  const folderName: FolderIconKey = route.params?.folderName;
  const { showToast } = useToast();
  const { id: myId } = useProfileId();
  const country = useLocaleCountry();

  const combined = useCombinedInvoices();
  const { invoices: allInvoices, markSeen, travel, travelling, byCountry, currentlyAbroad, displayView, displayCode } = combined;
  // The header total and month comparison cover every country, in the
  // display currency (Profile → Show amounts in); until rates load, the
  // home country only, in its own currency.
  const { folders, byFolderMonth } = displayView ?? combined;
  const fmtTotal = (n: number) => (displayView ? formatCurrency(n, displayCode) : formatINR(n));
  const money = useMoney();
  const { show: showCountries } = useShowCountries(travelling);

  // Travel view: offers from the countries visited in the last 12 months show too, and
  // while the shopper is abroad, that country's offers come first.
  const offerCountries = useMemo(() => [country, ...travel.map((t) => t.country)], [country, travel]);
  const offerKey = offerCountries.join("|");
  const [liveOffers, setLiveOffers] = useState<LiveOffer[]>([]);
  useEffect(() => {
    if (!myId) return;
    return subscribeOffers(myId, folderName, offerCountries, setLiveOffers);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myId, folderName, offerKey]);

  // Sponsor Spotlight banner — stays up for the entire active window (Food
  // during its lunch/dinner window, Religion during a festival's 3-day
  // window), not just a one-time dismissible notice.
  const activeSpotlights = useActiveSpotlights();
  const spot = activeSpotlights.find((s) => s.category === folderName) ?? null;

  const offers: DisplayOffer[] = useMemo(() => {
    const now = Date.now();
    const here = currentlyAbroad ?? country;
    const ordered = [...liveOffers].sort(
      (a, b) => Number(offerCountry(b) === here) - Number(offerCountry(a) === here)
    );
    const live: DisplayOffer[] = ordered.map((o) => ({
      key: o.id,
      pct: o.pct,
      merchant: o.merchant,
      desc: o.desc,
      exp: o.exp,
      // A real campaign offer expires for good once its own expiresAtMs
      // passes — reuses the same greyed-out "EXPIRED" treatment the
      // built-in sample offers already have below.
      expired: !!o.expiresAtMs && o.expiresAtMs < now,
      live: true,
      detail: o,
      useIn: showCountries && offerCountry(o) !== country ? offerCountry(o) : null,
    }));
    const expired: DisplayOffer[] = (OFFERS_BY_FOLDER[folderName] || []).map((o, i) => ({
      key: `static-${folderName}-${i}`,
      pct: o.pct,
      merchant: o.merchant,
      desc: o.desc,
      exp: o.exp,
      expired: true,
    }));
    return [...live, ...expired];
  }, [liveOffers, folderName, currentlyAbroad, country, showCountries]);

  // Same source the home screen and Insights use, so the count/total shown
  // here always matches what's shown on the folder card and top summary.
  // Travel view: what the header total includes from each country visited
  // in the last 12 months, in the currency it was paid in.
  const abroad = travel
    .map((t) => ({ c: t.country, b: byCountry[t.country]?.byFolder[folderName] }))
    .filter((x): x is { c: CountryCode; b: { count: number; amount: number } } => !!x.b && x.b.count > 0);
  const mergedFolder = folders.find((f) => f.name === folderName);
  const invoices = useMemo(() => allInvoices.filter((inv) => inv.folder === folderName), [allInvoices, folderName]);

  // This-month vs. last-month spend for JUST this folder — was previously
  // mislabeled (the header used to print the current month's name next to
  // an ALL-TIME total, which looked like "Oct · 5 invoices" even when those
  // 5 invoices were really from September). Now the header states the
  // all-time total honestly, and this computes the real month-over-month
  // comparison for the variance banner below it.
  const monthData = byFolderMonth[folderName] ?? {
    current: { count: 0, amount: 0 },
    previous: { count: 0, amount: 0 },
  };
  const hasPreviousMonthData = monthData.previous.count > 0;
  const variancePercent = hasPreviousMonthData
    ? Math.round(((monthData.current.amount - monthData.previous.amount) / monthData.previous.amount) * 100)
    : null;
  const varianceIsDown = (variancePercent ?? 0) < 0;

  const [open, setOpen] = useState<LiveInvoice | null>(null);
  const [openOffer, setOpenOffer] = useState<LiveOffer | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const selectedCount = Object.keys(selected).length;

  function openInvoice(inv: (typeof invoices)[number]) {
    if (selectMode) {
      setSelected((prev) => {
        const next = { ...prev };
        if (next[inv.key]) delete next[inv.key];
        else next[inv.key] = true;
        return next;
      });
      return;
    }
    markSeen(inv.key);
    if (inv.detail) setOpen(inv.detail);
    else showToast("No digital copy for this invoice.");
  }

  function toggleSelectMode() {
    setSelectMode((v) => !v);
    setSelected({});
  }

  async function shareSelected() {
    const chosen = invoices.filter((inv) => selected[inv.key]);
    if (chosen.length === 0) return;
    // In the display currency; until rates load, one total per currency
    // (rupees and dollars are never added raw).
    const byCur = new Map<CountryCode, number>();
    for (const inv of chosen) byCur.set(inv.country, (byCur.get(inv.country) ?? 0) + inv.amount);
    const total = money.total(chosen) ?? Array.from(byCur.entries()).map(([c, v]) => formatINR(v, c)).join(" + ");
    const lines = [
      `${folderName} — ${chosen.length} invoice${chosen.length === 1 ? "" : "s"}`,
      "",
      ...chosen.map((inv) => `• ${inv.store} — ${inv.date} — ${formatINR(inv.amount, inv.country)}`),
      "",
      `Total: ${total}`,
      "Sent via GiN",
    ];
    try {
      await Share.share({ message: lines.join("\n"), title: `${folderName} invoices` });
    } catch {
      /* user dismissed */
    }
  }

  return (
    <SafeAreaView style={styles.container} edges={["top"]}>
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={() => navigation.goBack()} accessibilityLabel="Back">
          <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
            <Path d="M15 5 8 12l7 7" stroke={colors.navy} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
          </Svg>
        </Pressable>
        <View style={styles.folderIcon}>
          <FolderIcon name={folderName} size={18} color={colors.gold} />
          <View style={styles.folderDot} />
        </View>
        <View style={styles.titleWrap}>
          <Text style={styles.title}>{folderName}</Text>
          <Text style={styles.subtitle}>
            {mergedFolder ? `${mergedFolder.count} invoices · ${fmtTotal(mergedFolder.amount)} total` : ""}
          </Text>
          {showCountries &&
            abroad.map((x) => (
              <Text key={x.c} style={styles.abroadLine} numberOfLines={1}>
                {displayView ? "Includes" : "+"} {FLAG[x.c]} {x.b.count} from {x.c} · {formatINR(x.b.amount, x.c)}
              </Text>
            ))}
        </View>
      </View>

      {spot && (
        <Pressable
          style={[styles.spotlightBanner, spot.badgeLabel === "FESTIVAL" && styles.spotlightBannerFestival]}
          onPress={() => spot.locationMapUrl && Linking.openURL(spot.locationMapUrl)}
          disabled={!spot.locationMapUrl}
          accessibilityRole={spot.locationMapUrl ? "button" : undefined}
          accessibilityLabel={spot.locationMapUrl ? `Get directions to ${spot.merchantName}` : undefined}
        >
          <View style={styles.spotlightTag}>
            <Text style={[styles.spotlightTagText, spot.badgeLabel === "FESTIVAL" && styles.spotlightTagTextFestival]}>
              {spot.badgeLabel} · SPONSORED
            </Text>
          </View>
          <Text style={[styles.spotlightMerchant, spot.badgeLabel === "FESTIVAL" && styles.spotlightMerchantFestival]}>
            {spot.merchantName}
          </Text>
          <Text style={[styles.spotlightCopy, spot.badgeLabel === "FESTIVAL" && styles.spotlightCopyFestival]}>
            {folderName === "Religion" ? "Today's" : "This window's"} {spot.bannerTitle} — {spot.offerLine}
          </Text>
          {!!spot.locationMapUrl && (
            <Text style={[styles.spotlightDirections, spot.badgeLabel === "FESTIVAL" && styles.spotlightCopyFestival]}>
              📍 Get directions to {spot.merchantName}
            </Text>
          )}
        </Pressable>
      )}

      <View style={styles.varianceBar}>
        <View style={styles.varianceStat}>
          <Text style={styles.varianceLabel} numberOfLines={1}>
            {CURRENT_MONTH.toUpperCase()}
          </Text>
          <Text style={styles.varianceValue} numberOfLines={1} adjustsFontSizeToFit>
            {fmtTotal(monthData.current.amount)}
          </Text>
        </View>
        <View style={[styles.varianceStat, styles.varianceDivider]}>
          <Text style={styles.varianceLabel} numberOfLines={1}>
            {PREVIOUS_MONTH.toUpperCase()}
          </Text>
          <Text style={styles.varianceValue} numberOfLines={1} adjustsFontSizeToFit>
            {fmtTotal(monthData.previous.amount)}
          </Text>
        </View>
        <View style={styles.varianceSpacer} />
        {variancePercent === null ? (
          <View style={styles.varianceTrendFlat}>
            <Text style={styles.varianceTrendFlatText} numberOfLines={1}>
              No data last month
            </Text>
          </View>
        ) : (
          <View style={[styles.varianceTrend, varianceIsDown && styles.varianceTrendDown]}>
            <Svg width={9} height={9} viewBox="0 0 24 24" fill="none">
              <Path
                d={varianceIsDown ? "M4 8 10 14 14 10 20 18" : "M4 16 10 10 14 14 20 6"}
                stroke={varianceIsDown ? colors.danger : colors.tealDark}
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
            <Text style={[styles.varianceTrendText, varianceIsDown && styles.varianceTrendTextDown]} numberOfLines={1}>
              {variancePercent > 0 ? "+" : ""}
              {variancePercent}%
            </Text>
          </View>
        )}
      </View>

      <View style={styles.split}>
        <View style={[styles.col, styles.colInvoices]}>
          <View style={styles.colHead}>
            <View style={styles.colTitleRow}>
              <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                <Path d="M3 4h2l2.4 11.6a2 2 0 0 0 2 1.6h7.2a2 2 0 0 0 1.95-1.55L20 8H6.2" stroke={colors.navy} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
              </Svg>
              <Text style={styles.colTitleInvoices}>Invoices</Text>
            </View>
            <View style={styles.colHeadActions}>
              <View style={styles.countPillInvoices}>
                <Text style={styles.countTextInvoices}>{invoices.length}</Text>
              </View>
              {invoices.length > 0 && (
                <Pressable onPress={toggleSelectMode}>
                  <Text style={styles.selectToggle}>{selectMode ? "Cancel" : "Select"}</Text>
                </Pressable>
              )}
            </View>
          </View>
          <ScrollView contentContainerStyle={styles.colBody} showsVerticalScrollIndicator={false}>
            {invoices.length === 0 && <Text style={styles.emptyNote}>No invoices in this folder yet.</Text>}
            {invoices.map((inv) => {
              const transferred = !!inv.transferredTo;
              const isChecked = !!selected[inv.key];
              const card = (
                <>
                  {selectMode && (
                    <View style={[styles.checkbox, isChecked && styles.checkboxOn]}>
                      {isChecked && <Text style={styles.checkboxMark}>✓</Text>}
                    </View>
                  )}
                  {transferred ? (
                    <View style={styles.transferTag}>
                      <Text style={styles.transferTagText}>TRANSFERRED</Text>
                    </View>
                  ) : (
                    inv.live &&
                    inv.unseen && (
                      <View style={styles.newTag}>
                        <Text style={styles.newTagText}>NEW</Text>
                      </View>
                    )
                  )}
                  {inv.unseen && !inv.live && <View style={styles.unseenDot} />}
                  {inv.favorite && !transferred && (
                    <Svg width={11} height={11} viewBox="0 0 24 24" fill={colors.teal} style={styles.favStar}>
                      <Path d="m12 3 2.6 5.9 6.4.6-4.8 4.3 1.4 6.3L12 17l-5.6 3.1 1.4-6.3-4.8-4.3 6.4-.6L12 3Z" />
                    </Svg>
                  )}
                  <Text style={styles.invStore} numberOfLines={1}>
                    {inv.store}
                  </Text>
                  <Text style={styles.invDate}>
                    {showCountries ? `${FLAG[inv.country]} ` : ""}
                    {inv.date}
                  </Text>
                  <BillAmount
                    amount={inv.amount}
                    country={inv.country}
                    paidAtMs={inv.paidAtMs}
                    prefix={transferred ? "−" : ""}
                    align="left"
                    style={[styles.invAmt, transferred && styles.invAmtNegative]}
                  />
                  {transferred ? (
                    <Text style={styles.transferToHint}>To {inv.transferredTo}</Text>
                  ) : (
                    inv.live && <Text style={styles.invTapHint}>Tap to open attachment</Text>
                  )}
                </>
              );
              return inv.live ? (
                <Pressable
                  key={inv.key}
                  style={[styles.invCard, styles.invCardLive, transferred && styles.invCardTransferred, isChecked && styles.invCardChecked]}
                  onPress={() => openInvoice(inv)}
                >
                  {card}
                </Pressable>
              ) : (
                <Pressable key={inv.key} style={[styles.invCard, isChecked && styles.invCardChecked]} onPress={() => openInvoice(inv)}>
                  {card}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>

        <View style={[styles.col, styles.colOffers]}>
          <View style={styles.colHead}>
            <View style={styles.colTitleRow}>
              <Svg width={13} height={13} viewBox="0 0 24 24" fill="none">
                <Path d="M20 12 12 20l-8-8V5a1 1 0 0 1 1-1h7l8 8Z" stroke={colors.amberInk} strokeWidth={2} strokeLinejoin="round" />
                <Circle cx="7.5" cy="7.5" r="1.4" fill={colors.amberInk} />
              </Svg>
              <Text style={styles.colTitleOffers}>Offers</Text>
            </View>
            <View style={styles.countPillOffers}>
              <Text style={styles.countTextOffers}>{offers.length}</Text>
            </View>
          </View>
          <ScrollView contentContainerStyle={styles.colBody} showsVerticalScrollIndicator={false}>
            {offers.length === 0 && <Text style={styles.emptyNote}>No offers right now.</Text>}
            {offers.map((o) => {
              const card = (
                <>
                  {o.live && (
                    <View
                      style={[
                        styles.offLiveTag,
                        o.detail?.activated && styles.offActivatedTag,
                        !!o.detail?.redeemedAtMs && styles.offRedeemedTag,
                      ]}
                    >
                      <Text style={styles.offLiveTagText}>
                        {o.detail?.redeemedAtMs ? "REDEEMED" : o.detail?.activated ? "ACTIVATED" : "FOR YOU"}
                      </Text>
                    </View>
                  )}
                  <Text style={[styles.offPct, o.expired && styles.offPctExpired]}>{o.pct}</Text>
                  <Text style={[styles.offMerchant, o.expired && styles.offTextExpired]} numberOfLines={1}>
                    {o.merchant}
                  </Text>
                  <Text style={[styles.offDesc, o.expired && styles.offTextExpired]}>{o.desc}</Text>
                  {!!o.useIn && (
                    <Text style={styles.offUseIn}>
                      Use in {FLAG[o.useIn as CountryCode] ?? ""} {o.useIn}
                    </Text>
                  )}
                  <View style={styles.offExpRow}>
                    <Svg width={10} height={10} viewBox="0 0 24 24" fill="none">
                      <Circle cx="12" cy="12" r="9" stroke={o.expired ? colors.muted2 : colors.amberInk2} strokeWidth={2} />
                      <Path d="M12 7v5l3 2" stroke={o.expired ? colors.muted2 : colors.amberInk2} strokeWidth={2} strokeLinecap="round" />
                    </Svg>
                    <Text style={[styles.offExp, o.expired && styles.offTextExpired]}>{o.expired ? "EXPIRED" : o.exp}</Text>
                  </View>
                  {o.live && (
                    <Text style={styles.offTapHint}>
                      {o.detail?.redeemedAtMs
                        ? "Already used — tap to view"
                        : o.detail?.activated
                        ? "Tap to view redemption code"
                        : "Tap to open"}
                    </Text>
                  )}
                </>
              );
              function pressOffer() {
                if (o.expired) {
                  showToast("This offer has expired.");
                  return;
                }
                if (o.detail) setOpenOffer(o.detail);
              }
              return (
                <Pressable
                  key={o.key}
                  style={[styles.offCard, o.expired && styles.offCardExpired, !!o.detail?.redeemedAtMs && styles.offCardRedeemed]}
                  onPress={pressOffer}
                >
                  {card}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>

      {selectMode && selectedCount > 0 && (
        <View style={styles.shareBar}>
          <Text style={styles.shareBarCount}>{selectedCount} selected</Text>
          <Pressable style={styles.shareBarBtn} onPress={shareSelected}>
            <Svg width={14} height={14} viewBox="0 0 24 24" fill="none">
              <Path d="M12 3v13M8 7l4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" stroke="#fff" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
            </Svg>
            <Text style={styles.shareBarBtnText}>Share</Text>
          </Pressable>
        </View>
      )}

      <InvoiceDetailModal invoice={open} onClose={() => setOpen(null)} />
      <OfferDetailModal offer={openOffer} onClose={() => setOpenOffer(null)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  offUseIn: { marginTop: 4, fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.tealDark },
  abroadLine: { marginTop: 1, fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.tealDark },
  container: { flex: 1, backgroundColor: colors.appBg },
  header: { paddingHorizontal: 20, paddingTop: 4, flexDirection: "row", alignItems: "center", gap: 11 },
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
  folderIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: colors.navy,
    alignItems: "center",
    justifyContent: "center",
  },
  folderDot: {
    position: "absolute",
    top: -3,
    right: -3,
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: colors.teal,
    borderWidth: 1.5,
    borderColor: colors.appBg,
  },
  spotlightBanner: {
    marginTop: 10,
    marginHorizontal: 20,
    paddingHorizontal: 15,
    paddingVertical: 13,
    backgroundColor: colors.teal,
    borderRadius: 16,
    shadowColor: colors.teal,
    shadowOpacity: 0.35,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 5 },
  },
  spotlightBannerFestival: { backgroundColor: colors.gold, shadowColor: colors.gold },
  spotlightTag: {
    alignSelf: "flex-start",
    backgroundColor: "rgba(255,255,255,0.28)",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    marginBottom: 6,
  },
  spotlightTagText: { fontFamily: fonts.bodyBold, fontSize: text.tag, letterSpacing: 0.5, color: "#052B26" },
  spotlightTagTextFestival: { color: "#3A2A05" },
  spotlightMerchant: { fontFamily: fonts.displayBold, fontSize: text.callout, color: "#052B26" },
  spotlightMerchantFestival: { color: "#3A2A05" },
  spotlightCopy: { marginTop: 3, fontFamily: fonts.bodySemibold, fontSize: text.caption, lineHeight: 16, color: "#0C3A33" },
  spotlightDirections: { marginTop: 8, fontFamily: fonts.bodyBold, fontSize: text.caption, color: "#0C3A33", textDecorationLine: "underline" },
  spotlightCopyFestival: { color: "#4A3608" },
  titleWrap: { flex: 1, minWidth: 0 },
  title: { fontFamily: fonts.displayBold, fontSize: text.heading, color: colors.navy },
  subtitle: { marginTop: 2, fontFamily: fonts.bodyMedium, fontSize: text.small, color: colors.navy2 },
  // This-month-vs-last-month variance banner. Same "fit to any screen width"
  // pattern as StatStrip on Home: shrinkable stat blocks (flexShrink + min-
  // Width: 0) with numberOfLines + adjustsFontSizeToFit on the wide amount
  // text, a flexible spacer, and a trend pill that never shrinks (flex-
  // Shrink: 0) so it stays readable even when the amounts are wide.
  varianceBar: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 12,
    marginHorizontal: 20,
    paddingHorizontal: 13,
    paddingVertical: 11,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 14,
  },
  varianceStat: { gap: 2, flexShrink: 1, minWidth: 0 },
  varianceDivider: { marginLeft: 14, paddingLeft: 14, borderLeftWidth: 1, borderLeftColor: colors.line },
  varianceLabel: { fontFamily: fonts.bodyBold, fontSize: text.tag, letterSpacing: 0.6, color: colors.muted2 },
  varianceValue: { fontFamily: fonts.displayBold, fontSize: text.callout, color: colors.navy, fontVariant: ["tabular-nums"] },
  varianceSpacer: { flex: 1, minWidth: 8 },
  varianceTrend: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    flexShrink: 0,
    backgroundColor: colors.tealTint,
    borderWidth: 1,
    borderColor: colors.teal,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: 999,
  },
  varianceTrendDown: { backgroundColor: colors.dangerTint, borderColor: colors.dangerLine },
  varianceTrendText: { fontFamily: fonts.bodyBold, fontSize: text.caption, color: colors.tealDark, fontVariant: ["tabular-nums"] },
  varianceTrendTextDown: { color: colors.danger },
  varianceTrendFlat: {
    flexShrink: 0,
    backgroundColor: colors.appBg,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
  },
  varianceTrendFlatText: { fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.muted2 },
  split: { flex: 1, flexDirection: "row", marginTop: 14, marginHorizontal: 20, borderTopWidth: 1, borderTopColor: colors.line },
  col: { flex: 1, minWidth: 0 },
  colInvoices: { paddingRight: 9, borderRightWidth: 1, borderRightColor: colors.line, borderStyle: "dashed" },
  colOffers: { paddingLeft: 9 },
  colHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 11 },
  colTitleRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  colTitleInvoices: { fontFamily: fonts.displaySemibold, fontSize: text.small, color: colors.navy },
  colTitleOffers: { fontFamily: fonts.displaySemibold, fontSize: text.small, color: colors.amberInk },
  colHeadActions: { flexDirection: "row", alignItems: "center", gap: 9 },
  selectToggle: { fontFamily: fonts.bodyBold, fontSize: text.caption, color: colors.tealDark }, // +0.5% per request
  countPillInvoices: { backgroundColor: colors.appBg, paddingHorizontal: 6, paddingVertical: 3, borderRadius: 999 },
  countTextInvoices: { fontFamily: fonts.bodyBold, fontSize: text.caption, color: colors.navy2 },
  countPillOffers: { backgroundColor: colors.amberTint, paddingHorizontal: 6, paddingVertical: 3, borderRadius: 999 },
  countTextOffers: { fontFamily: fonts.bodyBold, fontSize: text.caption, color: colors.amberInk },
  // paddingTop clears room for the corner-ribbon badges below (newTag,
  // transferTag, offLiveTag — all `top: -7` relative to their card) to poke
  // above the FIRST card without colliding with colHead right above it.
  // Every other card is fine because the 7px `gap` between cards already
  // covers the same overhang — only the topmost card had nothing above it.
  colBody: { gap: 7, paddingTop: 8, paddingBottom: 16 },
  invCard: { position: "relative", backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 9 },
  invCardLive: { borderColor: colors.teal, backgroundColor: colors.tealTint },
  unseenDot: { position: "absolute", top: 9, right: 9, width: 6, height: 6, borderRadius: 3, backgroundColor: colors.green },
  favStar: { position: "absolute", top: 9, right: 9 },
  newTag: {
    position: "absolute",
    top: -7,
    right: 7,
    backgroundColor: colors.teal,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  newTagText: { fontFamily: fonts.bodyBold, fontSize: text.tag, color: "#fff", letterSpacing: 0.4 },
  invCardTransferred: { borderColor: colors.dangerLine, backgroundColor: colors.dangerTint },
  invCardChecked: { borderColor: colors.teal, borderWidth: 1.5 },
  checkbox: {
    position: "absolute",
    top: 9,
    left: 9,
    width: 17,
    height: 17,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: colors.line,
    backgroundColor: colors.card,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 2,
  },
  checkboxOn: { backgroundColor: colors.teal, borderColor: colors.teal },
  checkboxMark: { color: "#fff", fontSize: text.small, fontWeight: "700" },
  transferTag: {
    position: "absolute",
    top: -7,
    right: 7,
    backgroundColor: colors.dangerBright,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  transferTagText: { fontFamily: fonts.bodyBold, fontSize: text.tag, color: "#fff", letterSpacing: 0.4 },
  transferToHint: { marginTop: 4, fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.dangerDark },
  invStore: { fontFamily: fonts.bodyBold, fontSize: text.small, color: colors.navy2, paddingRight: 12 },
  invDate: { marginTop: 2, fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.navy2 },
  invAmt: { marginTop: 6, fontFamily: fonts.displayBold, fontSize: text.body, color: colors.navy },
  invAmtNegative: { color: colors.dangerDark },
  invTapHint: { marginTop: 4, fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.tealDark },
  offCard: { position: "relative", backgroundColor: colors.amberTint2, borderWidth: 1, borderColor: colors.amberLine, borderRadius: 12, padding: 9 },
  offCardExpired: { backgroundColor: "#F1F3F5", borderColor: colors.line, opacity: 0.6 },
  offCardRedeemed: { backgroundColor: "#F1F3F5", borderColor: colors.line, opacity: 0.75 },
  offLiveTag: {
    position: "absolute",
    top: -7,
    right: 7,
    backgroundColor: colors.teal,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 999,
  },
  offActivatedTag: { backgroundColor: colors.navy },
  offRedeemedTag: { backgroundColor: colors.muted2 },
  offLiveTagText: { fontFamily: fonts.bodyBold, fontSize: text.tag, color: "#fff", letterSpacing: 0.4 },
  offPct: {
    alignSelf: "flex-start",
    fontFamily: fonts.displayExtraBold,
    fontSize: text.caption,
    color: colors.amberInk,
    backgroundColor: colors.amberLine,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    marginBottom: 6,
    overflow: "hidden",
  },
  offPctExpired: { color: colors.muted2, backgroundColor: colors.line, textDecorationLine: "line-through" },
  offMerchant: { fontFamily: fonts.bodyBold, fontSize: text.small, color: colors.navy2 },
  offDesc: { marginTop: 3, fontFamily: fonts.bodyMedium, fontSize: text.caption, lineHeight: 14.5, color: colors.amberInk },
  offExpRow: { marginTop: 6, flexDirection: "row", alignItems: "center", gap: 3 },
  offExp: { fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.amberInk2 },
  offTextExpired: { color: colors.muted2 },
  offTapHint: { marginTop: 5, fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.tealDark },
  emptyNote: { fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.navy2, textAlign: "center", padding: 14 },
  shareBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginHorizontal: 20,
    marginTop: 10,
    marginBottom: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    backgroundColor: colors.navy,
    borderRadius: 16,
  },
  shareBarCount: { fontFamily: fonts.bodyBold, fontSize: text.body, color: "#fff" },
  shareBarBtn: { flexDirection: "row", alignItems: "center", gap: 6, backgroundColor: colors.teal, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 11 },
  shareBarBtnText: { fontFamily: fonts.bodyBold, fontSize: text.meta, color: "#052B26" },
});
