// Authentication Context Provider
import React, { createContext, useContext, useEffect, useMemo, useRef, ReactNode } from "react";
import { useDispatch, useSelector } from "react-redux";
import { RootState, AppDispatch } from "../../../app/store";
import { setUser, initializeAuth } from "../store/authSlice";
import { initializeSync, stopSync } from "../../../infrastructure/sync/store/syncSlice";
import { authService } from "../services/authService";
import { useSessionManager } from "../hooks/useSessionManager";
import { User } from "../../../shared/types";
import { setHeaderAiAccess } from "../../../shared/ui/appHeaderActions";
import {
  evaluateAiAccess,
  isHostedGeminiGatewayConfigured,
} from "../../analysis/services/aiAccessPolicy";
import { hasCustomAIApiKey } from "../../../infrastructure/ai/aiConfigService";
import { refreshOwnerEntitlementOnLogin } from "../../receipts/services/ocrRateLimitService";

interface AuthContextType {
  user: User | null;
  loading: boolean;
  error: string | null;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const dispatch = useDispatch<AppDispatch>();
  const { user, loading, error, isAuthenticated } = useSelector((state: RootState) => state.auth);
  const lastTriggeredRealUidRef = useRef<string | null>(null);

  // Initialize session management
  useSessionManager();

  // Keep shared AppHeader AI button gate synchronized with the single canUseAi policy,
  // and trigger owner entitlement backfill + automatic (light-or-full-if-needed) sync whenever a real account is active
  // (including transitions where Firebase onAuthStateChanged fired while transitionInProgress=true).
  useEffect(() => {
    let active = true;
    const isRealUser = Boolean(user && !user.isGuest && user.uid && user.uid !== "guest");
    if (!isRealUser || !user) {
      setHeaderAiAccess(false);
      if (lastTriggeredRealUidRef.current !== null) {
        lastTriggeredRealUidRef.current = null;
        dispatch(stopSync());
      }
      return;
    }

    const hasHostedGateway = isHostedGeminiGatewayConfigured();
    if (hasHostedGateway) {
      setHeaderAiAccess(true);
    }
    hasCustomAIApiKey()
      .then((hasCustomKey) => {
        if (!active) return;
        const decision = evaluateAiAccess({
          user,
          hasCustomKey,
          hasHostedGateway,
        });
        setHeaderAiAccess(decision.canUseAi);
      })
      .catch(() => {
        if (active) {
          setHeaderAiAccess(hasHostedGateway);
        }
      });

    if (lastTriggeredRealUidRef.current !== user.uid) {
      lastTriggeredRealUidRef.current = user.uid;
      const capturedGen = authService.getAuthGeneration();
      refreshOwnerEntitlementOnLogin().catch(() => {});
      const timer = setTimeout(() => {
        if (
          !active ||
          authService.isAuthTransitionInProgress() ||
          authService.getAuthGeneration() !== capturedGen
        ) {
          return;
        }
        // Master behavior: ordinary open/restored session is light
        // (pending + marker listeners). initializeSync escalates to a
        // silent full restore only for first login / account switch /
        // ownership mismatch. Explicit sign-in screen and manual
        // settings sync still run full sync.
        dispatch(initializeSync());
      }, 250);
      return () => {
        active = false;
        clearTimeout(timer);
      };
    }

    return () => {
      active = false;
    };
  }, [user?.uid, user?.isGuest, dispatch]);

  useEffect(() => {
    // Initialize auth state from stored session on app open
    dispatch(initializeAuth());

    // Set up auth state listener with serialized generation guards
    const unsubscribe = authService.onAuthStateChanged(async (authUser) => {
      const capturedGen = authService.getAuthGeneration();
      const isRealUser = Boolean(
        authUser && !authUser.isGuest && authUser.uid && authUser.uid !== "guest",
      );

      setHeaderAiAccess(isRealUser && isHostedGeminiGatewayConfigured());
      dispatch(setUser(authUser));

      if (isRealUser && authUser) {
        // Trigger idempotent owner entitlement check & Firestore backfill immediately on login.
        // Automatic sync is triggered once by the user effect above;
        // this listener must not start a second duplicate sync.
        refreshOwnerEntitlementOnLogin().catch(() => {});
      } else {
        dispatch(stopSync());
      }
    });

    return () => {
      unsubscribe();
    };
  }, [dispatch]);

  const contextValue = useMemo<AuthContextType>(
    () => ({
      user,
      loading,
      error,
      isAuthenticated,
    }),
    [user, loading, error, isAuthenticated],
  );

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
