import { useEffect, useState } from "react";
import { collection, onSnapshot, query, where } from "@firebase/firestore";
import { auth, db } from "@/config/firebase";

/**
 * The till-to-phone handshake, customer side.
 *
 * The merchant scans; the server writes a pendingCharges document; this
 * subscription delivers it to a phone that is already open on the QR screen.
 * Nothing is pushed and nothing is polled — it rides the Firestore connection
 * the app already holds.
 *
 * Read-only by design. The app never writes its own charge state: the server
 * owns the state machine, which is the only way "exactly one outcome wins"
 * survives a customer tapping while a cashier takes cash. Answering is done
 * through resolvePendingCharge(), below.
 */
const RESOLVE_URL = "https://us-central1-letsgetdirty.cloudfunctions.net/resolvePendingCharge";

export interface ChargeLine {
  label: string;
  amountCents: number;
}

export interface PendingCharge {
  id: string;
  merchant: string;
  billCents: number;
  lines: ChargeLine[];
  expiresAtMs: number;
}

function toLines(raw: unknown): ChargeLine[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l): l is Record<string, unknown> => !!l && typeof l === "object")
    .map((l) => ({
      label: String(l.label ?? ""),
      amountCents: Number(l.amountCents) || 0,
    }))
    .filter((l) => l.label);
}

/**
 * Watches for a charge opened against this customer.
 *
 * `active` keeps the subscription off unless the sheet is actually open — a
 * listener left running on every screen is a read for every scan, for every
 * customer, forever.
 */
export function usePendingCharge(active: boolean, avyayaId: string | null): PendingCharge | null {
  const [charge, setCharge] = useState<PendingCharge | null>(null);

  useEffect(() => {
    if (!active || !avyayaId || !db) {
      setCharge(null);
      return;
    }
    let cancelled = false;
    let expiryTimer: ReturnType<typeof setTimeout> | null = null;

    const q = query(
      collection(db, "pendingCharges"),
      where("avyayaId", "==", avyayaId),
      where("state", "==", "pending")
    );

    const stop = onSnapshot(
      q,
      (snap) => {
        if (cancelled) return;
        if (expiryTimer) { clearTimeout(expiryTimer); expiryTimer = null; }

        const now = Date.now();
        // The server expires charges lazily — a document can still SAY pending
        // after its deadline, until something reads it. The phone must reach
        // the same conclusion on its own, or it will keep offering to pay for
        // a sale the till has already moved past.
        const live = snap.docs
          .map((d) => {
            const v = d.data() as Record<string, unknown>;
            return {
              id: d.id,
              merchant: String(v.merchant ?? ""),
              billCents: Number(v.billCents) || 0,
              lines: toLines(v.lines),
              expiresAtMs: Number(v.expiresAtMs) || 0,
            };
          })
          .filter((c) => c.billCents > 0 && c.expiresAtMs > now)
          .sort((a, b) => b.expiresAtMs - a.expiresAtMs);

        const next = live[0] ?? null;
        setCharge(next);

        // Clear it ourselves the moment it lapses, rather than waiting for a
        // write that may never come.
        if (next) {
          expiryTimer = setTimeout(
            () => { if (!cancelled) setCharge(null); },
            Math.max(0, next.expiresAtMs - Date.now())
          );
        }
      },
      () => {
        // Permission, network, anything: fall back to showing the QR. A
        // failure here must never block the thing that already works.
        if (!cancelled) setCharge(null);
      }
    );

    return () => {
      cancelled = true;
      if (expiryTimer) clearTimeout(expiryTimer);
      stop();
    };
  }, [active, avyayaId]);

  return charge;
}

/** Answers a charge. "pay" is reserved for when a wallet is actually wired up. */
export async function resolvePendingCharge(
  chargeId: string,
  event: "dismiss" | "pay"
): Promise<{ ok: boolean; state?: string }> {
  try {
    const user = auth?.currentUser;
    if (!user) return { ok: false };
    const token = await user.getIdToken();
    const res = await fetch(RESOLVE_URL, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ chargeId, event }),
    });
    if (!res.ok) return { ok: false };
    const json = await res.json();
    return { ok: !!json?.success, state: json?.state };
  } catch {
    return { ok: false };
  }
}

/** ₹1,234.50 / $1,234.50 from whole cents, without float drift. */
export function formatCents(cents: number, currency: string, locale: string): string {
  return (Math.trunc(cents) / 100).toLocaleString(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  });
}
