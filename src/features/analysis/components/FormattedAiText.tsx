import React from "react";
import { StyleSheet, Text, TextStyle, View } from "react-native";
import {
  parseMarkdownBlocks,
  type InlineSegment,
} from "../model/markdownFormatter";

interface FormattedAiTextProps {
  text: string;
  color: string;
  accentColor?: string;
  codeBackgroundColor?: string;
  isRtl?: boolean;
  style?: TextStyle;
}

const FormattedAiTextInner: React.FC<FormattedAiTextProps> = ({
  text,
  color,
  accentColor,
  codeBackgroundColor,
  isRtl = false,
  style,
}) => {
  const blocks =
    typeof React.useMemo === "function"
      ? React.useMemo(() => parseMarkdownBlocks(text), [text])
      : parseMarkdownBlocks(text);
  const textAlign = isRtl ? "right" : "left";
  const writingDirection = isRtl ? "rtl" : "ltr";

  const renderSegments = (segments: InlineSegment[], isHeading = false) =>
    segments.map((seg, idx) => (
      <Text
        key={idx}
        style={[
          seg.bold || isHeading ? styles.bold : undefined,
          seg.italic ? styles.italic : undefined,
          seg.code
            ? {
                fontWeight: "700",
                color: accentColor || color,
                backgroundColor: codeBackgroundColor,
              }
            : undefined,
        ]}
      >
        {seg.text}
      </Text>
    ));

  if (blocks.length === 0) {
    return null;
  }

  return (
    <View style={styles.container}>
      {blocks.map((block, index) => {
        if (block.type === "heading") {
          return (
            <Text
              key={`b_${index}`}
              style={[
                styles.baseText,
                style,
                styles.headingText,
                { color, textAlign, writingDirection },
              ]}
            >
              {renderSegments(block.segments, true)}
            </Text>
          );
        }

        if (block.type === "bullet" || block.type === "numbered") {
          return (
            <View
              key={`b_${index}`}
              style={[
                styles.listRow,
                isRtl && styles.listRowRtl,
              ]}
            >
              <Text
                style={[
                  styles.listMarker,
                  { color: accentColor || color },
                ]}
              >
                {block.marker}
              </Text>
              <Text
                style={[
                  styles.baseText,
                  style,
                  styles.listText,
                  { color, textAlign, writingDirection },
                ]}
              >
                {renderSegments(block.segments)}
              </Text>
            </View>
          );
        }

        return (
          <Text
            key={`b_${index}`}
            style={[
              styles.baseText,
              style,
              { color, textAlign, writingDirection },
            ]}
          >
            {renderSegments(block.segments)}
          </Text>
        );
      })}
    </View>
  );
};

export const FormattedAiText: React.FC<FormattedAiTextProps> =
  typeof React.memo === "function"
    ? React.memo(FormattedAiTextInner)
    : FormattedAiTextInner;

const styles = StyleSheet.create({
  container: {
    gap: 6,
  },
  baseText: {
    fontSize: 15,
    lineHeight: 24,
  },
  headingText: {
    fontSize: 16,
    lineHeight: 24,
    fontWeight: "700",
    marginTop: 4,
  },
  bold: {
    fontWeight: "700",
  },
  italic: {
    fontStyle: "italic",
  },
  listRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  listRowRtl: {
    flexDirection: "row-reverse",
  },
  listMarker: {
    fontSize: 15,
    lineHeight: 24,
    fontWeight: "700",
    minWidth: 14,
    textAlign: "center",
  },
  listText: {
    flex: 1,
  },
});
