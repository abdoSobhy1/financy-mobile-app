import type { DebtFormController } from "../hooks/useDebtForm";
import type { AppTheme } from "../../../shared/theme/ThemeProvider";
import { FilterChips } from "../../../shared/ui";

interface DebtDirectionPickerProps {
  colors: AppTheme["colors"];
  radius: AppTheme["radius"];
  spacing: AppTheme["spacing"];
  formData: DebtFormController["formData"];
  setFormData: DebtFormController["setFormData"];
  typography: AppTheme["typography"];
}

const OPTIONS = ["I Owe (Borrowed)", "Owed to Me (Lent)"];

export function DebtDirectionPicker({ spacing, formData, setFormData }: DebtDirectionPickerProps) {
  return (
    <FilterChips
      variant="segmented"
      options={OPTIONS}
      selected={formData.type === "owed_to_me" ? OPTIONS[1] : OPTIONS[0]}
      onSelect={(option) =>
        setFormData((prev) => ({
          ...prev,
          type: option === OPTIONS[1] ? "owed_to_me" : "i_owe",
        }))
      }
      style={{ marginBottom: spacing.xl }}
    />
  );
}
