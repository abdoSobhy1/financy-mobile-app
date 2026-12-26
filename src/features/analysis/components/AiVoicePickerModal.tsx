import React, { useMemo, useState } from "react";
import {
  ActivityIndicator,
  SectionList,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useAppTheme } from "../../../shared/theme/ThemeProvider";
import { Modal, FilterChips } from "../../../shared/ui";
import type { AiAnalysisLanguage } from "../services/aiAnalysisService";
import type { AiVoiceOption } from "../services/aiVoiceService";

interface AiVoicePickerModalProps {
  visible: boolean;
  voiceOptions: AiVoiceOption[];
  selectedVoiceName: string;
  previewingVoiceName: string | null;
  cachedSampleKeys: string[];
  onSelectVoice: (voiceName: string, sampleLanguage: AiAnalysisLanguage) => void;
  onClose: () => void;
}

export const AiVoicePickerModal: React.FC<AiVoicePickerModalProps> = ({
  visible,
  voiceOptions,
  selectedVoiceName,
  previewingVoiceName,
  cachedSampleKeys,
  onSelectVoice,
  onClose,
}) => {
  const { colors, glass, isDark } = useAppTheme();
  const [sampleLang, setSampleLang] = useState<AiAnalysisLanguage>("ar");

  const cachedSet = useMemo(
    () => new Set(cachedSampleKeys),
    [cachedSampleKeys],
  );

  const femaleVoices = useMemo(
    () => voiceOptions.filter((v) => v.gender === "F"),
    [voiceOptions],
  );
  const maleVoices = useMemo(
    () => voiceOptions.filter((v) => v.gender === "M"),
    [voiceOptions],
  );

  const renderVoiceCard = (voice: AiVoiceOption) => {
    const isSelected = voice.name === selectedVoiceName;
    const isPreviewing = voice.name === previewingVoiceName;
    const isCached = cachedSet.has(
      `${voice.name.toLowerCase()}:${sampleLang}`,
    );

    return (
      <TouchableOpacity
        key={voice.name}
        onPress={() => onSelectVoice(voice.name, sampleLang)}
        activeOpacity={0.78}
        style={[
          styles.voiceCard,
          {
            backgroundColor: isSelected
              ? colors.primaryContainer
              : glass.contentSurface,
            borderColor: isSelected ? colors.primary : glass.contentBorder,
          },
        ]}
      >
        <View
          style={[
            styles.playBadge,
            {
              backgroundColor: isSelected
                ? colors.primary
                : colors.surface,
            },
          ]}
        >
          {isPreviewing ? (
            <ActivityIndicator
              size={14}
              color={isSelected ? colors.onPrimary : colors.primary}
            />
          ) : (
            <Ionicons
              name={isSelected ? "volume-high" : isCached ? "play" : "play-outline"}
              size={15}
              color={isSelected ? colors.onPrimary : colors.primary}
            />
          )}
        </View>

        <View style={styles.voiceInfo}>
          <View style={styles.voiceNameRow}>
            <Text
              style={[
                styles.voiceName,
                {
                  color: isSelected
                    ? colors.onPrimaryContainer
                    : colors.onBackground,
                },
              ]}
            >
              {voice.label}
            </Text>
            {isSelected ? (
              <View
                style={[
                  styles.activePill,
                  { backgroundColor: colors.primary },
                ]}
              >
                <Text
                  style={[styles.activePillText, { color: colors.onPrimary }]}
                >
                  Active
                </Text>
              </View>
            ) : null}
          </View>
          <Text
            style={[
              styles.voiceStyle,
              {
                color: isSelected
                  ? colors.onPrimaryContainer
                  : colors.onSurfaceVariant,
              },
            ]}
          >
            {voice.style}
          </Text>
        </View>

        <View style={styles.rightMeta}>
          {isPreviewing ? (
            <Text style={[styles.metaLabel, { color: colors.primary }]}>
              Stop
            </Text>
          ) : isCached ? (
            <Ionicons
              name="checkmark-circle"
              size={16}
              color={
                isSelected ? colors.onPrimaryContainer : colors.primary
              }
            />
          ) : (
            <Ionicons
              name="cloud-download-outline"
              size={16}
              color={
                isSelected
                  ? colors.onPrimaryContainer
                  : colors.onSurfaceVariant
              }
            />
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <Modal
      visible={visible}
      onClose={onClose}
      autoHeight
      keyboardAvoiding={false}
      showCloseButton={false}
      sheetStyle={{ maxHeight: "78%" }}
      contentStyle={{ paddingHorizontal: 18, paddingTop: 4, paddingBottom: 8 }}
    >
          <View style={styles.headerRow}>
            <View style={styles.headerTextWrap}>
              <Text style={[styles.title, { color: colors.onBackground }]}>
                AI Voice
              </Text>
              <Text
                style={[styles.subtitle, { color: colors.onSurfaceVariant }]}
              >
                Arabic & English · Tap any voice to preview
              </Text>
            </View>

            <TouchableOpacity
              onPress={onClose}
              style={[
                styles.closeBtn,
                {
                  backgroundColor: isDark ? "rgba(255,255,255,0.10)" : "rgba(15,23,42,0.06)",
                  borderColor: glass.specularEdge,
                  borderWidth: 1,
                },
              ]}
              activeOpacity={0.75}
            >
              <Ionicons name="close" size={17} color={colors.onSurface} />
            </TouchableOpacity>
          </View>

          {/* Preview sample accent toggle — Apple Liquid Glass segmented control */}
          <View style={styles.sampleLangRow}>
            <Text
              style={[
                styles.sampleLangLabel,
                { color: colors.onSurfaceVariant },
              ]}
            >
              Sample accent
            </Text>
            <View style={{ width: 158 }}>
              <FilterChips
                variant="segmented"
                options={["مصري", "English"]}
                selected={sampleLang === "ar" ? "مصري" : "English"}
                onSelect={(opt) => setSampleLang(opt === "مصري" ? "ar" : "en")}
              />
            </View>
          </View>

          <SectionList
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
            stickySectionHeadersEnabled={false}
            sections={[
              ...(femaleVoices.length > 0
                ? [{ title: "Female voices", data: femaleVoices }]
                : []),
              ...(maleVoices.length > 0
                ? [{ title: "Male voices", data: maleVoices }]
                : []),
            ]}
            keyExtractor={(item) => item.name}
            renderSectionHeader={({ section }) => (
              <Text
                style={[
                  styles.groupLabel,
                  { color: colors.onSurfaceVariant },
                ]}
              >
                {section.title}
              </Text>
            )}
            renderItem={({ item }) => renderVoiceCard(item)}
            ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          />
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.58)",
    justifyContent: "flex-end",
  },
  backdropTap: {
    flex: 1,
  },
  sheet: {
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    borderWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: 0,
    paddingHorizontal: 18,
    paddingTop: 10,
    maxHeight: "78%",
  },
  dragHandle: {
    width: 38,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    marginBottom: 14,
    opacity: 0.65,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  headerTextWrap: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 19,
    fontWeight: "700",
  },
  subtitle: {
    fontSize: 12.5,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  sampleLangRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 14,
  },
  sampleLangLabel: {
    fontSize: 12.5,
    fontWeight: "600",
  },
  sampleToggle: {
    flexDirection: "row",
    borderRadius: 999,
    borderWidth: 1,
    padding: 2,
  },
  sampleToggleBtn: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 999,
  },
  sampleToggleText: {
    fontSize: 12,
    fontWeight: "700",
  },
  scroll: {
    flexGrow: 0,
  },
  scrollContent: {
    gap: 14,
    paddingBottom: 8,
  },
  group: {
    gap: 8,
  },
  groupLabel: {
    fontSize: 13,
    fontWeight: "600",
    paddingStart: 4,
    marginTop: 6,
    marginBottom: 8,
  },
  voiceCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 16,
    borderWidth: 1,
  },
  playBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  voiceInfo: {
    flex: 1,
    gap: 2,
  },
  voiceNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  voiceName: {
    fontSize: 15,
    fontWeight: "700",
  },
  activePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  activePillText: {
    fontSize: 10,
    fontWeight: "700",
  },
  voiceStyle: {
    fontSize: 12.5,
    opacity: 0.85,
  },
  rightMeta: {
    alignItems: "center",
    justifyContent: "center",
    minWidth: 28,
  },
  metaLabel: {
    fontSize: 11.5,
    fontWeight: "700",
  },
});
