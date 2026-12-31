import React from "react";
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { RADIUS, SPACING, useAppTheme } from "../../../shared/theme/ThemeProvider";
import { concentricRadius } from "../../../shared/utils/colors";
import type { AiChatMessage } from "../services/aiChatService";
import {
  computeClampedMenuPosition,
  getMessageMenuActions,
  type ChatMessageMenuActionId,
} from "../model/chatMessageActions";

export interface MessageMenuAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
  pressX?: number;
  pressY?: number;
}

interface AiMessageMenuModalProps {
  visible: boolean;
  message: AiChatMessage | null;
  anchor: MessageMenuAnchor | null;
  disabled?: boolean;
  onSelectAction: (actionId: ChatMessageMenuActionId) => void;
  onClose: () => void;
}

const MENU_WIDTH = 196;
const MENU_ITEM_HEIGHT = 48;
const MENU_VERTICAL_PADDING = 12;

export const AiMessageMenuModal: React.FC<AiMessageMenuModalProps> = ({
  visible,
  message,
  anchor,
  disabled = false,
  onSelectAction,
  onClose,
}) => {
  const { colors, glass, isDark } = useAppTheme();
  const { width: viewportWidth, height: viewportHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  if (!visible || !message || !anchor) return null;

  const actions = getMessageMenuActions(message);
  const menuHeight = actions.length * MENU_ITEM_HEIGHT + MENU_VERTICAL_PADDING;
  const pos = computeClampedMenuPosition({
    anchor,
    menuWidth: MENU_WIDTH,
    menuHeight,
    viewportWidth,
    viewportHeight,
    insetTop: insets.top,
    insetBottom: insets.bottom,
    alignRight: message.role === "user",
  });

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Dismiss message menu"
      >
        <View
          accessibilityViewIsModal
          accessibilityRole="menu"
          style={[
            styles.menuCard,
            {
              left: pos.left,
              top: pos.top,
              width: MENU_WIDTH,
              backgroundColor: isDark ? glass.modalSurface : colors.surface,
              borderColor: glass.borderHighlight,
            },
          ]}
        >
          {actions.map((item, idx) => {
            const isPrimaryErrorRetry = Boolean(item.primary);
            const itemDisabled = disabled && item.id !== "copy";
            const textColor = isPrimaryErrorRetry
              ? colors.onError
              : colors.onSurface;
            const iconColor = isPrimaryErrorRetry
              ? colors.onError
              : colors.primary;

            return (
              <TouchableOpacity
                key={item.id}
                disabled={itemDisabled}
                activeOpacity={0.75}
                accessibilityRole="menuitem"
                accessibilityLabel={item.accessibilityLabel}
                onPress={() => onSelectAction(item.id)}
                style={[
                  styles.menuItem,
                  isPrimaryErrorRetry && {
                    backgroundColor: colors.error,
                    borderRadius: concentricRadius(RADIUS.md, 6),
                    marginHorizontal: 6,
                    marginVertical: 2,
                    overflow: "hidden",
                  },
                  !isPrimaryErrorRetry &&
                    idx > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: colors.outlineVariant,
                    },
                  itemDisabled && { opacity: 0.45 },
                ]}
              >
                <Ionicons name={item.icon} size={18} color={iconColor} />
                <Text
                  style={[
                    styles.menuItemLabel,
                    { color: textColor },
                    isPrimaryErrorRetry && styles.menuItemLabelBold,
                  ]}
                >
                  {item.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </Pressable>
    </Modal>
  );
};

interface AiImageSourceModalProps {
  visible: boolean;
  onSelectCamera: () => void;
  onSelectGallery: () => void;
  onClose: () => void;
}

export const AiImageSourceModal: React.FC<AiImageSourceModalProps> = ({
  visible,
  onSelectCamera,
  onSelectGallery,
  onClose,
}) => {
  const { colors, glass, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable
        style={styles.sheetBackdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close photo picker options"
      >
        <Pressable
          onPress={() => {}}
          accessibilityViewIsModal
          style={[
            styles.sheetCard,
            {
              backgroundColor: isDark ? glass.modalSurface : colors.surface,
              borderColor: glass.borderHighlight,
              paddingBottom: Math.max(insets.bottom, 16),
            },
          ]}
        >
          <Text style={[styles.sheetTitle, { color: colors.onSurface }]}>
            Attach photo
          </Text>
          <Text
            style={[styles.sheetSubtitle, { color: colors.onSurfaceVariant }]}
          >
            One photo per message. Metadata including location is removed before
            upload.
          </Text>

          <TouchableOpacity
            activeOpacity={0.78}
            accessibilityRole="button"
            accessibilityLabel="Take photo with camera"
            onPress={onSelectCamera}
            style={[
              styles.sheetOption,
              { backgroundColor: colors.surfaceVariant },
            ]}
          >
            <Ionicons name="camera-outline" size={20} color={colors.primary} />
            <Text style={[styles.sheetOptionText, { color: colors.onSurface }]}>
              Take photo
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.78}
            accessibilityRole="button"
            accessibilityLabel="Choose photo from gallery"
            onPress={onSelectGallery}
            style={[
              styles.sheetOption,
              { backgroundColor: colors.surfaceVariant },
            ]}
          >
            <Ionicons name="images-outline" size={20} color={colors.primary} />
            <Text style={[styles.sheetOptionText, { color: colors.onSurface }]}>
              Choose from gallery
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            activeOpacity={0.78}
            accessibilityRole="button"
            accessibilityLabel="Cancel photo attachment"
            onPress={onClose}
            style={styles.sheetCancelBtn}
          >
            <Text
              style={[styles.sheetCancelText, { color: colors.onSurfaceVariant }]}
            >
              Cancel
            </Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.28)",
  },
  menuCard: {
    position: "absolute",
    borderRadius: RADIUS.md,
    borderWidth: 1,
    paddingVertical: 6,
    overflow: "hidden",
    elevation: 10,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.24,
    shadowRadius: 14,
  },
  menuItem: {
    minHeight: MENU_ITEM_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    gap: 12,
  },
  menuItemLabel: {
    fontSize: 15,
    fontWeight: "600",
  },
  menuItemLabelBold: {
    fontWeight: "700",
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.45)",
    justifyContent: "flex-end",
  },
  sheetCard: {
    borderTopLeftRadius: RADIUS.lg,
    borderTopRightRadius: RADIUS.lg,
    borderTopWidth: 1,
    paddingHorizontal: SPACING.md,
    paddingTop: 18,
    gap: 10,
    overflow: "hidden",
  },
  sheetTitle: {
    fontSize: 18,
    fontWeight: "700",
  },
  sheetSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 4,
  },
  sheetOption: {
    minHeight: 50,
    borderRadius: concentricRadius(RADIUS.lg, SPACING.md),
    overflow: "hidden",
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    gap: 12,
  },
  sheetOptionText: {
    fontSize: 15,
    fontWeight: "600",
  },
  sheetCancelBtn: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  sheetCancelText: {
    fontSize: 15,
    fontWeight: "600",
  },
});
