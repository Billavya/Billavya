import React, { useEffect, useState } from "react";
import { control, text } from "@/theme/type";
import { Dimensions, Linking, Modal, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Path } from "react-native-svg";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { LiveOffer, setOfferActivated } from "@/services/offers";
import { useToast } from "@/components/Toast";

interface Props {
  offer: LiveOffer | null;
  onClose: () => void;
}

// See InvoiceDetailModal for why this needs a real computed pixel height —
// a plain percentage maxHeight plus flexShrink isn't enough on its own.
const MAX_SCROLL_HEIGHT = Math.round(Dimensions.get("window").height * 0.8);

async function shareOffer(offer: LiveOffer, code: string) {
  const lines = [
    `${offer.pct} at ${offer.merchant}`,
    offer.desc,
    offer.exp,
    "",
    `Activation code: ${code}`,
    "Sent via GiN",
  ];
  try {
    await Share.share({ message: lines.join("\n"), title: `${offer.pct} — ${offer.merchant}` });
  } catch {
    /* user dismissed */
  }
}

/** A short, stable-looking redemption code derived from the offer's own id. */
function activationCode(offerId: string): string {
  return "AVL-" + offerId.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase();
}

/**
 * The campaign push already builds a ready-made Google Maps search link
 * (locationMapUrl) from the merchant's address — same "search by address"
 * scheme used everywhere else in the app, no geocoding API/key needed. Older
 * offers pushed before that field existed only have merchantAddress, so this
 * falls back to building the same kind of link from it; with neither, there's
 * nowhere to send the customer and the button doesn't render at all.
 */
function directionsUrl(offer: LiveOffer): string | null {
  if (offer.locationMapUrl) return offer.locationMapUrl;
  if (offer.merchantAddress) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(offer.merchantAddress)}`;
  return null;
}

async function openDirections(url: string) {
  try {
    await Linking.openURL(url);
  } catch {
    /* no maps app / browser available to handle it — fail silently, nothing else to do */
  }
}

/** Tap-to-open detail sheet for a live, personalized offer — view it, share it, or activate it. */
export function OfferDetailModal({ offer, onClose }: Props) {
  const { showToast } = useToast();
  // See InvoiceDetailModal for why this matters — the bottom safe-area
  // inset (home indicator gesture bar) isn't part of the window height at
  // all, so without it the last button/hint can render unreachably close to
  // (or under) that bar on a real device, even though it scrolls "fully".
  const insets = useSafeAreaInsets();
  const [localActivated, setLocalActivated] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setLocalActivated(undefined);
  }, [offer?.id]);

  const isActivated = localActivated !== undefined ? localActivated : !!offer?.activated;
  const mapUrl = offer ? directionsUrl(offer) : null;
  // Once a merchant's POS has actually applied this offer to a bill, it's
  // spent — no Undo, no re-activating, regardless of the `activated` flag.
  // One offer, one use.
  const isRedeemed = !!offer?.redeemedAtMs;

  async function activate() {
    if (!offer || busy) return;
    setLocalActivated(true);
    setBusy(true);
    try {
      await setOfferActivated(offer.id, true);
      showToast("Offer activated — show this screen to redeem");
    } catch {
      setLocalActivated(false);
      showToast("Couldn't activate — check your connection");
    } finally {
      setBusy(false);
    }
  }

  async function undoActivate() {
    if (!offer || busy) return;
    setLocalActivated(false);
    setBusy(true);
    try {
      await setOfferActivated(offer.id, false);
    } catch {
      setLocalActivated(true);
      showToast("Couldn't undo — check your connection");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={!!offer} transparent animationType="slide" onRequestClose={onClose}>
      {/* See InvoiceDetailModal for the full story: a full-screen overlay
          Pressable sitting on top of the sheet — not just the sheet's own
          wrapper — was what actually intercepted every scroll gesture, no
          matter how the sheet itself was built. Tap-to-dismiss now lives on
          its own sibling Pressable covering only the space above the sheet,
          so it never overlaps the ScrollView at all. */}
      <View style={styles.overlay}>
        <Pressable style={styles.dismissZone} onPress={onClose} />
        <View style={styles.sheet}>
          {offer && (
            <ScrollView
              style={styles.scrollBody}
              contentContainerStyle={[styles.scrollContent, { paddingBottom: 30 + insets.bottom }]}
              showsVerticalScrollIndicator
              persistentScrollbar
            >
              <Pressable style={styles.backCenterBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel="Back">
                <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                  <Path d="M15 5 8 12l7 7" stroke={colors.navy} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
                </Svg>
              </Pressable>

              <View style={[styles.forYouTag, isRedeemed && styles.redeemedTag]}>
                <Text style={styles.forYouTagText}>{isRedeemed ? "REDEEMED" : "FOR YOU"}</Text>
              </View>

              <Text style={styles.pct}>{offer.pct}</Text>
              <Text style={styles.merchant}>{offer.merchant}</Text>
              <Text style={styles.desc}>{offer.desc}</Text>

              <View style={styles.expRow}>
                <Svg width={12} height={12} viewBox="0 0 24 24" fill="none">
                  <Circle cx="12" cy="12" r="9" stroke={colors.amberInk2} strokeWidth={1.8} />
                  <Path d="M12 7v5l3 2" stroke={colors.amberInk2} strokeWidth={1.8} strokeLinecap="round" />
                </Svg>
                <Text style={styles.expText}>{offer.exp}</Text>
              </View>

              {!!mapUrl && (
                <Pressable style={styles.directionsBtn} onPress={() => openDirections(mapUrl)} accessibilityRole="button" accessibilityLabel={`Get directions to ${offer.merchant}`}>
                  <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                    <Path d="M12 21s7-7.4 7-12.4A7 7 0 0 0 5 8.6C5 13.6 12 21 12 21Z" stroke={colors.navy2} strokeWidth={1.8} strokeLinejoin="round" />
                    <Circle cx="12" cy="8.6" r="2.4" stroke={colors.navy2} strokeWidth={1.8} />
                  </Svg>
                  <Text style={styles.directionsBtnText}>Get directions to {offer.merchant}</Text>
                </Pressable>
              )}

              {!!offer.criterion && (
                <View style={styles.whyBox}>
                  <Text style={styles.whyLabel}>WHY YOU GOT THIS</Text>
                  <Text style={styles.whyText}>{offer.criterion}</Text>
                </View>
              )}

              {isRedeemed ? (
                <View style={styles.redeemedBox}>
                  <View style={styles.activatedHead}>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <Path d="M5 13l4 4L19 7" stroke={colors.muted} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                    <Text style={styles.redeemedTitle}>Redeemed — this offer is used</Text>
                  </View>
                  <Text style={styles.redeemedHint}>
                    Applied at {offer.merchant}
                    {offer.redeemedAtMs
                      ? " on " + new Date(offer.redeemedAtMs).toLocaleDateString([], { month: "short", day: "numeric" })
                      : ""}
                    . One offer, one visit — this code can't be used again.
                  </Text>
                </View>
              ) : isActivated ? (
                <View style={styles.activatedBox}>
                  <View style={styles.activatedHead}>
                    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                      <Path d="M5 13l4 4L19 7" stroke={colors.amberInk2} strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                    <Text style={styles.activatedTitle}>Activated — ready to redeem</Text>
                  </View>
                  <Text style={styles.activatedCode}>{activationCode(offer.id)}</Text>
                  <Text style={styles.activatedHint}>Show this screen to the cashier at {offer.merchant}.</Text>
                  <Pressable onPress={undoActivate} disabled={busy}>
                    <Text style={styles.undoLink}>{busy ? "Undoing…" : "Undo activation"}</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable style={[styles.activateBtn, busy && styles.btnDisabled]} onPress={activate} disabled={busy}>
                  <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
                    <Path d="M5 13l4 4L19 7" stroke="#fff" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" />
                  </Svg>
                  <Text style={styles.activateBtnText}>{busy ? "Activating…" : "Activate offer"}</Text>
                </Pressable>
              )}

              {!isRedeemed && (
                <>
                  <Pressable style={styles.shareBtn} onPress={() => shareOffer(offer, activationCode(offer.id))}>
                    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
                      <Path d="M12 3v13M8 7l4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" stroke={colors.navy2} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
                    </Svg>
                    <Text style={styles.shareBtnText}>Share this offer</Text>
                  </Pressable>
                  <Text style={styles.hint}>Activating gives you a code to redeem at checkout — sharing sends it to someone else.</Text>
                </>
              )}
            </ScrollView>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(11,37,69,0.45)" },
  dismissZone: { flex: 1 },
  sheet: { backgroundColor: colors.card, borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  // Padding now lives on the ScrollView's own content, not the sheet — see
  // InvoiceDetailModal for why: it needs the real bottom safe-area inset
  // added in, which only the component (not a static StyleSheet) can know.
  scrollContent: { padding: 20, paddingBottom: 30 },
  // Offer copy length varies a lot per campaign/customer — cap the sheet and
  // let this scroll instead of running offscreen on longer descriptions.
  scrollBody: { maxHeight: MAX_SCROLL_HEIGHT },
  backCenterBtn: {
    alignSelf: "center",
    width: control.backButton,
    height: control.backButton,
    borderRadius: control.backRadius,
    backgroundColor: colors.appBg,
    borderWidth: 1,
    borderColor: colors.line,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 14,
  },
  forYouTag: { alignSelf: "flex-start", backgroundColor: colors.teal, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, marginBottom: 10 },
  redeemedTag: { backgroundColor: colors.muted2 },
  forYouTagText: { fontFamily: fonts.bodyBold, fontSize: text.tag, color: "#fff", letterSpacing: 0.5 },
  pct: {
    alignSelf: "flex-start",
    fontFamily: fonts.displayExtraBold,
    fontSize: text.callout,
    color: colors.amberInk,
    backgroundColor: colors.amberLine,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    marginBottom: 10,
    overflow: "hidden",
  },
  merchant: { fontFamily: fonts.displayBold, fontSize: text.heading, color: colors.navy },
  desc: { marginTop: 6, fontFamily: fonts.bodyRegular, fontSize: text.body, lineHeight: 21.5, color: colors.navy2 },
  expRow: { marginTop: 10, flexDirection: "row", alignItems: "center", gap: 5 },
  expText: { fontFamily: fonts.bodySemibold, fontSize: text.small, color: colors.amberInk2 },
  directionsBtn: {
    marginTop: 12,
    height: control.secondary,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: colors.line,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  directionsBtnText: { fontFamily: fonts.bodyBold, fontSize: text.small, color: colors.navy2 },
  whyBox: { marginTop: 16, backgroundColor: colors.appBg, borderRadius: 12, padding: 12 },
  whyLabel: { fontFamily: fonts.bodyBold, fontSize: text.tag, letterSpacing: 0.6, color: colors.muted2, marginBottom: 4 },
  whyText: { fontFamily: fonts.bodyMedium, fontSize: text.meta, lineHeight: 19, color: colors.navy2 },

  activateBtn: {
    marginTop: 18,
    height: control.primary,
    borderRadius: 14,
    backgroundColor: colors.teal,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 9,
  },
  btnDisabled: { opacity: 0.6 },
  activateBtnText: { fontFamily: fonts.bodyBold, fontSize: text.callout, color: "#052B26" },

  // Gold/amber, not the brand accent — this is the one reward-reveal
  // moment in the app, and gold reads as "you won something" where teal
  // reads as a generic confirmation checkmark.
  activatedBox: { marginTop: 18, backgroundColor: colors.amberTint, borderWidth: 1.5, borderColor: colors.gold, borderRadius: 14, padding: 14, alignItems: "center" },
  activatedHead: { flexDirection: "row", alignItems: "center", gap: 7 },
  activatedTitle: { fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.amberInk2 },
  activatedCode: { marginTop: 10, fontFamily: fonts.displayExtraBold, fontSize: text.large, letterSpacing: 2, color: colors.amberInk },
  activatedHint: { marginTop: 6, fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.amberInk2, textAlign: "center" },
  undoLink: { marginTop: 10, fontFamily: fonts.bodySemibold, fontSize: text.caption, color: colors.muted2, textDecorationLine: "underline" },

  redeemedBox: { marginTop: 18, backgroundColor: colors.appBg, borderWidth: 1.5, borderColor: colors.line, borderRadius: 14, padding: 14, alignItems: "center" },
  redeemedTitle: { fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.muted },
  redeemedHint: { marginTop: 8, fontFamily: fonts.bodyMedium, fontSize: text.caption, color: colors.muted, textAlign: "center", lineHeight: 17 },

  shareBtn: {
    marginTop: 10,
    height: control.secondary,
    borderRadius: 13,
    borderWidth: 1.5,
    borderColor: colors.line,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  shareBtnText: { fontFamily: fonts.bodyBold, fontSize: text.body, color: colors.navy2 },
  hint: { marginTop: 10, fontFamily: fonts.bodyRegular, fontSize: text.caption, lineHeight: 16.5, color: colors.navy2, textAlign: "center" },
});
