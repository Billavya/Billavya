import React from "react";
import Svg, { G, Path, Rect } from "react-native-svg";

/**
 * The GiN logo tile: a maroon rounded square holding four invoice cards, the
 * top-right one orange with a rising arrow. The same drawing as the app icon
 * (assets/icon.png) and the website (shared/gin-mark.svg, and the dot of the
 * i in shared/gin-wordmark.svg), so the brand looks the same everywhere.
 */
export function GinLogo({ size = 24 }: { size?: number }) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      accessibilityLabel="GiN"
    >
      <Rect width="100" height="100" rx="22" fill="#4A1620" />
      <G transform="translate(12 12)">
        <Rect width="34" height="34" rx="4.5" fill="#FFFFFF" />
        <Rect x="5" y="6" width="12" height="4.2" rx="2.1" fill="#D9CDD0" />
        <Rect x="24" y="6" width="6" height="4.2" rx="2.1" fill="#FFD9BF" />
        <Rect x="5" y="13.6" width="24" height="2.4" rx="1.2" fill="#E8DFE1" />
        <Rect x="5" y="18.2" width="18" height="2.4" rx="1.2" fill="#E8DFE1" />
        <Rect x="5" y="24.4" width="25" height="0.9" rx="0.45" fill="#F1EBEC" />
        <Rect x="5" y="27.6" width="6" height="2.2" rx="1.1" fill="#E8DFE1" />
        <Rect x="21" y="27.6" width="9" height="2.2" rx="1.1" fill="#FFD9BF" />
      </G>
      <G transform="translate(54 12)">
        <Rect width="34" height="34" rx="4.5" fill="#FF7A1A" />
        <Path
          d="M7 24.5 L14.5 17 L19 20.2 L26 12.2"
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={2.6}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <Path d="M21.6 10.4 L28.6 9.2 L27.6 16.2 Z" fill="#FFFFFF" />
      </G>
      <G transform="translate(12 54)">
        <Rect width="34" height="34" rx="4.5" fill="#FFFFFF" />
        <Rect x="5" y="6" width="12" height="4.2" rx="2.1" fill="#D9CDD0" />
        <Rect x="24" y="6" width="6" height="4.2" rx="2.1" fill="#FFD9BF" />
        <Rect x="5" y="13.6" width="24" height="2.4" rx="1.2" fill="#E8DFE1" />
        <Rect x="5" y="18.2" width="18" height="2.4" rx="1.2" fill="#E8DFE1" />
        <Rect x="5" y="24.4" width="25" height="0.9" rx="0.45" fill="#F1EBEC" />
        <Rect x="5" y="27.6" width="6" height="2.2" rx="1.1" fill="#E8DFE1" />
        <Rect x="21" y="27.6" width="9" height="2.2" rx="1.1" fill="#FFD9BF" />
      </G>
      <G transform="translate(54 54)">
        <Rect width="34" height="34" rx="4.5" fill="#FFFFFF" />
        <Rect x="5" y="6" width="12" height="4.2" rx="2.1" fill="#D9CDD0" />
        <Rect x="24" y="6" width="6" height="4.2" rx="2.1" fill="#FFD9BF" />
        <Rect x="5" y="13.6" width="24" height="2.4" rx="1.2" fill="#E8DFE1" />
        <Rect x="5" y="18.2" width="18" height="2.4" rx="1.2" fill="#E8DFE1" />
        <Rect x="5" y="24.4" width="25" height="0.9" rx="0.45" fill="#F1EBEC" />
        <Rect x="5" y="27.6" width="6" height="2.2" rx="1.1" fill="#E8DFE1" />
        <Rect x="21" y="27.6" width="9" height="2.2" rx="1.1" fill="#FFD9BF" />
      </G>
    </Svg>
  );
}
