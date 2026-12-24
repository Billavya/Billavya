import { useEffect, useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { CountryCode } from "@/config/locale";

/**
 * "About $X" estimates for bills paid in another country's currency (the
 * travel view). Rates are the Bank of Canada's official daily averages —
 * free, public, no key — fetched at most once a day and cached on the phone.
 *
 * An estimate always uses the rate for the day the bill was paid (or the
 * last business day before it, since there are no weekend rates), so it
 * never moves after the fact. It's an estimate only: a card statement uses
 * the card network's own rate and fees.
 */

const VALET_URL = "https://www.bankofcanada.ca/valet/observations/FXINRCAD,FXUSDCAD/json";
const RATES_KEY = "gin.fxRates.v1";
const SHOW_KEY = "gin.fxEstimates.v1";

/** One business day's rates, in Canadian dollars per unit of each currency. */
interface DayRates {
  d: string; // YYYY-MM-DD
  INR?: number;
  USD?: number;
}

interface State {
  days: DayRates[]; // sorted by date, oldest first
  showEstimates: boolean;
}

let state: State = { days: [], showEstimates: true };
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
    const [raw, show] = await Promise.all([AsyncStorage.getItem(RATES_KEY), AsyncStorage.getItem(SHOW_KEY)]);
    if (show === "0") setState({ showEstimates: false });
    if (raw) {
      const cached = JSON.parse(raw) as { fetchedDay: string; days: DayRates[] };
      if (Array.isArray(cached.days)) setState({ days: cached.days });
      cachedDay = cached.fetchedDay;
    }
  } catch {
    /* no cache yet */
  }
  if (cachedDay === today) return;

  // From 1 January of last year: covers this year's travel plus a bill
  // opened from last year.
  const start = `${new Date().getFullYear() - 1}-01-01`;
  try {
    const res = await fetch(`${VALET_URL}?start_date=${start}`);
    if (!res.ok) return;
    const json = await res.json();
    const days: DayRates[] = (json.observations || [])
      .map((o: any) => ({
        d: String(o.d),
        INR: o.FXINRCAD?.v ? Number(o.FXINRCAD.v) : undefined,
        USD: o.FXUSDCAD?.v ? Number(o.FXUSDCAD.v) : undefined,
      }))
      .filter((x: DayRates) => /^\d{4}-\d{2}-\d{2}$/.test(x.d))
      .sort((a: DayRates, b: DayRates) => (a.d < b.d ? -1 : 1));
    if (!days.length) return;
    setState({ days });
    AsyncStorage.setItem(RATES_KEY, JSON.stringify({ fetchedDay: today, days })).catch(() => {});
  } catch {
    /* offline: keep whatever was cached; estimates just don't show */
  }
}

/** Canadian dollars per one unit of `country`'s currency, on or just before `iso`. */
function cadPer(country: CountryCode, iso: string, days: DayRates[]): number | null {
  if (country === "Canada") return 1;
  const field = country === "India" ? "INR" : null;
  if (!field || !days.length) return null;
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
    const v = days[i][field];
    if (v) return v;
  }
  // Paid before the earliest rate we hold: no honest estimate.
  return null;
}

/** `amount` in `from`'s currency, converted to `to`'s, at the rate on the day paid. Null when no rate is available. */
export function estimateAmount(amount: number, from: CountryCode, to: CountryCode, paidAtMs: number, days = state.days): number | null {
  if (from === to) return amount;
  const iso = localISO(paidAtMs);
  const a = cadPer(from, iso, days);
  const b = cadPer(to, iso, days);
  if (a == null || b == null) return null;
  return Math.round(((amount * a) / b) * 100) / 100;
}

export function setShowEstimates(on: boolean): void {
  setState({ showEstimates: on });
  AsyncStorage.setItem(SHOW_KEY, on ? "1" : "0").catch(() => {});
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** Live rates + the Profile switch. Starts the once-a-day fetch on first use. */
export function useFx() {
  const snap = useSyncExternalStore(subscribe, () => state, () => state);
  useEffect(() => {
    if (started) return;
    started = true;
    load();
  }, []);
  return {
    showEstimates: snap.showEstimates,
    /** Null when estimates are switched off or no rate is available. */
    estimate: (amount: number, from: CountryCode, to: CountryCode, paidAtMs: number) =>
      snap.showEstimates ? estimateAmount(amount, from, to, paidAtMs, snap.days) : null,
  };
}
