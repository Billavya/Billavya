import { Platform } from "react-native";

/**
 * The app's one text scale. Every fontSize outside the digital receipt
 * (InvoiceDetailModal's receipt, which keeps its own printed-receipt look)
 * comes from here, so the same kind of text is the same size on every
 * screen. Nothing is smaller than 11 — Apple's minimum for legible text —
 * except all-caps tags (NEW, SPOTLIGHT, TRANSFERRED), which use `tag`.
 */
export const text = {
  /** All-caps tags and badges only. */
  tag: 10,
  /** Smallest readable text: captions, hints, tab labels. */
  caption: 11,
  /** Secondary lines under a title: dates, places, notes. */
  small: 12,
  /** Supporting text in rows and cards. */
  meta: 13,
  /** Default body text, row titles, inputs. */
  body: 14,
  /** Emphasised rows, card titles, buttons. */
  callout: 16,
  /** Sheet and modal titles. */
  title: 18,
  /** Screen titles. */
  heading: 20,
  /** Large headings. */
  large: 22,
  /** Hero numbers and big headings. */
  hero: 28,
  /** The largest display text. */
  display: 34,
} as const;

/** Shared control sizes, so buttons look the same from screen to screen. */
export const control = {
  /** Main actions: Create account, Activate, Confirm, Close. */
  primary: 50,
  /** Secondary actions: Share, Directions. */
  secondary: 44,
  /** Round back / close buttons in screen headers. */
  backButton: 36,
  backRadius: Platform.OS === "ios" ? 18 : 12,
} as const;
