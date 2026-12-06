import { useState, useEffect } from "react";
import { useSelector } from "react-redux";
import { RootState } from "../../../app/store";
import {
  getOcrQuotaStatus,
  getCachedOcrQuotaSync,
  subscribeOcrQuota,
} from "../../receipts/services/ocrRateLimitService";

/**
 * Custom hook to determine if the currently logged-in user is the owner / developer
 * using persistent local + in-memory caching so it resolves instantly (0ms) without
 * re-querying Firestore on every screen mount or app launch.
 */
export function useIsOwner(): boolean {
  const reduxUser = useSelector((state: RootState) => state.auth?.user);
  const activeUid =
    reduxUser && !reduxUser.isGuest && reduxUser.uid && reduxUser.uid !== "guest"
      ? reduxUser.uid
      : "guest";

  const [isOwner, setIsOwner] = useState<boolean>(() => {
    if (activeUid === "guest") return false;
    return Boolean(getCachedOcrQuotaSync(activeUid)?.isUnlimited);
  });

  useEffect(() => {
    let active = true;

    if (activeUid === "guest") {
      setIsOwner(false);
      return;
    }

    const syncCached = getCachedOcrQuotaSync(activeUid);
    if (syncCached?.isUnlimited) {
      setIsOwner(true);
    }

    const unsubscribe = subscribeOcrQuota((latest) => {
      if (active) {
        setIsOwner(Boolean(latest?.isUnlimited));
      }
    });

    getOcrQuotaStatus({ fast: true })
      .then((status) => {
        if (active) {
          setIsOwner(Boolean(status?.isUnlimited));
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unsubscribe();
    };
  }, [activeUid, reduxUser?.email]);

  return isOwner;
}

export type IsOwnerController = ReturnType<typeof useIsOwner>;
