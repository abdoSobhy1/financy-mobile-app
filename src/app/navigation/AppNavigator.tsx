import React, { useEffect, useState } from "react";
import { NavigationContainer, createNavigationContainerRef } from "@react-navigation/native";
import { CardStyleInterpolators, createStackNavigator } from "@react-navigation/stack";
import { useAuth } from "../../features/auth/providers/AuthContext";
import { SignInScreen } from "../../features/auth/screens/SignInScreen";
import TabNavigator from "./TabNavigator";
import { Text, View, StyleSheet, ActivityIndicator } from "react-native";
import { UI } from "../../shared/constants";
import { useAppTheme } from "../../shared/theme/ThemeProvider";
import { createLazyScreen } from "../../shared/ui/LazyScreen";

export const navigationRef = createNavigationContainerRef<any>();

const Stack = createStackNavigator();

const LazySettingsStackNavigator = createLazyScreen(
  () => require("../../features/settings/navigation/SettingsStackNavigator").default,
);

const LazyAiChatScreen = createLazyScreen(
  () => require("../../features/analysis/screens/AiChatScreen").AiChatScreen,
);

const AppNavigator: React.FC = () => {
  const { isAuthenticated, loading } = useAuth();
  const { colors } = useAppTheme();

  const [initialAuthResolved, setInitialAuthResolved] = useState(!loading);
  useEffect(() => {
    if (!loading) setInitialAuthResolved(true);
  }, [loading]);

  if (!initialAuthResolved) {
    return (
      <View style={[styles.centerContainer, { backgroundColor: colors.background }]}>
        <ActivityIndicator size="large" color={colors.primary} />
        <Text style={[styles.loadingText, { color: colors.onSurfaceVariant }]}>Loading...</Text>
      </View>
    );
  }

  return (
    <NavigationContainer ref={navigationRef}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {isAuthenticated ? (
          <>
            <Stack.Screen name="Main" component={TabNavigator} />
            <Stack.Screen name="Settings" component={LazySettingsStackNavigator} />
            <Stack.Screen
              name="AiChat"
              component={LazyAiChatScreen}
              options={{
                presentation: "modal",
                cardStyleInterpolator: CardStyleInterpolators.forVerticalIOS,
              }}
            />
          </>
        ) : (
          <Stack.Screen name="SignIn" component={SignInScreen} />
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  centerContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: UI.SPACING.LG,
  },
  loadingText: {
    color: "#A0A0B0",
    fontSize: 16,
    marginTop: UI.SPACING.MD,
    textAlign: "center",
  },
});

export default AppNavigator;
