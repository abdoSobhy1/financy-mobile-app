import React from "react";
import { createStackNavigator } from "@react-navigation/stack";
import { SettingsStackParamList } from "../../../shared/types";
import { SettingsScreen } from "../screens/SettingsScreen";
import { CategoriesScreen } from "../../categories/screens/CategoriesScreen";
import { WalletManagementScreen } from "../../wallets/screens/WalletManagementScreen";
import { SmsDetectorSettingsScreen } from "../../sms/screens/SmsDetectorSettingsScreen";
import { LearnedRulesScreen } from "../screens/LearnedRulesScreen";
import { SmartNudgesScreen } from "../screens/SmartNudgesScreen";
import { createLazyScreen } from "../../../shared/ui/LazyScreen";

const LazyImportScreen = createLazyScreen(
  () => require("../../import/screens/ImportScreen").ImportScreen,
);

const Stack = createStackNavigator<SettingsStackParamList>();

const SettingsStackNavigator: React.FC = () => {
  return (
    <Stack.Navigator
      screenOptions={{
        headerShown: false,
      }}>
      <Stack.Screen name="SettingsList" component={SettingsScreen} />
      <Stack.Screen name="CategoryManagement" component={CategoriesScreen} />
      <Stack.Screen name="WalletManagement" component={WalletManagementScreen} />
      <Stack.Screen name="SmsSettings" component={SmsDetectorSettingsScreen} />
      <Stack.Screen name="LearnedRules" component={LearnedRulesScreen} />
      <Stack.Screen name="SmartNudges" component={SmartNudgesScreen} />
      <Stack.Screen name="Import" component={LazyImportScreen} />
    </Stack.Navigator>
  );
};

export default SettingsStackNavigator;
