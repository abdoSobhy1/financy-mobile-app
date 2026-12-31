// Authentication Context Provider
import React, { createContext, useContext, useEffect, useRef, ReactNode } from "react";
import { useDispatch, useSelector } from "react-redux";
import { RootState, AppDispatch } from "../../../app/store";
import { setUser, initializeAuth } from "../store/authSlice";
import { syncWithFirebase, stopSync } from "../../../infrastructure/sync/store/syncSlice";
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
  // and trigger owner entitlement backfill + full cloud sync whenever a real account signs in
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
        dispatch(syncWithFirebase({ showToast: false }));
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
    let authTimeout: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = authService.onAuthStateChanged(async (authUser) => {
      if (authTimeout) {
        clearTimeout(authTimeout);
        authTimeout = null;
      }

      const capturedGen = authService.getAuthGeneration();
      const isRealUser = Boolean(
        authUser && !authUser.isGuest && authUser.uid && authUser.uid !== "guest",
      );

      setHeaderAiAccess(isRealUser && isHostedGeminiGatewayConfigured());
      dispatch(setUser(authUser));

      if (isRealUser && authUser) {
        // Trigger idempotent owner entitlement check & Firestore backfill immediately on login
        refreshOwnerEntitlementOnLogin().catch(() => {});

        authTimeout = setTimeout(async () => {
          try {
            if (
              authService.isAuthTransitionInProgress() ||
              authService.getAuthGeneration() !== capturedGen
            ) {
              return;
            }
            const currentUser = await authService.getCurrentAuthenticatedUser();
            if (
              authService.isAuthTransitionInProgress() ||
              authService.getAuthGeneration() !== capturedGen
            ) {
              return;
            }
            if (
              currentUser &&
              !currentUser.isGuest &&
              currentUser.uid === authUser.uid &&
              currentUser.uid !== "guest"
            ) {
              // Full sync: restores cloud data, re-arms listeners, and refreshes all Redux slices.
              // Single-flight in OfflineFirstSync shares any sync already started by SignInScreen.
              dispatch(syncWithFirebase({ showToast: false }));
            }
          } catch (syncError) {
            console.error("❌ Failed to run login cloud sync:", syncError);
          } finally {
            authTimeout = null;
          }
        }, 300);
      } else {
        dispatch(stopSync());
      }
    });

    return () => {
      unsubscribe();
      if (authTimeout) {
        clearTimeout(authTimeout);
      }
    };
  }, [dispatch]);

  const contextValue: AuthContextType = {
    user,
    loading,
    error,
    isAuthenticated,
  };

  return <AuthContext.Provider value={contextValue}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
