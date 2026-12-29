import { registerRootComponent } from "expo";
import { AppRegistry } from "react-native";

// Register background notification response task at root so Snooze & No Spend Today work when app is killed
import "./src/infrastructure/notifications/nudgeBackgroundTask";

import App from "./App";

// Register Headless JS tasks for background SMS, bank/InstaPay notifications, Android Home Widget, and native Smart Nudge actions
AppRegistry.registerHeadlessTask("SmsHeadlessTask", () => require("./src/features/sms/services/smsBackground").default);
AppRegistry.registerHeadlessTask("AppNotificationHeadlessTask", () => require("./src/features/sms/services/appNotificationBackground").default);
AppRegistry.registerHeadlessTask("WidgetHeadlessTask", () => require("./src/features/wallets/services/widgetBackground").default);
AppRegistry.registerHeadlessTask("NudgeActionHeadlessTask", () => require("./src/infrastructure/notifications/nudgeActionBackground").default);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
