import { useEffect, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { OLD_ID_KEY, STORAGE_KEY } from "@/utils/account";

/** IDs from before the SnapBill->Avyaya rebrand began "SNB-". The database has since moved to "AVY-". */
function normalizeId(id: string): string {
  return id.startsWith("SNB-") ? "AVY-" + id.slice(4) : id;
}

/**
 * The signed-in customer's Avyaya ID. The server makes it when the account is
 * created (see createProfile in services/profiles.ts) and this phone only ever
 * reads it from that account. Null while loading, or with nobody signed in.
 */
async function readProfileId(): Promise<string | null> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  if (!raw) return null;
  // Falls back to where older versions kept it, for an account saved without one.
  const id: string | null = JSON.parse(raw).avyayaId || (await AsyncStorage.getItem(OLD_ID_KEY));
  return id ? normalizeId(id) : null;
}

export function useProfileId(): { id: string | null; qrValue: string } {
  const [id, setId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    readProfileId()
      .then((found) => {
        if (!cancelled) setId(found);
      })
      .catch(() => {}); // no ID is better than a made-up one: a bill sent to it would be lost
    return () => {
      cancelled = true;
    };
  }, []);

  return { id, qrValue: id ? `avyaya://profile/${id}` : "" };
}
