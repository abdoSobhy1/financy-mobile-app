import React from "react";
import {
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { formatRelativeTime } from "../../../shared/utils";
import type { AiChatSession } from "../services/aiChatService";

interface AiChatHistoryModalProps {
  visible: boolean;
  sessions: AiChatSession[];
  activeSessionId: string;
  onClose: () => void;
  onSelectSession: (sessionId: string) => void;
  onNewChat: () => void;
  onDeleteSession: (sessionId: string) => void;
  onClearAll: () => void;
}

function containsArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export const AiChatHistoryModal: React.FC<AiChatHistoryModalProps> = ({
  visible,
  sessions,
  activeSessionId,
  onClose,
  onSelectSession,
  onNewChat,
  onDeleteSession,
  onClearAll,
}) => {
  const { colors } = useAppTheme();
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <TouchableOpacity
          style={styles.backdropDismiss}
          activeOpacity={1}
          onPress={onClose}
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: colors.surface,
              borderColor: colors.outlineVariant,
              paddingBottom: Math.max(insets.bottom, 16),
            },
          ]}
        >
          <View
            style={[
              styles.handleBar,
              { backgroundColor: colors.outlineVariant },
            ]}
          />

          {/* Header */}
          <View style={styles.headerRow}>
            <View>
              <Text style={[styles.title, { color: colors.onBackground }]}>
                Chat History
              </Text>
              <Text
                style={[styles.subtitle, { color: colors.onSurfaceVariant }]}
              >
                {sessions.length}{" "}
                {sessions.length === 1 ? "conversation" : "conversations"} saved
              </Text>
            </View>

            <View style={styles.headerActions}>
              <TouchableOpacity
                onPress={() => {
                  onNewChat();
                  onClose();
                }}
                activeOpacity={0.8}
                style={[
                  styles.newChatBtn,
                  { backgroundColor: colors.primary },
                ]}
              >
                <Ionicons name="add" size={16} color={colors.onPrimary} />
                <Text
                  style={[styles.newChatText, { color: colors.onPrimary }]}
                >
                  New Chat
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                onPress={onClose}
                style={[
                  styles.closeBtn,
                  { backgroundColor: colors.surfaceVariant },
                ]}
              >
                <Ionicons name="close" size={18} color={colors.onSurface} />
              </TouchableOpacity>
            </View>
          </View>

          {/* Session List */}
          {sessions.length === 0 ? (
            <View style={styles.emptyBox}>
              <Ionicons
                name="chatbubbles-outline"
                size={34}
                color={colors.onSurfaceVariant}
              />
              <Text
                style={[styles.emptyTitle, { color: colors.onBackground }]}
              >
                No saved conversations yet
              </Text>
              <Text
                style={[
                  styles.emptySubtitle,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                Your conversations are saved automatically so you can revisit
                them anytime.
              </Text>
            </View>
          ) : (
            <FlatList
              data={sessions}
              keyExtractor={(item) => item.id}
              contentContainerStyle={styles.listContent}
              showsVerticalScrollIndicator={false}
              renderItem={({ item }) => {
                const isActive = item.id === activeSessionId;
                const isRtlTitle = containsArabic(item.title);
                const lastReply = item.messages[item.messages.length - 1]?.text || "";
                const previewClean = lastReply
                  .replace(/[*#`]/g, "")
                  .replace(/\s+/g, " ")
                  .trim();

                return (
                  <View
                    style={[
                      styles.sessionRow,
                      {
                        backgroundColor: isActive
                          ? colors.primaryContainer
                          : colors.background,
                        borderColor: isActive
                          ? colors.primary
                          : colors.outlineVariant,
                      },
                    ]}
                  >
                    <TouchableOpacity
                      style={styles.sessionMain}
                      activeOpacity={0.75}
                      onPress={() => {
                        onSelectSession(item.id);
                        onClose();
                      }}
                    >
                      <Text
                        style={[
                          styles.sessionTitle,
                          {
                            color: isActive
                              ? colors.onPrimaryContainer
                              : colors.onBackground,
                            textAlign: isRtlTitle ? "right" : "left",
                            writingDirection: isRtlTitle ? "rtl" : "ltr",
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {item.title}
                      </Text>

                      {previewClean ? (
                        <Text
                          style={[
                            styles.sessionPreview,
                            {
                              color: isActive
                                ? colors.onPrimaryContainer
                                : colors.onSurfaceVariant,
                              opacity: isActive ? 0.85 : 1,
                              textAlign: containsArabic(previewClean)
                                ? "right"
                                : "left",
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {previewClean}
                        </Text>
                      ) : null}

                      <View style={styles.sessionMetaRow}>
                        <Text
                          style={[
                            styles.sessionMeta,
                            {
                              color: isActive
                                ? colors.onPrimaryContainer
                                : colors.onSurfaceVariant,
                            },
                          ]}
                        >
                          {item.periodFilter} • {item.messages.length} msgs •{" "}
                          {formatRelativeTime(item.updatedAt)}
                        </Text>
                      </View>
                    </TouchableOpacity>

                    <TouchableOpacity
                      onPress={() => onDeleteSession(item.id)}
                      accessibilityLabel="Delete conversation"
                      style={[
                        styles.deleteBtn,
                        {
                          backgroundColor: isActive
                            ? colors.surface
                            : colors.surfaceVariant,
                        },
                      ]}
                    >
                      <Ionicons
                        name="trash-outline"
                        size={16}
                        color={colors.error}
                      />
                    </TouchableOpacity>
                  </View>
                );
              }}
            />
          )}

          {/* Footer Clear All */}
          {sessions.length > 0 ? (
            <TouchableOpacity
              onPress={onClearAll}
              activeOpacity={0.8}
              style={[
                styles.clearAllBtn,
                { borderColor: colors.outlineVariant },
              ]}
            >
              <Ionicons name="trash-outline" size={16} color={colors.error} />
              <Text style={[styles.clearAllText, { color: colors.error }]}>
                Delete All Conversations
              </Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.52)",
    justifyContent: "flex-end",
  },
  backdropDismiss: {
    flex: 1,
  },
  sheet: {
    maxHeight: "78%",
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderTopWidth: 1,
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  handleBar: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 14,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  title: {
    fontSize: 20,
    fontWeight: "800",
  },
  subtitle: {
    fontSize: 12.5,
    marginTop: 2,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  newChatBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
  },
  newChatText: {
    fontSize: 13,
    fontWeight: "700",
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  listContent: {
    gap: 10,
    paddingBottom: 14,
  },
  sessionRow: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  sessionMain: {
    flex: 1,
    gap: 4,
  },
  sessionTitle: {
    fontSize: 15,
    fontWeight: "700",
  },
  sessionPreview: {
    fontSize: 13,
  },
  sessionMetaRow: {
    flexDirection: "row",
    alignItems: "center",
    marginTop: 2,
  },
  sessionMeta: {
    fontSize: 11.5,
    opacity: 0.85,
  },
  deleteBtn: {
    width: 34,
    height: 34,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 38,
    paddingHorizontal: 20,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: "700",
    marginTop: 4,
  },
  emptySubtitle: {
    fontSize: 13.5,
    textAlign: "center",
    lineHeight: 20,
  },
  clearAllBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: 1,
    marginTop: 4,
  },
  clearAllText: {
    fontSize: 13.5,
    fontWeight: "700",
  },
});
