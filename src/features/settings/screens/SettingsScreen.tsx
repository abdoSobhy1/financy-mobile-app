import { SettingsSections } from "../components/SettingsSections";
import { CurrencyPickerModal } from "../components/CurrencyPickerModal";
import { BillingDayModal } from "../components/BillingDayModal";
import { ProfileEditorModal } from "../components/ProfileEditorModal";
import { AiSettingsModal } from "../components/AiSettingsModal";

import { useSettingsScreen } from "../hooks/useSettingsScreen";

import React from "react";
import { StatusBar, View } from "react-native";

import { useAppTheme } from "../../../shared/theme/ThemeProvider";

import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AmbientGlowBackground, AppHeader } from "../../../shared/ui";

import { FirebaseCleanupModal } from "../components/FirebaseCleanupModal";

export const SettingsScreen: React.FC = () => {
  const settings = useSettingsScreen();
  const {
    user,
    showBillingDayPicker,
    setShowBillingDayPicker,
    showCurrencyPicker,
    setShowCurrencyPicker,
    billingDayInput,
    setBillingDayInput,
    showFirebaseCleanup,
    setShowFirebaseCleanup,
    AlertComponent,
    showProfileModal,
    setShowProfileModal,
    profileNameInput,
    setProfileNameInput,
    savingProfile,
    isGuest,
    handleSaveProfile,
    parsedBillingDay,
    isBillingDayValid,
    getBillingDayError,
    saveBillingDay,
    handleSelectCurrency,
  } = settings;
  const { colors, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="minimal" />
      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor="transparent" translucent />

      <View style={{ flex: 1, paddingTop: insets.top }}>
        <AppHeader title="Settings" showSettings={false} />

        <SettingsSections settings={settings} />
      </View>

      <CurrencyPickerModal
        showCurrencyPicker={showCurrencyPicker}
        setShowCurrencyPicker={setShowCurrencyPicker}
        handleSelectCurrency={handleSelectCurrency}
      />

      <BillingDayModal
        showBillingDayPicker={showBillingDayPicker}
        setShowBillingDayPicker={setShowBillingDayPicker}
        isBillingDayValid={isBillingDayValid}
        billingDayInput={billingDayInput}
        setBillingDayInput={setBillingDayInput}
        parsedBillingDay={parsedBillingDay}
        getBillingDayError={getBillingDayError}
        saveBillingDay={saveBillingDay}
      />

      <ProfileEditorModal
        showProfileModal={showProfileModal}
        setShowProfileModal={setShowProfileModal}
        isGuest={isGuest}
        profileNameInput={profileNameInput}
        setProfileNameInput={setProfileNameInput}
        user={user}
        savingProfile={savingProfile}
        handleSaveProfile={handleSaveProfile}
      />

      <AiSettingsModal settings={settings} />

      <FirebaseCleanupModal
        visible={showFirebaseCleanup}
        onClose={() => setShowFirebaseCleanup(false)}
      />

      <AlertComponent />
    </View>
  );
};
