import React from "react";
import {
  Image,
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
import { BlurSurface } from "../../../shared/ui/BlurSurface";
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
            styles.menuAnchorWrap,
            {
              left: pos.left,
              top: pos.top,
              width: MENU_WIDTH,
            },
          ]}
        >
          <BlurSurface
            target="app"
            targetKey="ai_message_context_menu"
            material="regular"
            borderRadius={RADIUS.lg}
            borderWidth={1}
            borderColor={glass.specularEdge}
            specularHighlight={true}
            dynamicBackground={false}
            dispersionStrength={0.08}
            style={[
              styles.menuGlassCard,
              {
                backgroundColor: isDark
                  ? "rgba(22, 26, 36, 0.72)"
                  : "rgba(255, 255, 255, 0.78)",
              },
            ]}
            contentStyle={styles.menuGlassInner}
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
                      borderRadius: concentricRadius(RADIUS.lg, 6),
                      marginHorizontal: 6,
                      marginVertical: 2,
                      overflow: "hidden",
                    },
                    !isPrimaryErrorRetry &&
                      idx > 0 && {
                        borderTopWidth: StyleSheet.hairlineWidth,
                        borderTopColor: glass.borderHighlight,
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
          </BlurSurface>
        </View>
      </Pressable>
    </Modal>
  );
};

interface AiImageSourceModalProps {
  visible: boolean;
  attachedCount?: number;
  maxImages?: number;
  onSelectCamera: () => void;
  onSelectGallery: () => void;
  onClose: () => void;
}

export const AiImageSourceModal: React.FC<AiImageSourceModalProps> = ({
  visible,
  attachedCount = 0,
  maxImages = 4,
  onSelectCamera,
  onSelectGallery,
  onClose,
}) => {
  const { colors, glass, isDark } = useAppTheme();
  const insets = useSafeAreaInsets();

  if (!visible) return null;

  const remaining = Math.max(0, maxImages - attachedCount);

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
            styles.sheetContainer,
            { paddingBottom: Math.max(insets.bottom, 16) },
          ]}
        >
          <BlurSurface
            target="app"
            targetKey="ai_image_source_sheet"
            material="regular"
            borderRadius={RADIUS.lg}
            borderWidth={1}
            borderColor={glass.specularEdge}
            specularHighlight={true}
            dynamicBackground={false}
            style={[
              styles.sheetCard,
              {
                backgroundColor: isDark
                  ? "rgba(22, 26, 36, 0.88)"
                  : "rgba(255, 255, 255, 0.92)",
              },
            ]}
            contentStyle={styles.sheetCardContent}
          >
            <Text style={[styles.sheetTitle, { color: colors.onSurface }]}>
              Attach photos
            </Text>
            <Text
              style={[styles.sheetSubtitle, { color: colors.onSurfaceVariant }]}
            >
              Up to {maxImages} photos per message ({remaining} remaining).
              Metadata including location is removed before upload.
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
              accessibilityLabel="Choose photos from gallery"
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
          </BlurSurface>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

interface AiImagePreviewModalProps {
  visible: boolean;
  uris: string[];
  activeIndex: number;
  onChangeIndex: (nextIndex: number) => void;
  onClose: () => void;
}

/**
 * Full-visibility image viewer modal matching Financy app radius tokens (`RADIUS.xl` / `RADIUS.lg`)
 * with `resizeMode="contain"` so the entire photo is visible with zero distorted crop or clipping.
 */
export const AiImagePreviewModal: React.FC<AiImagePreviewModalProps> = ({
  visible,
  uris,
  activeIndex,
  onChangeIndex,
  onClose,
}) => {
  const { colors, glass, isDark } = useAppTheme();
  const { width: viewportWidth, height: viewportHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  if (!visible || uris.length === 0) return null;

  const safeIndex = Math.min(uris.length - 1, Math.max(0, activeIndex));
  const currentUri = uris[safeIndex];
  const frameWidth = Math.max(220, viewportWidth - SPACING.md * 2);
  const frameHeight = Math.max(
    240,
    viewportHeight - insets.top - insets.bottom - 140,
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable
        style={[
          styles.previewBackdrop,
          {
            paddingTop: insets.top + SPACING.md,
            paddingBottom: Math.max(insets.bottom, SPACING.md),
          },
        ]}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close image preview"
      >
        <View style={styles.previewTopBar}>
          <View
            style={[
              styles.previewCounterPill,
              {
                backgroundColor: isDark
                  ? "rgba(22, 26, 36, 0.82)"
                  : "rgba(255, 255, 255, 0.90)",
                borderColor: glass.specularEdge,
              },
            ]}
          >
            <Text style={[styles.previewCounterText, { color: colors.onSurface }]}>
              {uris.length > 1 ? `Photo ${safeIndex + 1} of ${uris.length}` : "Photo"}
            </Text>
          </View>

          <TouchableOpacity
            onPress={onClose}
            activeOpacity={0.8}
            accessibilityRole="button"
            accessibilityLabel="Close photo preview"
            style={[
              styles.previewCloseBtn,
              {
                backgroundColor: isDark
                  ? "rgba(22, 26, 36, 0.82)"
                  : "rgba(255, 255, 255, 0.90)",
                borderColor: glass.specularEdge,
              },
            ]}
          >
            <Ionicons name="close" size={20} color={colors.onSurface} />
          </TouchableOpacity>
        </View>

        <Pressable
          onPress={() => {}}
          accessibilityViewIsModal
          style={[
            styles.previewFrame,
            {
              width: frameWidth,
              height: frameHeight,
              borderRadius: RADIUS.lg,
              borderColor: glass.specularEdge,
              backgroundColor: isDark
                ? "rgba(12, 15, 22, 0.92)"
                : "rgba(15, 23, 42, 0.88)",
            },
          ]}
        >
          <Image
            source={{ uri: currentUri }}
            style={styles.previewFullImage}
            resizeMode="contain"
            accessibilityLabel={`Attached photo ${safeIndex + 1} of ${uris.length}`}
          />
        </Pressable>

        {uris.length > 1 ? (
          <View style={styles.previewNavRow}>
            <TouchableOpacity
              onPress={() => onChangeIndex(Math.max(0, safeIndex - 1))}
              disabled={safeIndex <= 0}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Previous photo"
              style={[
                styles.previewNavBtn,
                {
                  backgroundColor: isDark
                    ? "rgba(22, 26, 36, 0.82)"
                    : "rgba(255, 255, 255, 0.90)",
                  borderColor: glass.specularEdge,
                  opacity: safeIndex <= 0 ? 0.4 : 1,
                },
              ]}
            >
              <Ionicons name="chevron-back" size={20} color={colors.onSurface} />
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() =>
                onChangeIndex(Math.min(uris.length - 1, safeIndex + 1))
              }
              disabled={safeIndex >= uris.length - 1}
              activeOpacity={0.8}
              accessibilityRole="button"
              accessibilityLabel="Next photo"
              style={[
                styles.previewNavBtn,
                {
                  backgroundColor: isDark
                    ? "rgba(22, 26, 36, 0.82)"
                    : "rgba(255, 255, 255, 0.90)",
                  borderColor: glass.specularEdge,
                  opacity: safeIndex >= uris.length - 1 ? 0.4 : 1,
                },
              ]}
            >
              <Ionicons
                name="chevron-forward"
                size={20}
                color={colors.onSurface}
              />
            </TouchableOpacity>
          </View>
        ) : null}
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.22)",
  },
  menuAnchorWrap: {
    position: "absolute",
    elevation: 12,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.26,
    shadowRadius: 20,
  },
  menuGlassCard: {
    borderRadius: RADIUS.lg,
    overflow: "hidden",
  },
  menuGlassInner: {
    paddingVertical: 6,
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
    paddingHorizontal: SPACING.sm,
  },
  sheetContainer: {
    width: "100%",
  },
  sheetCard: {
    borderRadius: RADIUS.lg,
    overflow: "hidden",
  },
  sheetCardContent: {
    paddingHorizontal: SPACING.md,
    paddingTop: 18,
    paddingBottom: 12,
    gap: 10,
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
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 2,
  },
  sheetCancelText: {
    fontSize: 15,
    fontWeight: "600",
  },
  previewBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.78)",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: SPACING.md,
  },
  previewTopBar: {
    width: "100%",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  previewCounterPill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
  },
  previewCounterText: {
    fontSize: 13,
    fontWeight: "700",
  },
  previewCloseBtn: {
    width: 40,
    height: 40,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  previewFrame: {
    borderWidth: 1,
    overflow: "hidden",
    padding: SPACING.sm,
    alignItems: "center",
    justifyContent: "center",
  },
  previewFullImage: {
    width: "100%",
    height: "100%",
    borderRadius: concentricRadius(RADIUS.lg, SPACING.sm),
  },
  previewNavRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  previewNavBtn: {
    width: 44,
    height: 44,
    borderRadius: RADIUS.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
});
