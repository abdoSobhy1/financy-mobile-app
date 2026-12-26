import { useDebtFormScreen } from "../hooks/useDebtFormScreen";
import React from "react";

import { View } from "react-native";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { SafeAreaView } from "react-native-safe-area-context";
import { AmbientGlowBackground } from "../../../shared/ui";

import { DebtForm } from "../components/DebtForm";

const DebtFormScreen: React.FC = () => {
  const { debt, handleSuccess, handleCancel } = useDebtFormScreen();
  const { colors } = useAppTheme();

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <AmbientGlowBackground variant="minimal" />
      <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom"]}>
        <DebtForm debt={debt} onSuccess={handleSuccess} onCancel={handleCancel} />
      </SafeAreaView>
    </View>
  );
};

export default DebtFormScreen;
