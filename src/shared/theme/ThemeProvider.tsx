import React, { createContext, useContext, useMemo, useEffect } from "react";
import { useColorScheme, StatusBar } from "react-native";
import { useMaterial3Theme } from "@pchmn/expo-material3-theme";
import { useSelector } from "react-redux";
import { setActiveCurrency, getCurrencySymbol } from "../utils";

// Fixed category-icon color palette from last synced github version
export const CATEGORY_PALETTE = {
  red: {
    light: "#FFCDD2",
    dark: "#B71C1C",
    iconLight: "#D32F2F",
    iconDark: "#FFEBEE",
  },
  pink: {
    light: "#F8BBD0",
    dark: "#880E4F",
    iconLight: "#C2185B",
    iconDark: "#FCE4EC",
  },
  purple: {
    light: "#E1BEE7",
    dark: "#4A148C",
    iconLight: "#7B1FA2",
    iconDark: "#F3E5F5",
  },
  indigo: {
    light: "#C5CAE9",
    dark: "#1A237E",
    iconLight: "#303F9F",
    iconDark: "#E8EAF6",
  },
  blue: {
    light: "#BBDEFB",
    dark: "#0D47A1",
    iconLight: "#1976D2",
    iconDark: "#E3F2FD",
  },
  teal: {
    light: "#B2DFDB",
    dark: "#004D40",
    iconLight: "#00796B",
    iconDark: "#E0F2F1",
  },
  green: {
    light: "#C8E6C9",
    dark: "#1B5E20",
    iconLight: "#388E3C",
    iconDark: "#E8F5E9",
  },
  orange: {
    light: "#FFE0B2",
    dark: "#E65100",
    iconLight: "#F57C00",
    iconDark: "#FFF3E0",
  },
  brown: {
    light: "#D7CCC8",
    dark: "#3E2723",
    iconLight: "#5D4037",
    iconDark: "#EFEBE9",
  },
  bluegrey: {
    light: "#CFD8DC",
    dark: "#263238",
    iconLight: "#455A64",
    iconDark: "#ECEFF1",
  },
};

export const resolveCategoryColor = (
  colorName?: string | null,
  isDark: boolean = true
): {
  bgColor: string;
  iconColor: string;
  borderColor: string;
  bg: string;
  fg: string;
} => {
  const key = (colorName || "bluegrey").toLowerCase().trim();
  if (key.startsWith("#")) {
    const cleanHex = key.length === 7 ? key : "#7AD7A8";
    const bgColor = cleanHex + (isDark ? "24" : "1A");
    const borderColor = cleanHex + (isDark ? "4D" : "38");
    return {
      iconColor: cleanHex,
      bgColor,
      borderColor,
      fg: cleanHex,
      bg: bgColor,
    };
  }
  const palette =
    CATEGORY_PALETTE[key as keyof typeof CATEGORY_PALETTE] ||
    CATEGORY_PALETTE.bluegrey;
  const iconColor = isDark ? palette.iconDark : palette.iconLight;
  const bgColor = isDark ? palette.dark : palette.light;
  return {
    bgColor,
    iconColor,
    borderColor: iconColor + (isDark ? "44" : "33"),
    fg: iconColor,
    bg: bgColor,
  };
};

export const FONT_FAMILIES = {
  regular: "PlusJakartaSans_400Regular",
  medium: "PlusJakartaSans_500Medium",
  semibold: "PlusJakartaSans_600SemiBold",
  bold: "PlusJakartaSans_700Bold",
  extrabold: "PlusJakartaSans_800ExtraBold",
  arabicRegular: "IBMPlexSansArabic_400Regular",
  arabicMedium: "IBMPlexSansArabic_500Medium",
  arabicSemibold: "IBMPlexSansArabic_600SemiBold",
  arabicBold: "IBMPlexSansArabic_700Bold",
} as const;

const ARABIC_REGEX = /[\u0600-\u06FF]/;

export function resolveFontFamily(
  text?: string | null,
  weight: "regular" | "medium" | "semibold" | "bold" | "extrabold" = "regular"
): string {
  const isArabic = Boolean(text && ARABIC_REGEX.test(text));
  if (isArabic) {
    if (weight === "bold" || weight === "extrabold") return FONT_FAMILIES.arabicBold;
    if (weight === "semibold") return FONT_FAMILIES.arabicSemibold;
    if (weight === "medium") return FONT_FAMILIES.arabicMedium;
    return FONT_FAMILIES.arabicRegular;
  }
  return FONT_FAMILIES[weight];
}

// Design tokens
export const TYPOGRAPHY = {
  h1: { fontSize: 32, fontFamily: FONT_FAMILIES.bold, lineHeight: 40, fontVariant: ["tabular-nums" as const] },
  h2: { fontSize: 24, fontFamily: FONT_FAMILIES.bold, lineHeight: 32, fontVariant: ["tabular-nums" as const] },
  h3: { fontSize: 20, fontFamily: FONT_FAMILIES.semibold, lineHeight: 28, fontVariant: ["tabular-nums" as const] },
  bodyLarge: { fontSize: 16, fontFamily: FONT_FAMILIES.regular, lineHeight: 24, fontVariant: ["tabular-nums" as const] },
  bodyMedium: { fontSize: 14, fontFamily: FONT_FAMILIES.regular, lineHeight: 20, fontVariant: ["tabular-nums" as const] },
  bodySmall: { fontSize: 12, fontFamily: FONT_FAMILIES.regular, lineHeight: 16, fontVariant: ["tabular-nums" as const] },
  caption: { fontSize: 12, fontFamily: FONT_FAMILIES.regular, lineHeight: 16, fontVariant: ["tabular-nums" as const] },
  label: { fontSize: 14, fontFamily: FONT_FAMILIES.semibold, lineHeight: 20, fontVariant: ["tabular-nums" as const] },
};

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
};

export const RADIUS = {
  sm: 10,
  md: 16,
  lg: 20,
  pill: 999,
};

// Refined emerald seed color
const FALLBACK_SOURCE_COLOR = "#0D7A55";

/** Darken a hex colour by multiplying each channel by `factor` (0–1). */
function darkenHex(hex: string, factor: number): string {
  const clean = hex.replace("#", "");
  const r = Math.round(parseInt(clean.slice(0, 2), 16) * factor);
  const g = Math.round(parseInt(clean.slice(2, 4), 16) * factor);
  const b = Math.round(parseInt(clean.slice(4, 6), 16) * factor);
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}

export type ThemeContextType = {
  colors: {
    primary: string;
    onPrimary: string;
    primaryContainer: string;
    onPrimaryContainer: string;
    secondary: string;
    onSecondary: string;
    secondaryContainer: string;
    onSecondaryContainer: string;
    tertiary: string;
    onTertiary: string;
    tertiaryContainer: string;
    onTertiaryContainer: string;
    error: string;
    onError: string;
    errorContainer: string;
    onErrorContainer: string;
    background: string;
    onBackground: string;
    surface: string;
    onSurface: string;
    surfaceVariant: string;
    onSurfaceVariant: string;
    outline: string;
    outlineVariant: string;
    shadow: string;
    scrim: string;
    inverseSurface: string;
    inverseOnSurface: string;
    inversePrimary: string;
    elevation: {
      level0: string;
      level1: string;
      level2: string;
      level3: string;
      level4: string;
      level5: string;
    };
    surfaceDisabled: string;
    onSurfaceDisabled: string;
    backdrop: string;
  };
  isDark: boolean;
  currency: string;
  currencyCode: string;
  currencySymbol: string;
  typography: typeof TYPOGRAPHY;
  fonts: typeof FONT_FAMILIES;
  spacing: typeof SPACING;
  radius: typeof RADIUS;
  categoryPalette: typeof CATEGORY_PALETTE;
  resolveCategoryColor: (colorName?: string | null) => {
    bgColor: string;
    iconColor: string;
    borderColor: string;
    bg: string;
    fg: string;
  };
  resolveFontFamily: typeof resolveFontFamily;
  updateTheme?: (sourceColor: string) => void;
  resetTheme?: () => void;
};

export type AppTheme = ThemeContextType;

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const ThemeProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const systemColorScheme = useColorScheme();
  const settingsData = useSelector((state: any) => state?.settings?.data);
  const preferredTheme = settingsData?.theme as "dark" | "light" | undefined;
  const currency = settingsData?.currency || "USD";

  useEffect(() => {
    if (currency) {
      setActiveCurrency(currency);
    }
  }, [currency]);

  const isDark = preferredTheme
    ? preferredTheme === "dark"
    : systemColorScheme !== "light";

  const { theme, updateTheme, resetTheme } = useMaterial3Theme({
    fallbackSourceColor: FALLBACK_SOURCE_COLOR,
  });

  const activeColors = useMemo(() => {
    const baseColors = isDark ? theme.dark : theme.light;
    const colors = { ...baseColors };

    if (isDark) {
      // Darken the Material3 colours proportionally so the seed hue is preserved (from git commit 8a29225)
      colors.background = darkenHex(colors.background, 0.3);
      colors.surface = darkenHex(colors.surface, 0.38);
      colors.surfaceVariant = darkenHex(colors.surfaceVariant, 0.45);
    } else {
      // Light Mode: Enhance surface separation, tactile hierarchy, contrast, and visual comfort
      // while FULLY PRESERVING the active Material 3 theme colors (primary, primaryContainer, secondary, tertiary, etc.)

      // 1. Canvas Background: Soothing cool-slate alabaster canvas that eliminates glare and eye strain
      // Decoupled from card surfaces so cards visually float above the canvas
      colors.background = "#F4F6F9";

      // 2. Primary Card Surface: Crisp pure white cards, modals, sheets, and tab bar for distinct separation
      colors.surface = "#FFFFFF";

      // 3. Inset / Control Surface: Ensure clear inset contrast for inputs, segmented tracks, and keypad keys
      // Retains active theme tint while ensuring contrast against pure white cards
      colors.surfaceVariant = baseColors.surfaceVariant || "#EAEFF5";

      // 4. Subtle crisp borders framing cards, dividers, and lists
      colors.outlineVariant = baseColors.outlineVariant || "#DFE4EA";
      colors.outline = baseColors.outline || "#94A3B8";

      // 5. High-contrast typography: Ensure deeply legible dark text (WCAG AAA)
      colors.onBackground = baseColors.onBackground || "#0F172A";
      colors.onSurface = baseColors.onSurface || "#0F172A";
      colors.onSurfaceVariant = baseColors.onSurfaceVariant || "#5A677B";
    }

    return {
      ...colors,
      elevation: isDark
        ? (colors as any).elevation || {
            level0: "transparent",
            level1: colors.surfaceVariant,
            level2: colors.surfaceVariant,
            level3: colors.surfaceVariant,
            level4: colors.surfaceVariant,
            level5: colors.surfaceVariant,
          }
        : {
            level0: "transparent",
            level1: "#FFFFFF",
            level2: "#FFFFFF",
            level3: "#F8FAFC",
            level4: "#F1F5F9",
            level5: "#E8EDF5",
          },
      surfaceDisabled:
        (colors as any).surfaceDisabled ||
        (isDark ? "rgba(255, 255, 255, 0.12)" : "rgba(15, 23, 42, 0.05)"),
      onSurfaceDisabled:
        (colors as any).onSurfaceDisabled ||
        (isDark ? "rgba(255, 255, 255, 0.38)" : "rgba(15, 23, 42, 0.38)"),
      backdrop:
        (colors as any).backdrop ||
        (isDark ? "rgba(0, 0, 0, 0.7)" : "rgba(15, 23, 42, 0.45)"),
    };
  }, [isDark, theme]);

  const value = useMemo(
    () => ({
      colors: activeColors,
      isDark,
      currency,
      currencyCode: currency,
      currencySymbol: getCurrencySymbol(currency),
      typography: TYPOGRAPHY,
      fonts: FONT_FAMILIES,
      spacing: SPACING,
      radius: RADIUS,
      categoryPalette: CATEGORY_PALETTE,
      resolveCategoryColor: (colorName?: string | null) =>
        resolveCategoryColor(colorName, isDark),
      resolveFontFamily,
      updateTheme,
      resetTheme,
    }),
    [activeColors, isDark, currency, updateTheme, resetTheme]
  );

  return (
    <ThemeContext.Provider value={value}>
      <StatusBar
        barStyle={isDark ? "light-content" : "dark-content"}
        backgroundColor="transparent"
        translucent
      />
      {children}
    </ThemeContext.Provider>
  );
};

export const useAppTheme = () => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useAppTheme must be used within a ThemeProvider");
  }
  return context;
};
