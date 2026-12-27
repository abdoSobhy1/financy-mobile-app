import React, { useCallback, useRef } from "react";
import { View } from "react-native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { getFocusedRouteNameFromRoute, RouteProp } from "@react-navigation/native";
import { BlurTargetView } from "expo-blur";
import { RootTabParamList } from "../../shared/types";
import { useAppTheme } from "../../shared/theme/ThemeProvider";
import { getNativeLiquidGlass } from "../../shared/ui/BlurSurface";
import { createLazyScreen } from "../../shared/ui/LazyScreen";

import TransactionStackNavigator from "../../features/transactions/navigation/TransactionStackNavigator";
import BudgetStackNavigator from "../../features/budgets/navigation/BudgetStackNavigator";
import DebtStackNavigator from "../../features/debts/navigation/DebtStackNavigator";
import { TabBar } from "./components/TabBar";

const LazyAnalysisStackNavigator = createLazyScreen(
  () => require("../../features/analysis/navigation/AnalysisStackNavigator").default,
);

const Tab = createBottomTabNavigator<RootTabParamList>();

const MODAL_SCREENS = [
  "AddTransaction",
  "EditTransaction",
  "BudgetForm",
  "DebtForm",
  "AddPayment",
  "DebtPayments",
  "VoiceInput",
  "VoiceVerify",
  "CategoryManagement",
  "WalletManagement",
  "SmsSettings",
  "Import",
];

const getTabBarVisibility = (route: RouteProp<RootTabParamList>) => {
  const routeName = getFocusedRouteNameFromRoute(route);
  if (MODAL_SCREENS.includes(routeName || "")) {
    return { display: "none" as const };
  }
  return {};
};

const TabNavigator: React.FC = () => {
  const { colors } = useAppTheme();
  const useNativeLiquidGlass = Boolean(getNativeLiquidGlass());
  const blurTargetsRef = useRef<Record<string, React.RefObject<View | null>>>({
    Transactions: React.createRef<View | null>(),
    Budgets: React.createRef<View | null>(),
    Debts: React.createRef<View | null>(),
    Analysis: React.createRef<View | null>(),
  });

  const getBlurTarget = useCallback((routeName: string) => {
    if (!blurTargetsRef.current[routeName]) {
      blurTargetsRef.current[routeName] = React.createRef<View | null>();
    }
    return blurTargetsRef.current[routeName];
  }, []);

  return (
    <Tab.Navigator
      tabBar={(props) => (
        <TabBar
          {...props}
          blurTarget={getBlurTarget(
            props.state.routes[props.state.index]?.name || "Transactions",
          )}
        />
      )}
      screenLayout={({ route, children }) =>
        useNativeLiquidGlass ? (
          <View
            ref={getBlurTarget(route.name)}
            collapsable={false}
            style={{ flex: 1, backgroundColor: colors.background }}>
            {children}
          </View>
        ) : (
          <BlurTargetView
            ref={getBlurTarget(route.name)}
            style={{ flex: 1, backgroundColor: colors.background }}>
            {children}
          </BlurTargetView>
        )
      }
      screenOptions={({ route }) => ({
        tabBarStyle: getTabBarVisibility(route),
        headerShown: false,
      })}>
      <Tab.Screen
        name="Transactions"
        component={TransactionStackNavigator}
        options={{ tabBarLabel: "Home" }}
      />
      <Tab.Screen
        name="Budgets"
        component={BudgetStackNavigator}
        options={{ tabBarLabel: "Budgets" }}
      />
      <Tab.Screen
        name="Debts"
        component={DebtStackNavigator}
        options={{ tabBarLabel: "Debts" }}
      />
      <Tab.Screen
        name="Analysis"
        component={LazyAnalysisStackNavigator}
        options={{ tabBarLabel: "Analysis" }}
      />
    </Tab.Navigator>
  );
};

export default TabNavigator;
