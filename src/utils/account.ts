import { useCallback, useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
// Deliberately @firebase/auth, not the firebase/auth wrapper — see the long
// comment in src/config/firebase.ts for why mixing the two crashes the app.
import { signOut } from "@firebase/auth";
import { auth } from "@/config/firebase";
import {
  LoyaltyCard,
  ProfileDetails,
  ProfileRecord,
  updateProfileCountry,
  updateProfileDetails,
  updateProfileDynamicQr,
  updateProfileLoyaltyCards,
} from "@/services/profiles";
import { DeviceInfo } from "@/utils/device";
import { CountryCode, setCountry as setLocaleCountry } from "@/config/locale";
import { getCityList } from "@/utils/location";

export const STORAGE_KEY = "avyaya.account";
export const OLD_ID_KEY = "avyaya.profileId";

export interface Account {
  userId: string;
  email: string;
  firstName: string;
  lastName: string;
  birthMonth?: string;
  birthYear?: string;
  city?: string;
  /** Which country's currency/tax rules this account uses — see the
   *  Country/Region row in Profile and src/config/locale.ts. Falls back to
   *  this build's own default when an account predates the switcher. */
  country?: CountryCode;
  avyayaId: string;
  device?: DeviceInfo;
  /** Rotating per-transaction QR opt-in — mirrors ProfileRecord.dynamicQr. */
  dynamicQr?: boolean;
  /** Contact + address fields from Profile -> Personal details. All optional:
   *  accounts created before that screen existed have none of them. */
  phone?: string;
  province?: string;
  postal?: string;
  address?: string;
  /** Loyalty cards, stored on the profile doc — see ProfileRecord. */
  loyaltyCards?: LoyaltyCard[];
}

type Status = "loading" | "needs-onboarding" | "ready";

export interface UseAccountResult {
  status: Status;
  account: Account | null;
  /** Persists a freshly-created or freshly-logged-in account and unlocks the app. */
  setAccount: (account: Account) => Promise<void>;
  /** Updates just the cached device info (after re-syncing it to Firestore). */
  setDevice: (device: DeviceInfo) => void;
  /** Switches this account's country — updates the live LOCALE store
   *  immediately (see src/config/locale.ts), then persists to AsyncStorage
   *  and Firestore in the background. */
  setCountry: (country: CountryCode) => void;
  /** Opts this account in/out of rotating per-transaction QR codes — see QuickQrModal. Persists locally and to Firestore. */
  setDynamicQr: (enabled: boolean) => void;
  /** Saves the Personal details form. Resolves once Firestore has it, so the
   *  screen can report a real failure instead of a silent optimistic save. */
  setDetails: (details: Partial<ProfileDetails>) => Promise<void>;
  /** Replaces the loyalty-card list. Same await-to-report contract. */
  setLoyaltyCards: (cards: LoyaltyCard[]) => Promise<void>;
  /**
   * Clears the saved account and returns to onboarding/login. This is the
   * ONLY thing that signs a user out — there is no session timeout or
   * automatic expiry anywhere in the app. Once logged in, a user stays
   * logged in indefinitely (across closing the app, restarting the phone,
   * days or months passing) until they explicitly log out here.
   */
  logout: () => Promise<void>;
}

function toAccount(p: ProfileRecord): Account {
  return {
    userId: p.userId,
    email: p.email,
    firstName: p.firstName,
    lastName: p.lastName,
    birthMonth: p.birthMonth,
    birthYear: p.birthYear,
    city: p.city,
    country: p.country,
    avyayaId: p.avyayaId,
    device: p.device,
    dynamicQr: p.dynamicQr,
    phone: p.phone,
    province: p.province,
    postal: p.postal,
    address: p.address,
    loyaltyCards: p.loyaltyCards,
  };
}

export function accountFromProfile(p: ProfileRecord): Account {
  return toAccount(p);
}

/**
 * Whether this device has a completed profile yet. Existing installs (from
 * before this feature) already have a Avyaya ID from useProfileId but no
 * account record — they land on "needs-onboarding" too, so they can create a
 * profile, but the onboarding flow re-uses their existing Avyaya ID rather
 * than minting a new one.
 */
export function useAccount(): UseAccountResult {
  const [status, setStatus] = useState<Status>("loading");
  const [account, setAccountState] = useState<Account | null>(null);
  // setDetails/setLoyaltyCards below are stable callbacks ([] deps) so they
  // cannot close over `account` without going stale. This ref always holds
  // the latest value for them to read.
  const accountRef = useRef<Account | null>(null);
  useEffect(() => {
    accountRef.current = account;
  }, [account]);

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => {
        if (cancelled) return;
        if (raw) {
          const parsed: Account = JSON.parse(raw);
          // Same stale-local-cache issue as profileId.ts's SNB-/AVY- fix —
          // a device that signed in before the rebrand has this exact old
          // ID baked into its cached account blob, untouched by the backend
          // migration. Corrected in place the first time it's loaded here.
          if (parsed.avyayaId?.startsWith("SNB-")) {
            parsed.avyayaId = "AVY-" + parsed.avyayaId.slice(4);
            AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(parsed)).catch(() => {});
          }
          // Sync the live LOCALE store to whatever country this account last
          // chose, BEFORE anything renders off of it — a reload otherwise
          // has a one-frame flash of the build's own default country.
          if (parsed.country) setLocaleCountry(parsed.country);
          setAccountState(parsed);
          setStatus("ready");
        } else {
          setStatus("needs-onboarding");
        }
      })
      .catch(() => {
        if (!cancelled) setStatus("needs-onboarding");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const setAccount = useCallback(async (next: Account) => {
    // Accounts from before the country choice existed are India. Set it
    // either way, so a previous account's country never carries over.
    setLocaleCountry(next.country ?? "India");
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setAccountState(next);
    setStatus("ready");
  }, []);

  const setCountry = useCallback((country: CountryCode) => {
    setLocaleCountry(country); // updates everything reading LOCALE immediately
    setAccountState((prev) => {
      if (!prev) return prev;
      // A city left over from the PREVIOUS country (e.g. "Bengaluru" after
      // switching to Canada) doesn't just look wrong — every country+city
      // keyed lookup (Peak-Hours Spotlight sponsors, in particular) silently
      // matches nothing at all, with no visible error, because that exact
      // country+city combination was never going to exist in either
      // country's data. Clearing it here lets every one of those lookups
      // fall back to the new country's own default city instead.
      const cityStillValid = !!prev.city && getCityList(country).includes(prev.city);
      const next = { ...prev, country, city: cityStillValid ? prev.city : undefined };
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      updateProfileCountry(prev.email, country, !cityStillValid).catch(() => {
        // Local switch already applied — a failed background sync just
        // means a second device won't see it yet, not worth surfacing here.
      });
      return next;
    });
  }, []);

  const logout = useCallback(async () => {
    await AsyncStorage.removeItem(STORAGE_KEY);
    // Older versions kept the ID on its own, and the next person to sign up
    // on this phone was given it.
    await AsyncStorage.removeItem(OLD_ID_KEY).catch(() => {});
    if (auth) {
      await signOut(auth).catch(() => {});
    }
    setAccountState(null);
    setStatus("needs-onboarding");
  }, []);

  const setDevice = useCallback((device: DeviceInfo) => {
    setAccountState((prev) => {
      if (!prev) return prev;
      const next = { ...prev, device };
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const setDynamicQr = useCallback((enabled: boolean) => {
    setAccountState((prev) => {
      if (!prev) return prev;
      const next = { ...prev, dynamicQr: enabled };
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)).catch(() => {});
      updateProfileDynamicQr(prev.email, enabled).catch(() => {
        // The backend gate reads Firestore, so a failed sync means the toggle
        // shows on but codes won't issue until it retries — surfaced in the
        // QR sheet simply by falling back to the static code.
      });
      return next;
    });
  }, []);

  // Both of these AWAIT the remote write rather than firing it off in the
  // background like setCountry/setDynamicQr above. Those two are toggles
  // where a failed sync is survivable; these are forms, and a customer who
  // taps Save needs to be told if the save did not happen. Local state is
  // only updated after the write succeeds, so the UI never shows a value
  // the server rejected.
  const setDetails = useCallback(async (details: Partial<ProfileDetails>) => {
    const current = accountRef.current;
    if (!current) throw new Error("Not signed in.");
    await updateProfileDetails(current.email, details);
    // Built as a loose record first because the fields are iterated by name;
    // cast back to Account once the whole patch is applied.
    const draft: Record<string, unknown> = { ...current };
    for (const [field, value] of Object.entries(details)) {
      const trimmed = typeof value === "string" ? value.trim() : value;
      // Mirror updateProfileDetails: a cleared field is absent, not "".
      if (trimmed === "" || trimmed == null) delete draft[field];
      else draft[field] = trimmed;
    }
    const next = draft as unknown as Account;
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setAccountState(next);
  }, []);

  const setLoyaltyCards = useCallback(async (cards: LoyaltyCard[]) => {
    const current = accountRef.current;
    if (!current) throw new Error("Not signed in.");
    await updateProfileLoyaltyCards(current.email, cards);
    const next: Account = { ...current, loyaltyCards: cards };
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setAccountState(next);
  }, []);

  return { status, account, setAccount, setDevice, setCountry, setDynamicQr, setDetails, setLoyaltyCards, logout };
}
