import { styles } from "./TransactionFilterModals.styles";
import type { TransactionFilterModalController } from "../hooks/useTransactionFilterModal";

import { View } from "react-native";

import type { AppTheme } from "../../../shared/theme/ThemeProvider";
import { GlassChip } from "../../../shared/ui";

import { WalletAccount } from "../../../shared/types";
export type FilterPeriod =
  | "all"
  | "month"
  | "year"
  | "custom"
  | "Today"
  | "This Month"
  | "Last Month"
  | "Year"
  | "All Time";
export type FilterType =
  | "all"
  | "income"
  | "expense"
  | "transfer"
  | "All"
  | "Income"
  | "Expense"
  | "Transfer";
export interface TransactionFilterModalProps {
  visible: boolean;
  filterType: FilterType;
  filterPeriod: FilterPeriod;
  selectedCategoryIds?: Set<string>;
  selectedBudgetIds?: Set<string>;
  selectedWalletIds?: Set<string>;
  wallets?: WalletAccount[];
  onFilterTypeChange: (type: FilterType) => void;
  onFilterPeriodChange: (period: FilterPeriod) => void;
  onCategoryToggle?: (id: string) => void;
  onBudgetToggle?: (id: string) => void;
  onWalletToggle?: (id: string) => void;
  onOpenCustomDate?: () => void;
  onReset?: () => void;
  onApply?: () => void;
  onClose: () => void;
}
interface TransactionDatePresetsProps {
  DATE_OPTIONS: TransactionFilterModalController["DATE_OPTIONS"];
  filterPeriod: FilterPeriod;
  colors: AppTheme["colors"];
  onFilterPeriodChange: (period: FilterPeriod) => void;
}
export function TransactionDatePresets({ DATE_OPTIONS, filterPeriod, onFilterPeriodChange }: TransactionDatePresetsProps) {
  return (<View style={styles.chipRow}>
    {DATE_OPTIONS.map((item) => {
      const isActive =
        filterPeriod === item.value ||
        (item.value === "All Time" && filterPeriod === "all") ||
        (item.value === "This Month" && filterPeriod === "month") ||
        (item.value === "Year" && filterPeriod === "year");

      return (
        <GlassChip
          key={item.value}
          label={item.label}
          selected={isActive}
          onPress={() => onFilterPeriodChange(item.value as FilterPeriod)}
        />
      );
    })}
  </View>);
}
