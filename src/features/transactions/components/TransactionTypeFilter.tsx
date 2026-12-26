import { styles } from "./TransactionFilterModals.styles";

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
interface TransactionTypeFilterProps {
  filterType: FilterType;
  colors: AppTheme["colors"];
  onFilterTypeChange: (type: FilterType) => void;
}
export function TransactionTypeFilter({ filterType, onFilterTypeChange }: TransactionTypeFilterProps) {
  return (<View style={styles.chipRow}>
    {(["All", "Income", "Expense", "Transfer"] as const).map((t) => {
      const isActive =
        filterType === t ||
        filterType.toLowerCase() === t.toLowerCase();
      return (
        <GlassChip
          key={t}
          label={t}
          selected={isActive}
          icon={isActive ? "checkmark" : undefined}
          onPress={() => onFilterTypeChange(t as FilterType)}
        />
      );
    })}
  </View>);
}
