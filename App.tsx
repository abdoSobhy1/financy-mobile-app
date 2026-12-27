import { useAppBootstrap } from "./src/app/bootstrap/useAppBootstrap";

import { Text, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider, initialWindowMetrics } from "react-native-safe-area-context";
import { Provider } from "react-redux";

import AppNavigator from "./src/app/navigation/AppNavigator";
import { store } from "./src/app/store";

import { AppBlurProvider, ErrorBoundary, GlobalAlertProvider, ToastOverlay, ToastProvider } from "./src/shared/ui";

import { AuthProvider } from "./src/features/auth/providers/AuthContext";
import { DeferredLiveVoiceProvider } from "./src/features/analysis/providers/DeferredLiveVoiceProvider";
import { SyncProvider } from "./src/infrastructure/sync/providers/SyncProvider";
import { useSyncDataRefresh } from "./src/infrastructure/sync/hooks/useSyncDataRefresh";
import { ThemeProvider } from "./src/shared/theme/ThemeProvider";

const AppWithSyncRefresh = () => {
  useSyncDataRefresh();
  return <AppNavigator />;
};

export default function App() {
  const { isLoading, dbError } = useAppBootstrap();

  if (dbError) {
    return (
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            padding: 20,
            backgroundColor: "#0F0F23",
          }}>
          <Text
            style={{
              fontSize: 18,
              color: "#EF4444",
              textAlign: "center",
              marginBottom: 10,
            }}>
            Database Error
          </Text>
          <Text
            style={{
              fontSize: 14,
              color: "#CBD5E1",
              textAlign: "center",
            }}>
            {dbError}
          </Text>
        </View>
      </SafeAreaProvider>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <Provider store={store}>
          <ThemeProvider>
            <ErrorBoundary>
              <AuthProvider>
                <ToastProvider renderOverlay={false}>
                  <SyncProvider>
                    <AppBlurProvider
                      overlays={
                        <>
                          <GlobalAlertProvider />
                          <ToastOverlay />
                        </>
                      }>
                      <DeferredLiveVoiceProvider>
                        {!isLoading && !dbError && <AppWithSyncRefresh />}
                      </DeferredLiveVoiceProvider>
                    </AppBlurProvider>
                  </SyncProvider>
                </ToastProvider>
              </AuthProvider>
            </ErrorBoundary>
          </ThemeProvider>
        </Provider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
