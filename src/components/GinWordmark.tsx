import React from "react";
import Svg, {
  Defs,
  G,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";

/**
 * The GiN wordmark: the orange swoosh, slanted G, orange i (its dot is the
 * GiN tile, leaning with the letter) and N. Drawn from the same file as the
 * website's header logo (shared/gin-wordmark.svg on ginapp.ca), so the app
 * and the site show one design. `height` sets the size; width follows.
 */
const RATIO = 1.8906;

export function GinWordmark({ height = 24 }: { height?: number }) {
  return (
    <Svg
      width={height * RATIO}
      height={height}
      viewBox="39 60 605 320"
      accessibilityLabel="GiN"
    >
      <Defs>
        <LinearGradient id="s" x1="0" y1="1" x2="1" y2="0">
          <Stop offset="0" stopColor="#E85D04" />
          <Stop offset=".55" stopColor="#FF7A1A" />
          <Stop offset="1" stopColor="#FDB515" />
        </LinearGradient>
      </Defs>
      <Path
        d="M 440 94 C 330 18, 40 24, 40 245 C 40 330, 100 378, 178 378 C 218 378, 252 367, 282 350 C 248 358, 218 360, 192 360 C 130 360, 86 318, 86 250 C 86 104, 290 50, 440 94 Z"
        fill="url(#s)"
      />
      <G transform="translate(150 122) skewX(-10)">
        <G transform="translate(226.0 8.0) scale(0.64)">
          <Rect width="100" height="100" rx="22" fill="#4A1620" />
          <G transform="translate(12 12)">
            <Rect width="34" height="34" rx="4.5" fill="#FFFFFF" />
            <Rect x="5" y="6" width="12" height="4.2" rx="2.1" fill="#D9CDD0" />
            <Rect x="24" y="6" width="6" height="4.2" rx="2.1" fill="#FFD9BF" />
            <Rect
              x="5"
              y="13.6"
              width="24"
              height="2.4"
              rx="1.2"
              fill="#E8DFE1"
            />
            <Rect
              x="5"
              y="18.2"
              width="18"
              height="2.4"
              rx="1.2"
              fill="#E8DFE1"
            />
            <Rect
              x="5"
              y="24.4"
              width="25"
              height="0.9"
              rx="0.45"
              fill="#F1EBEC"
            />
            <Rect
              x="5"
              y="27.6"
              width="6"
              height="2.2"
              rx="1.1"
              fill="#E8DFE1"
            />
            <Rect
              x="21"
              y="27.6"
              width="9"
              height="2.2"
              rx="1.1"
              fill="#FFD9BF"
            />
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
            <Rect
              x="5"
              y="13.6"
              width="24"
              height="2.4"
              rx="1.2"
              fill="#E8DFE1"
            />
            <Rect
              x="5"
              y="18.2"
              width="18"
              height="2.4"
              rx="1.2"
              fill="#E8DFE1"
            />
            <Rect
              x="5"
              y="24.4"
              width="25"
              height="0.9"
              rx="0.45"
              fill="#F1EBEC"
            />
            <Rect
              x="5"
              y="27.6"
              width="6"
              height="2.2"
              rx="1.1"
              fill="#E8DFE1"
            />
            <Rect
              x="21"
              y="27.6"
              width="9"
              height="2.2"
              rx="1.1"
              fill="#FFD9BF"
            />
          </G>
          <G transform="translate(54 54)">
            <Rect width="34" height="34" rx="4.5" fill="#FFFFFF" />
            <Rect x="5" y="6" width="12" height="4.2" rx="2.1" fill="#D9CDD0" />
            <Rect x="24" y="6" width="6" height="4.2" rx="2.1" fill="#FFD9BF" />
            <Rect
              x="5"
              y="13.6"
              width="24"
              height="2.4"
              rx="1.2"
              fill="#E8DFE1"
            />
            <Rect
              x="5"
              y="18.2"
              width="18"
              height="2.4"
              rx="1.2"
              fill="#E8DFE1"
            />
            <Rect
              x="5"
              y="24.4"
              width="25"
              height="0.9"
              rx="0.45"
              fill="#F1EBEC"
            />
            <Rect
              x="5"
              y="27.6"
              width="6"
              height="2.2"
              rx="1.1"
              fill="#E8DFE1"
            />
            <Rect
              x="21"
              y="27.6"
              width="9"
              height="2.2"
              rx="1.1"
              fill="#FFD9BF"
            />
          </G>
        </G>
        <Path
          d="M 161.2 48.5 A 77 77 0 1 0 181 100"
          fill="none"
          stroke="#4A1620"
          strokeWidth={54}
        />
        <Path d="M 106 86 H 208 V 101 L 190 130 H 106 Z" fill="#4A1620" />
        <Path d="M 232 84 H 284 V 200 H 232 Z" fill="#E85D04" />
        <Path
          d="M 308 200 V 0 H 360 L 440 116 V 0 H 492 V 200 H 440 L 360 84 V 200 Z"
          fill="#4A1620"
        />
      </G>
    </Svg>
  );
}
