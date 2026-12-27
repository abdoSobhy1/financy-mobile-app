import { registerRootComponent } from "expo";
import { AppRegistry } from "react-native";

import App from "./App";

// Register Headless JS tasks for background SMS, bank/InstaPay notifications, and Android Home Widget
AppRegistry.registerHeadlessTask("SmsHeadlessTask", () => require("./src/features/sms/services/smsBackground").default);
AppRegistry.registerHeadlessTask("AppNotificationHeadlessTask", () => require("./src/features/sms/services/appNotificationBackground").default);
AppRegistry.registerHeadlessTask("WidgetHeadlessTask", () => require("./src/features/wallets/services/widgetBackground").default);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App);
// It also ensures that whether you load the app in Expo Go or in a native build,
// the environment is set up appropriately
registerRootComponent(App);
