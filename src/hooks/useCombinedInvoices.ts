import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import { useProfileId } from "@/utils/profileId";
import { subscribeAllInvoices, LiveInvoice, effectiveCountry } from "@/services/invoices";
import { CountryCode, LOCALES, useLocaleCountry } from "@/config/locale";
import { ALL_INVOICES, FOLDERS, Folder, FolderIconKey } from "@/data/folders";
import { getDefaultLocation, inferLocation } from "@/utils/location";
import { useSeenInvoices } from "@/utils/seenInvoices";
import { parseDateLabel } from "@/utils/dateLabel";
import { convertAmount, useFx } from "@/services/fxRates";

export interface CombinedInvoice {
  key: string;
  /** The country the bill was paid in — its amounts are in that country's currency. */
  country: CountryCode;
  /** Exact time paid; only bills pushed by a real POS have one. */
  paidAtMs?: number;
  folder: FolderIconKey;
  store: string;
  date: string;
  month: string;
  amount: number;
  location: string;
  live?: boolean;
  unseen?: boolean;
  favorite?: boolean;
  giftLabel?: boolean;
  warranty?: boolean;
  otherLabel?: boolean;
  otherFolderId?: string | null;
  detail?: LiveInvoice;
  /** Set once this invoice has been passed to someone else — excluded from every count/sum. */
  transferredTo?: string | null;
  /** Set once this invoice's bill has been split — your own portion, and the total people it was shared between (including you). */
  splitYourShare?: number | null;
  splitCount?: number | null;
}

export interface Bucket {
  count: number;
  amount: number;
}

export interface CombinedInvoicesResult {
  /** The curated sample invoices plus anything the POS has pushed for this profile. */
  invoices: CombinedInvoice[];
  /** Folder cards + top summary: each folder's baseline total with live invoices added on top. */
  folders: Folder[];
  totalCount: number;
  totalAmount: number;
  byFolder: Record<string, Bucket>;
  byLocation: Record<string, Bucket>;
  byMonth: Record<string, Bucket>;
  /** % change in spend, current calendar month vs. the immediately previous one — recomputed live. */
  trendPercent: number;
  /**
   * Real current-calendar-month count/amount across every folder — what the
   * Home screen's "THIS MONTH" stat strip should actually show. `totalCount`/
   * `totalAmount` above are all-time; they used to be mislabeled "this
   * month" on screen even though nothing here actually filtered by month.
   */
  currentMonthCount: number;
  currentMonthAmount: number;
  /**
   * Per-folder current vs. previous calendar month totals — e.g. for the
   * Folder Detail screen's variance banner ("$450 this month, +12% vs last
   * month"). Keyed by folder name.
   */
  byFolderMonth: Record<string, { current: Bucket; previous: Bucket }>;
  /** Call once an invoice has been opened — clears its "NEW"/unseen indicator for good. */
  markSeen: (key: string) => void;

  // ---- Travel view ----
  // Every total above is for the HOME country only, in its own currency, so
  // nothing ever adds rupees to dollars. Bills from other countries are
  // still in `invoices` (never hidden) and are summed per country below.
  homeCountry: CountryCode;
  /** The same totals as above, worked out for each country that has bills. */
  byCountry: Partial<Record<CountryCode, Aggregate>>;
  /** Other countries with bills paid in the LAST 12 MONTHS, most recent first.
   *  Empty for anyone who hasn't shopped abroad in that time; a trip drops
   *  out a year after its last bill, and the country chips go with it. */
  travel: TravelCountry[];
  /** True when `travel` isn't empty: show the country chips and labels. */
  travelling: boolean;
  /** The foreign country of the most recent bill, if the shopper's latest bill was abroad. */
  currentlyAbroad: CountryCode | null;

  // ---- Display currency ----
  /** The currency "All" is shown in: the one picked in Profile, else the home currency. */
  displayCode: string;
  /** Every bill, all countries, converted into `displayCode` at the rate on
   *  the day it was paid. Null until rates have loaded (first launch offline),
   *  in which case screens fall back to the home-country totals. */
  displayView: Aggregate | null;
  /** One amount converted into `displayCode`; null when no rate is available. */
  toDisplay: (amount: number, country: CountryCode, paidAtMs?: number) => number | null;
}

export interface Aggregate {
  folders: Folder[];
  totalCount: number;
  totalAmount: number;
  byFolder: Record<string, Bucket>;
  byLocation: Record<string, Bucket>;
  byMonth: Record<string, Bucket>;
  trendPercent: number;
  currentMonthCount: number;
  currentMonthAmount: number;
  byFolderMonth: Record<string, { current: Bucket; previous: Bucket }>;
}

export interface TravelCountry {
  country: CountryCode;
  /** Bills paid there in the last 12 months (transferred ones excluded). */
  last12Months: Bucket;
  /** Bills paid there in the current calendar month. */
  currentMonth: Bucket;
  /** First and last bill there in the last 12 months — the dates on the trip card. */
  firstMs: number;
  lastMs: number;
}

const MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The month a bill belongs to, year included: "Dec" for this year, "Dec 2025"
 * for any other year. Read from the exact time paid when the bill has one.
 * It used to come from the date text alone ("Dec 23 · 7:14 PM", often with
 * no year), so a bill from last December counted as THIS December in the
 * Home strip, the folder's month comparison and the trend.
 */
function monthKeyOf(d: Date, now = new Date()): string {
  const abbr = MONTH_ABBR[d.getMonth()];
  return d.getFullYear() === now.getFullYear() ? abbr : `${abbr} ${d.getFullYear()}`;
}
function monthOf(dateLabel: string, paidAtMs?: number): string {
  if (paidAtMs) return monthKeyOf(new Date(paidAtMs));
  const t = parseDateLabel(dateLabel);
  return t != null ? monthKeyOf(new Date(t)) : dateLabel.split(" ")[0] || "—";
}
/** This month's and last month's keys, matching monthOf (January's "last month" is "Dec <last year>"). */
function currentAndPreviousKeys(now = new Date()): { current: string; previous: string } {
  return {
    current: monthKeyOf(now, now),
    previous: monthKeyOf(new Date(now.getFullYear(), now.getMonth() - 1, 1), now),
  };
}

/**
 * What a live invoice counts as everywhere EXCEPT its own detail copy: once
 * split, only your own share is real ongoing spend from here on out (the
 * rest is money you're owed back) — same treatment Transfer already gets,
 * just partial instead of total. The invoice's own receipt (items, subtotal,
 * "Total paid") is untouched — that reads `total` straight off `detail`.
 */
function effectiveAmount(li: LiveInvoice): number {
  return li.splitYourShare ?? li.total;
}

/** Current month's spend vs. the previous month's, from the same data the Month chart uses. */
function computeTrend(byMonth: Record<string, Bucket>): number {
  const { current, previous } = currentAndPreviousKeys();
  const currentAmount = byMonth[current]?.amount ?? 0;
  const previousAmount = byMonth[previous]?.amount ?? 0;
  if (previousAmount > 0) return Math.round(((currentAmount - previousAmount) / previousAmount) * 100);
  return currentAmount > 0 ? 100 : 0;
}

function toCountry(raw: string): CountryCode {
  return (raw in LOCALES ? raw : "India") as CountryCode;
}

/**
 * Counts and sums for ONE country's bills. Folder cards count only real,
 * POS-pushed bills; the month and location buckets include the sample bills
 * too — both exactly as before the travel view existed.
 */
function aggregate(invoices: CombinedInvoice[]): Aggregate {
  // Folder cards and the top summary strip show ONLY real, POS-pushed
  // invoices — no fixed baseline number mixed in. Transferred invoices are
  // skipped — they no longer belong to this profile's totals. Split invoices
  // count for only your own share (see effectiveAmount above).
  const liveByFolder: Record<string, Bucket> = {};
  for (const inv of invoices) {
    if (!inv.live || inv.transferredTo) continue;
    const b = (liveByFolder[inv.folder] ||= { count: 0, amount: 0 });
    b.count += 1;
    b.amount += inv.amount;
  }
  const folders: Folder[] = FOLDERS.map((f) => {
    const extra = liveByFolder[f.name];
    return { ...f, count: extra?.count ?? 0, amount: extra?.amount ?? 0 };
  });
  const totalCount = folders.reduce((s, f) => s + f.count, 0);
  const totalAmount = folders.reduce((s, f) => s + f.amount, 0);

  const byFolder: Record<string, Bucket> = {};
  for (const f of folders) byFolder[f.name] = { count: f.count, amount: f.amount };

  const byLocation: Record<string, Bucket> = {};
  const byMonth: Record<string, Bucket> = {};
  const byFolderMonth: Record<string, { current: Bucket; previous: Bucket }> = {};
  const now = new Date();
  const { current: currentMonthAbbr, previous: previousMonthAbbr } = currentAndPreviousKeys(now);
  for (const inv of invoices) {
    if (inv.transferredTo) continue;
    const l = (byLocation[inv.location] ||= { count: 0, amount: 0 });
    l.count += 1;
    l.amount += inv.amount;
    const m = (byMonth[inv.month] ||= { count: 0, amount: 0 });
    m.count += 1;
    m.amount += inv.amount;

    const fm = (byFolderMonth[inv.folder] ||= {
      current: { count: 0, amount: 0 },
      previous: { count: 0, amount: 0 },
    });
    if (inv.month === currentMonthAbbr) {
      fm.current.count += 1;
      fm.current.amount += inv.amount;
    } else if (inv.month === previousMonthAbbr) {
      fm.previous.count += 1;
      fm.previous.amount += inv.amount;
    }
  }

  return {
    folders,
    totalCount,
    totalAmount,
    byFolder,
    byLocation,
    byMonth,
    trendPercent: computeTrend(byMonth),
    currentMonthCount: byMonth[currentMonthAbbr]?.count ?? 0,
    currentMonthAmount: byMonth[currentMonthAbbr]?.amount ?? 0,
    byFolderMonth,
  };
}

/**
 * Single source of truth for "how many invoices, worth how much" — merges the
 * app's sample data with whatever the POS has actually pushed to this
 * profile's Avyaya ID, live. Used by the home screen (folder cards, top
 * summary strip, spend chart) and by Search, so every screen agrees.
 *
 * Bills from every country are loaded. The account's country is its home
 * country: the existing totals are for home only, and bills paid abroad are
 * totalled per country, in their own currency (see `travel`).
 */
function useCombinedInvoicesSource(): CombinedInvoicesResult {
  const { id: myId } = useProfileId();
  const homeCountry = useLocaleCountry();
  const [live, setLive] = useState<LiveInvoice[]>([]);
  const { isSeen, markSeen } = useSeenInvoices();
  const fx = useFx();
  const displayCode = fx.displayCode ?? LOCALES[homeCountry].currencyCode;

  useEffect(() => {
    if (!myId) return;
    return subscribeAllInvoices(myId, null, setLive);
  }, [myId]);

  return useMemo(() => {
    const liveFlat: CombinedInvoice[] = live.map((li) => {
      const country = toCountry(effectiveCountry(li));
      return {
        key: li.id,
        country,
        paidAtMs: li.createdAtMs,
        folder: li.folder as FolderIconKey,
        store: li.merchant,
        date: li.date,
        month: monthOf(li.date, li.createdAtMs),
        amount: effectiveAmount(li),
        location: inferLocation(li.merchantAddress) || getDefaultLocation(country),
        live: true,
        unseen: !isSeen(li.id),
        favorite: li.favorite,
        giftLabel: li.giftLabel,
        warranty: li.warranty,
        otherLabel: li.otherLabel,
        otherFolderId: li.otherFolderId,
        detail: li,
        transferredTo: li.transferredTo,
        splitYourShare: li.splitYourShare,
        splitCount: li.splitCount,
      };
    });

    // The built-in sample bills belong to the home country.
    const staticFlat: CombinedInvoice[] = ALL_INVOICES.map((inv, i) => {
      const key = `${inv.folder}-${i}`;
      return {
        key,
        country: homeCountry,
        folder: inv.folder,
        store: inv.store,
        date: inv.date,
        month: monthOf(inv.date),
        amount: inv.amount,
        location: getDefaultLocation(homeCountry),
        unseen: !!inv.unseen && !isSeen(key),
      };
    });

    const invoices = [...liveFlat, ...staticFlat];

    const groups: Partial<Record<CountryCode, CombinedInvoice[]>> = { [homeCountry]: [] };
    for (const inv of invoices) (groups[inv.country] ||= []).push(inv);
    const byCountry: Partial<Record<CountryCode, Aggregate>> = {};
    for (const c of Object.keys(groups) as CountryCode[]) byCountry[c] = aggregate(groups[c]!);
    const home = byCountry[homeCountry]!;

    // Travel in the last 12 months only (rolling). A trip drops out exactly a
    // year after its last bill, and the country chips go with it; they come
    // back the next time the shopper pays abroad.
    const now = new Date();
    const windowStart = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()).getTime();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const travelMap: Partial<Record<CountryCode, TravelCountry>> = {};
    let latest: CombinedInvoice | null = null;
    for (const inv of liveFlat) {
      if (inv.transferredTo || !inv.paidAtMs || inv.paidAtMs < windowStart) continue;
      if (!latest || inv.paidAtMs > (latest.paidAtMs ?? 0)) latest = inv;
      if (inv.country === homeCountry) continue;
      const t = (travelMap[inv.country] ||= {
        country: inv.country,
        last12Months: { count: 0, amount: 0 },
        currentMonth: { count: 0, amount: 0 },
        firstMs: inv.paidAtMs,
        lastMs: inv.paidAtMs,
      });
      t.last12Months.count += 1;
      t.last12Months.amount += inv.amount;
      if (inv.paidAtMs >= monthStart) {
        t.currentMonth.count += 1;
        t.currentMonth.amount += inv.amount;
      }
      t.firstMs = Math.min(t.firstMs, inv.paidAtMs);
      t.lastMs = Math.max(t.lastMs, inv.paidAtMs);
    }
    const travel = (Object.values(travelMap) as TravelCountry[]).sort((a, b) => b.lastMs - a.lastMs);
    const latestCountry = (latest as CombinedInvoice | null)?.country;
    const currentlyAbroad = latestCountry && latestCountry !== homeCountry ? latestCountry : null;

    // "All": every bill in one currency, each at its own day's rate. Sample
    // bills have no payment time, so they use today's rate.
    const toDisplay = (amount: number, country: CountryCode, paidAtMs?: number): number | null =>
      convertAmount(amount, LOCALES[country].currencyCode, displayCode, paidAtMs ?? Date.now(), fx.days);
    let convertible = true;
    const converted = invoices.map((inv) => {
      const v = toDisplay(inv.amount, inv.country, inv.paidAtMs);
      if (v == null) convertible = false;
      return { ...inv, amount: v ?? 0 };
    });
    const displayView = convertible ? aggregate(converted) : null;

    return {
      invoices,
      ...home,
      markSeen,
      homeCountry,
      byCountry,
      travel,
      travelling: travel.length > 0,
      currentlyAbroad,
      displayCode,
      displayView,
      toDisplay,
    };
  }, [live, isSeen, markSeen, homeCountry, displayCode, fx.days]);
}

const CombinedInvoicesContext = createContext<CombinedInvoicesResult | null>(null);

/**
 * Loads the bills ONCE for the whole app and shares them. Every screen used
 * to call the hook above on its own — each opening its own live Firestore
 * listener over the same bills (six or more at once with Home, Search,
 * Insights, Profile and a folder open). Mounted around the signed-in
 * navigator in App.tsx.
 */
export function CombinedInvoicesProvider({ children }: { children: React.ReactNode }) {
  const value = useCombinedInvoicesSource();
  return React.createElement(CombinedInvoicesContext.Provider, { value }, children);
}

/** The shared bills and totals — see CombinedInvoicesProvider. */
export function useCombinedInvoices(): CombinedInvoicesResult {
  const value = useContext(CombinedInvoicesContext);
  if (!value) throw new Error("useCombinedInvoices must be used inside CombinedInvoicesProvider");
  return value;
}
