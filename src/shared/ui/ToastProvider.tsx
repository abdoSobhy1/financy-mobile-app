import React, { createContext, useContext, useMemo, ReactNode, useEffect, useId, useSyncExternalStore } from "react";
import { View, StyleSheet } from "react-native";
import { ToastAction, ToastConfig, ToastContainer, useToast as useToastHook } from "./Toast";
import { toastHosts } from "./toastHosts";

type ShowToast = (message: string, type?: ToastConfig["type"], duration?: number, onDismiss?: () => void, replaceKey?: string, action?: ToastAction) => void;
type ShowVariant = (message: string, duration?: number, onDismiss?: () => void, replaceKey?: string, action?: ToastAction) => void;
let _showToast: ShowToast | null = null;

export const ToastService = {
  register(fn: ShowToast | null) {
    _showToast = fn;
  },
  show(message: string, type: "success" | "error" | "info" | "warning" = "info", duration?: number, replaceKey?: string) {
    if (_showToast) {
      _showToast(message, type, duration, undefined, replaceKey);
    } else {
    }
  },
  showSuccess(message: string, duration?: number) {
    this.show(message, "success", duration);
  },
  showError(message: string, duration?: number) {
    this.show(message, "error", duration);
  },
  showInfo(message: string, duration?: number) {
    this.show(message, "info", duration);
  },
  showWarning(message: string, duration?: number) {
    this.show(message, "warning", duration);
  },
};

export interface ToastContextType {
  toasts: ToastConfig[];
  dismissToast: (id: string) => void;
  showToast: ShowToast;
  showSuccess: ShowVariant;
  showError: ShowVariant;
  showWarning: ShowVariant;
  showInfo: ShowVariant;
  clearAllToasts: () => void;
  ToastComponent: React.FC;
}

const EMPTY_TOASTS: ToastConfig[] = [];
const NOOP_TOAST_COMPONENT: React.FC = () => null;

// Split stable action callbacks from live `toasts` state so showing or
// dismissing a toast only re-renders ToastOverlay, never the ~20 screens
// and providers that call useToast() for showSuccess/showError/showToast.
const ToastActionsContext = createContext<ToastContextType | undefined>(undefined);
const ToastStateContext = createContext<{
  toasts: ToastConfig[];
  dismissToast: (id: string) => void;
} | undefined>(undefined);

export const ToastOverlay: React.FC<{ visible?: boolean; priority?: number }> = ({ visible = true, priority = 0 }) => {
  const state = useContext(ToastStateContext);
  const hostId = useId();
  const activeHost = useSyncExternalStore(toastHosts.subscribe, toastHosts.getActive, toastHosts.getActive);
  useEffect(() => visible ? toastHosts.register(hostId, priority) : undefined, [hostId, priority, visible]);
  if (!visible || activeHost !== hostId || !state || state.toasts.length === 0) return null;
  return (
    <View
      style={[StyleSheet.absoluteFill, { zIndex: 99999, elevation: 999 }]}
      pointerEvents="box-none">
      <ToastContainer toasts={state.toasts} onDismiss={state.dismissToast} />
    </View>
  );
};

interface ToastProviderProps {
  children: ReactNode;
  renderOverlay?: boolean;
}

export const ToastProvider: React.FC<ToastProviderProps> = ({
  children,
  renderOverlay = true,
}) => {
  const {
    showToast,
    showSuccess,
    showError,
    showWarning,
    showInfo,
    clearAllToasts,
    dismissToast,
    toasts,
  } = useToastHook();

  useEffect(() => {
    ToastService.register(showToast);
    return () => {
      ToastService.register(null);
    };
  }, [showToast]);

  const actionsValue = useMemo<ToastContextType>(
    () => ({
      toasts: EMPTY_TOASTS,
      dismissToast,
      showToast,
      showSuccess,
      showError,
      showWarning,
      showInfo,
      clearAllToasts,
      ToastComponent: NOOP_TOAST_COMPONENT,
    }),
    [dismissToast, showToast, showSuccess, showError, showWarning, showInfo, clearAllToasts],
  );

  const stateValue = useMemo(
    () => ({ toasts, dismissToast }),
    [toasts, dismissToast],
  );

  return (
    <ToastActionsContext.Provider value={actionsValue}>
      <ToastStateContext.Provider value={stateValue}>
        <View style={styles.container} pointerEvents="box-none">
          {children}
          {renderOverlay && <ToastOverlay />}
        </View>
      </ToastStateContext.Provider>
    </ToastActionsContext.Provider>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});

export const useToast = (): ToastContextType => {
  const context = useContext(ToastActionsContext);
  if (context === undefined) {
    return {
      toasts: EMPTY_TOASTS,
      dismissToast: () => {},
      showToast: () => {},
      showSuccess: () => {},
      showError: () => {},
      showWarning: () => {},
      showInfo: () => {},
      clearAllToasts: () => {},
      ToastComponent: NOOP_TOAST_COMPONENT,
    };
  }
  return context;
};
