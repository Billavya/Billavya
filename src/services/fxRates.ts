import { useEffect, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Exchange rates and the shopper's preferred display currency.
 *
 * Rates are the Bank of Canada's official daily averages — free, public, no
 * key — fetched at most once a day and cached on the phone. Every conversion
 * uses the rate for the day the bill was paid (or the last business day
 * before it, since there are no weekend rates), so a converted amount never
 * moves after the fact. It's an estimate only: a card statement uses the
 * card network's own rate and fees.
 */

/** The currencies the Bank of Canada publishes daily rates for, plus CAD itself. */
export const CURRENCIES: { code: string; name: string; symbol: string; locale: string; decimals: number }[] = [
  { code: "CAD", name: "Canadian dollar", symbol: "$", locale: "en-CA", decimals: 2 },
  { code: "INR", name: "Indian rupee", symbol: "₹", locale: "en-IN", decimals: 2 },
  { code: "USD", name: "US dollar", symbol: "US$", locale: "en-US", decimals: 2 },
  { code: "EUR", name: "Euro", symbol: "€", locale: "en-IE", decimals: 2 },
  { code: "GBP", name: "British pound", symbol: "£", locale: "en-GB", decimals: 2 },
  { code: "AUD", name: "Australian dollar", symbol: "A$", locale: "en-AU", decimals: 2 },
  { code: "SGD", name: "Singapore dollar", symbol: "S$", locale: "en-SG", decimals: 2 },
  { code: "NZD", name: "New Zealand dollar", symbol: "NZ$", locale: "en-NZ", decimals: 2 },
  { code: "HKD", name: "Hong Kong dollar", symbol: "HK$", locale: "en-HK", decimals: 2 },
  { code: "JPY", name: "Japanese yen", symbol: "¥", locale: "ja-JP", decimals: 0 },
  { code: "CNY", name: "Chinese yuan", symbol: "CN¥", locale: "zh-CN", decimals: 2 },
  { code: "CHF", name: "Swiss franc", symbol: "CHF ", locale: "de-CH", decimals: 2 },
  { code: "MXN", name: "Mexican peso", symbol: "MX$", locale: "es-MX", decimals: 2 },
];
const FOREIGN = CURRENCIES.map((c) => c.code).filter((c) => c !== "CAD");
const VALET_URL = `https://www.bankofcanada.ca/valet/observations/${FOREIGN.map((c) => `FX${c}CAD`).join(",")}/json`;
const RATES_KEY = "gin.fxRates.v2";
const DISPLAY_KEY = "gin.displayCurrency.v1";

/** One business day's rates: Canadian dollars per one unit of each currency. */
interface DayRates {
  d: string; // YYYY-MM-DD
  r: Record<string, number>;
}

interface State {
  days: DayRates[]; // sorted by date, oldest first
  /** The currency chosen in Profile, or null for the home currency. */
  displayCode: string | null;
}

let state: State = { days: [], displayCode: null };
const listeners = new Set<() => void>();
let started = false;

function setState(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

function localISO(ms: number): string {
  const t = new Date(ms);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
}

async function load(): Promise<void> {
  const today = localISO(Date.now());
  let cachedDay = "";
  try {
    const [raw, display] = await Promise.all([AsyncStorage.getItem(RATES_KEY), AsyncStorage.getItem(DISPLAY_KEY)]);
    if (display && CURRENCIES.some((c) => c.code === display)) setState({ displayCode: display });
    if (raw) {
      const cached = JSON.parse(raw) as { fetchedDay: string; days: DayRates[] };
      if (Array.isArray(cached.days)) setState({ days: cached.days });
      cachedDay = cached.fetchedDay;
    }
  } catch {
    /* no cache yet */
  }
  if (cachedDay === today) return;

  // From 1 January of last year: this year's bills plus anything opened from last year.
  const start = `${new Date().getFullYear() - 1}-01-01`;
  try {
    const res = await fetch(`${VALET_URL}?start_date=${start}`);
    if (!res.ok) return;
    const json = await res.json();
    const days: DayRates[] = (json.observations || [])
      .map((o: any) => {
        const r: Record<string, number> = {};
        for (const c of FOREIGN) {
          const v = o[`FX${c}CAD`]?.v;
          if (v) r[c] = Number(v);
        }
        return { d: String(o.d), r };
      })
      .filter((x: DayRates) => /^\d{4}-\d{2}-\d{2}$/.test(x.d) && Object.keys(x.r).length > 0)
      .sort((a: DayRates, b: DayRates) => (a.d < b.d ? -1 : 1));
    if (!days.length) return;
    setState({ days });
    AsyncStorage.setItem(RATES_KEY, JSON.stringify({ fetchedDay: today, days })).catch(() => {});
  } catch {
    /* offline: keep whatever was cached; conversions just aren't available */
  }
}

/** Canadian dollars per one unit of `code`, on or just before `iso`, and the date of that rate. */
function cadPerOn(code: string, iso: string, days: DayRates[]): { v: number; d: string } | null {
  if (code === "CAD") return { v: 1, d: iso };
  if (!days.length) return null;
  // Latest business day on or before the purchase date.
  let lo = 0;
  let hi = days.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid].d <= iso) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  for (let i = found; i >= 0; i--) {
    const v = days[i].r[code];
    if (v) return { v, d: days[i].d };
  }
  // Paid before the earliest rate held (over a year ago): the earliest rate
  // is the closest honest estimate there is.
  for (let i = 0; i < days.length; i++) {
    const v = days[i].r[code];
    if (v) return { v, d: days[i].d };
  }
  return null;
}
function cadPer(code: string, iso: string, days: DayRates[]): number | null {
  return cadPerOn(code, iso, days)?.v ?? null;
}

/**
 * The rate a bill was converted at: one unit of `from` in `to`, and the
 * Bank of Canada date it comes from — the day paid, or the last business day
 * before it (no weekend or holiday rates).
 */
export function rateFor(from: string, to: string, paidAtMs: number, days = state.days): { rate: number; rateDate: string } | null {
  const iso = localISO(paidAtMs);
  const a = cadPerOn(from, iso, days);
  const b = cadPerOn(to, iso, days);
  if (!a || !b) return null;
  // The rate date is whichever side isn't CAD (CAD is always 1 on the day).
  const rateDate = from === "CAD" ? b.d : a.d;
  return { rate: a.v / b.v, rateDate };
}

/** "₹1 = $0.01511", "$1 = ₹66.18" */
export function formatRate(from: string, to: string, rate: number): string {
  const sym = (code: string) => CURRENCIES.find((c) => c.code === code)?.symbol ?? code + " ";
  const shown = rate >= 100 ? rate.toFixed(2) : rate >= 1 ? rate.toFixed(4).replace(/0+$/, "").replace(/\.$/, "") : Number(rate.toPrecision(4)).toString();
  return `${sym(from)}1 = ${sym(to)}${shown}`;
}

/** `amount` in currency `from`, converted to `to` at the rate on the day paid. Null when no rate is available. */
export function convertAmount(amount: number, from: string, to: string, paidAtMs: number, days = state.days): number | null {
  if (from === to) return amount;
  const iso = localISO(paidAtMs);
  const a = cadPer(from, iso, days);
  const b = cadPer(to, iso, days);
  if (a == null || b == null) return null;
  return Math.round(((amount * a) / b) * 100) / 100;
}

export function setDisplayCurrency(code: string | null): void {
  setState({ displayCode: code });
  if (code) AsyncStorage.setItem(DISPLAY_KEY, code).catch(() => {});
  else AsyncStorage.removeItem(DISPLAY_KEY).catch(() => {});
}

/** "₹1,26,000.00", "$19.04", "US$13.27", "¥1,950" — any supported currency. */
export function formatCurrency(amount: number, code: string): string {
  const c = CURRENCIES.find((x) => x.code === code);
  const formatted = Math.abs(amount).toLocaleString(c?.locale ?? "en-CA", {
    minimumFractionDigits: c?.decimals ?? 2,
    maximumFractionDigits: c?.decimals ?? 2,
  });
  return (c?.symbol ?? code + " ") + formatted;
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Live rates + the Profile currency choice. Starts the once-a-day fetch on first use. */
export function useFx() {
  const snap = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    if (started) return;
    started = true;
    load();
  }, []);
  return {
    days: snap.days,
    /** The currency picked in Profile, or null meaning "the home currency". */
    displayCode: snap.displayCode,
    ratesReady: snap.days.length > 0,
    convert: (amount: number, from: string, to: string, paidAtMs: number) => convertAmount(amount, from, to, paidAtMs, snap.days),
    rate: (from: string, to: string, paidAtMs: number) => rateFor(from, to, paidAtMs, snap.days),
  };
}
