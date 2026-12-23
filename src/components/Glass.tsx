import React from "react";
import { Platform, StyleProp, StyleSheet, View, ViewStyle } from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { GlassView, isGlassEffectAPIAvailable, isLiquidGlassAvailable } from "expo-glass-effect";

/**
 * The app's one glass surface, so every phone gets the best version it can
 * actually draw:
 *
 *   iOS 26+        Apple's Liquid Glass (UIGlassEffect), the real thing —
 *                  refracts and blurs whatever scrolls under it.
 *   iOS 15.1–18    Apple's frosted material (UIBlurEffect). Looks almost the
 *                  same, without the light bending at the edges.
 *   Android        A solid tinted surface. Google's answer to Liquid Glass,
 *                  Material 3 Expressive, is deliberately solid rather than
 *                  see-through, and a solid surface looks identical on every
 *                  Android phone back to 7.0, where real-time blur is not
 *                  dependable before Android 12.
 *
 * Both iOS paths fall back to an opaque surface on their own when the person
 * has Reduce Transparency switched on, so there is nothing to handle here.
 *
 * Liquid Glass is checked twice on purpose: some iOS 26 betas report the
 * design as available while the API itself is missing, and using it then
 * crashes (expo/expo#40911).
 */
export const LIQUID_GLASS =
  Platform.OS === "ios" && isLiquidGlassAvailable() && isGlassEffectAPIAvailable();

export const IS_IOS = Platform.OS === "ios";
export const IS_ANDROID = Platform.OS === "android";

/** Material 3 tonal surfaces built from the brand's oxblood and orange. */
export const material = {
  surface: "#FFF8F5",
  container: "#F3E4DE",
  containerLow: "#F6E9E4",
  indicator: "#FFD9C2",
} as const;

interface Props {
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
  /** Shape. Glass needs its corner radius set on the glass itself. */
  radius: number;
  /** Lets iOS 26 glass react to touch (it flexes and brightens), for buttons. */
  interactive?: boolean;
  /** What Android shows instead of glass. */
  androidColor?: string;
}

export function Glass({ style, children, radius, interactive, androidColor = material.container }: Props) {
  if (LIQUID_GLASS) {
    return (
      <GlassView
        glassEffectStyle="regular"
        colorScheme="light"
        isInteractive={interactive}
        style={[style, { borderRadius: radius }]}
      >
        {children}
      </GlassView>
    );
  }
  if (IS_IOS) {
    return (
      <BlurView
        intensity={70}
        tint="systemThinMaterialLight"
        style={[style, styles.frosted, { borderRadius: radius }]}
      >
        {children}
      </BlurView>
    );
  }
  return <View style={[style, { borderRadius: radius, backgroundColor: androidColor }]}>{children}</View>;
}

/**
 * The soft highlight across the top of a solid card that makes it look like
 * glass laid over colour — iPhone only, to match Liquid Glass. Put it first
 * inside the card so the card's content draws over it. Android cards stay
 * flat, as Material 3 does.
 */
export function Sheen({ radius }: { radius: number }) {
  if (!IS_IOS) return null;
  return (
    <LinearGradient
      pointerEvents="none"
      colors={["rgba(255,255,255,0.18)", "rgba(255,255,255,0.04)", "rgba(255,255,255,0)"]}
      locations={[0, 0.4, 0.7]}
      start={{ x: 0.2, y: 0 }}
      end={{ x: 0.5, y: 1 }}
      style={[StyleSheet.absoluteFill, styles.sheen, { borderRadius: radius }]}
    />
  );
}

/** Corner radius for the big cards: rounder on both, Material's 20 on Android. */
export const CARD_RADIUS = IS_IOS ? 18 : 20;

const styles = StyleSheet.create({
  sheen: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: "rgba(255,255,255,0.45)" },
  // Frosted blur has nothing to show over a plain background — tested on
  // the simulator, a search box drawn this way all but vanished on Home. A
  // milky fill and a fine outline keep it readable as a control everywhere,
  // while anything scrolling under it still blurs through.
  frosted: {
    overflow: "hidden",
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: "rgba(122,85,96,0.22)",
    backgroundColor: "rgba(255,255,255,0.62)",
  },
});
