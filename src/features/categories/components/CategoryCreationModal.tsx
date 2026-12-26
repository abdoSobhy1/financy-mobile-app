import { styles } from "./CategoryCreationModal.styles";
import React, { useState, useEffect, useRef, useMemo } from "react";
import { View, Text, TouchableOpacity, TextInput, ScrollView, Keyboard } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { DEFAULT_ICONS } from "../../../shared/ui/IconPicker";
import { FilterChips, Input, Modal } from "../../../shared/ui";
import { getContrastText } from "../../../shared/utils/colors";
import { useUnsavedChanges } from "../../../shared/hooks";

// ─── Data ─────────────────────────────────────────────────────────────────────

const PREDEFINED_COLORS = [
  "#B5EAEA",
  "#206385",
  "#FCD1B6",
  "#A31A1A",
  "#F59E0B",
  "#22C55E",
  "#6366F1",
  "#8B5CF6",
  "#EC4899",
  "#64748B",
  "#14B8A6",
  "#EAB308",
  "#F43F5E",
  "#0EA5E9",
  "#84CC16",
  "#D946EF",
  "#F97316",
  "#3B82F6",
  "#10B981",
];

const CATEGORY_ICONS = DEFAULT_ICONS;

// ─── Types ─────────────────────────────────────────────────────────────────────

export interface CategoryData {
  id?: string;
  name: string;
  type: "income" | "expense";
  color?: string;
  icon?: string;
}

interface CategoryCreationModalProps {
  visible: boolean;
  onClose: () => void;
  onCreateCategory: (category: CategoryData) => void;
  /** Pre-fill values for edit mode */
  initialData?: CategoryData;
  type?: "income" | "expense";
  title?: string;
}

// ─── Component ─────────────────────────────────────────────────────────────────

export const CategoryCreationModal: React.FC<CategoryCreationModalProps> = ({
  visible,
  onClose,
  onCreateCategory,
  initialData,
  type,
  title,
}) => {
  const { colors, glass, typography } = useAppTheme();

  const [name, setName] = useState("");
  const [color, setColor] = useState(PREDEFINED_COLORS[0]);
  const [icon, setIcon] = useState<string>(CATEGORY_ICONS[0]);
  const [catType, setCatType] = useState<"income" | "expense">(
    type || "expense"
  );
  const [nameError, setNameError] = useState("");
  const nameInputRef = useRef<TextInput>(null);
  const prevVisibleRef = useRef(false);
  const prevCategoryKeyRef = useRef<string | null>(null);

  // Pre-fill when modal opens or when editing target changes
  useEffect(() => {
    const categoryKey = initialData ? `${initialData.id || ""}:${initialData.name || ""}` : null;
    const isOpening = visible && !prevVisibleRef.current;
    const isTargetChanged = visible && categoryKey !== prevCategoryKeyRef.current && prevVisibleRef.current;

    if (isOpening || isTargetChanged) {
      setName(initialData?.name ?? "");
      setColor(initialData?.color ?? PREDEFINED_COLORS[0]);
      setIcon(initialData?.icon ?? CATEGORY_ICONS[0]);
      setCatType(initialData?.type ?? type ?? "expense");
      setNameError("");
    }
    prevVisibleRef.current = visible;
    prevCategoryKeyRef.current = categoryKey;
  }, [visible, initialData?.id, initialData?.name, initialData?.color, initialData?.icon, initialData?.type, type]);

  const isEdit = !!initialData && !!(initialData.name?.trim() || initialData.id);
  const modalTitle = title ?? (isEdit ? "Edit Category" : "Create New Category");

  const hasChanges = useMemo(() => {
    if (!visible) return false;
    if (isEdit && initialData) {
      const origName = initialData.name || "";
      const origColor = initialData.color || PREDEFINED_COLORS[0];
      const origIcon = initialData.icon || CATEGORY_ICONS[0];
      const origType = initialData.type || type || "expense";
      return (
        name !== origName ||
        color !== origColor ||
        icon !== origIcon ||
        catType !== origType
      );
    } else {
      return name.trim() !== "";
    }
  }, [visible, isEdit, initialData, name, color, icon, catType, type]);

  const { confirmExit } = useUnsavedChanges({
    hasChanges,
    isEditing: isEdit,
    isModal: true,
    enabled: visible,
  });

  const handleSave = () => {
    if (!name.trim()) {
      setNameError("Category name is required");
      nameInputRef.current?.focus();
      return;
    }
    onCreateCategory({ name: name.trim(), type: catType, color, icon });
    onClose();
  };

  return (
    <Modal
      visible={visible}
      onClose={() => confirmExit(onClose)}
      title={modalTitle}
      autoHeight>
      {/* ── Type Toggle (Only if type not forced) ── */}
      {!type && (
        <View style={{ marginBottom: 18 }}>
          <FilterChips
            variant="segmented"
            options={["Expense", "Income"]}
            selected={catType === "income" ? "Income" : "Expense"}
            onSelect={(val) => setCatType(val === "Income" ? "income" : "expense")}
          />
        </View>
      )}

      {/* ── Name Input ── */}
      <Input
        ref={nameInputRef}
        label="Category Name"
        value={name}
        onChangeText={(t) => {
          setName(t);
          if (nameError) setNameError("");
        }}
        error={nameError || undefined}
        placeholder="e.g. Subscriptions"
        maxLength={50}
        returnKeyType="done"
        onSubmitEditing={() => Keyboard.dismiss()}
      />

      {/* ── Icon Picker ── */}
      <Text style={[styles.label, { color: colors.onSurfaceVariant }]}>Select Icon</Text>
      <View style={styles.scrollWrapper}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.iconScrollContent}>
          {CATEGORY_ICONS.map((ic) => {
            const isSelected = icon === ic;
            const onSelectedColor = getContrastText(color);
            return (
              <TouchableOpacity
                key={ic}
                style={[
                  styles.iconCircle,
                  {
                    backgroundColor: isSelected ? color : glass.contentSurfaceElevated,
                    borderWidth: 1,
                    borderColor: isSelected ? color : glass.contentBorder,
                  },
                ]}
                onPress={() => setIcon(ic)}
                activeOpacity={0.7}>
                <Ionicons
                  name={ic as any}
                  size={22}
                  color={isSelected ? onSelectedColor : colors.onSurfaceVariant}
                />
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* ── Color Picker ── */}
      <Text style={[styles.label, { color: colors.onSurfaceVariant }]}>Select Color</Text>
      <View style={styles.scrollWrapper}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}>
          {PREDEFINED_COLORS.map((c) => {
            const isSelected = color === c;
            return (
              <TouchableOpacity
                key={c}
                style={[
                  styles.colorOuter,
                  { borderColor: isSelected ? c : "transparent" },
                ]}
                onPress={() => setColor(c)}
                activeOpacity={0.7}>
                <View style={[styles.colorInner, { backgroundColor: c }]} />
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* ── Add/Save Capsule Button ── */}
      <TouchableOpacity
        style={[
          styles.saveBtn,
          {
            backgroundColor: color,
            borderRadius: 999,
            opacity: name.trim() ? 1 : 0.5,
          },
        ]}
        onPress={handleSave}
        disabled={!name.trim()}
        activeOpacity={0.85}>
        <Ionicons name={isEdit ? "checkmark" : "add"} size={21} color={getContrastText(color)} />
        <Text style={[styles.saveBtnText, { color: getContrastText(color) }]}>
          {isEdit ? "Save Category" : "Add New Category"}
        </Text>
      </TouchableOpacity>
    </Modal>
  );
};
