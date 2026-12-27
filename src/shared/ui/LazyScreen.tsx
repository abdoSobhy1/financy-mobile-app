import React, { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";
import { useAppTheme } from "../theme/ThemeProvider";

/**
 * Defers requiring and mounting heavy navigator/screen modules (Analysis, AI Chat,
 * Settings, Import) until the user actually navigates to that route.
 */
export function createLazyScreen<P extends object = any>(
  loader: () => React.ComponentType<P>,
): React.FC<P> {
  let CachedComponent: React.ComponentType<P> | null = null;

  const LazyScreenWrapper: React.FC<P> = (props) => {
    const { colors } = useAppTheme();
    const [Component, setComponent] = useState<React.ComponentType<P> | null>(
      () => CachedComponent,
    );

    useEffect(() => {
      if (Component) return;
      const loaded = loader();
      CachedComponent = loaded;
      setComponent(() => loaded);
    }, [Component]);

    if (!Component) {
      return (
        <View
          style={{
            flex: 1,
            justifyContent: "center",
            alignItems: "center",
            backgroundColor: colors.background,
          }}>
          <ActivityIndicator size="small" color={colors.primary} />
        </View>
      );
    }

    return <Component {...props} />;
  };

  return LazyScreenWrapper;
}
