import React, { useState } from "react";
import {
  ActivityIndicator,
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";

interface VoiceNotePlayerProps {
  /** Whether this voice player is rendered inside the user's bubble (inverted primary colors) */
  variant: "user" | "assistant";
  /** True while the saved audio file is currently playing */
  isPlaying: boolean;
  /** True while progressive streaming audio is still synthesizing/playing */
  isStreamingAudio?: boolean;
  /** True while audio is being synthesized before playback starts */
  isLoadingAudio?: boolean;
  /** True once a seekable local audio file is available */
  hasAudioFile: boolean;
  /** Current playback position in ms */
  positionMs: number;
  /** Total duration in ms */
  durationMs: number;
  primaryColor: string;
  onPrimaryColor: string;
  surfaceColor: string;
  onSurfaceColor: string;
  mutedColor: string;
  trackBgColor: string;
  onTogglePlay: () => void;
  onSeekToMs: (ms: number) => void;
  onSkipByMs: (deltaMs: number) => void;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

const WAVE_BARS = [
  0.35, 0.7, 0.5, 0.9, 0.6, 0.4, 0.85, 0.55, 0.95, 0.45,
  0.75, 0.6, 0.8, 0.4, 0.9, 0.55, 0.7, 0.35, 0.85, 0.5,
  0.65, 0.9, 0.45, 0.6,
];

export const VoiceNotePlayer: React.FC<VoiceNotePlayerProps> = ({
  variant,
  isPlaying,
  isStreamingAudio = false,
  isLoadingAudio = false,
  hasAudioFile,
  positionMs,
  durationMs,
  primaryColor,
  onPrimaryColor,
  surfaceColor,
  onSurfaceColor,
  mutedColor,
  trackBgColor,
  onTogglePlay,
  onSeekToMs,
  onSkipByMs,
}) => {
  const [barWidth, setBarWidth] = useState(0);

  const isUser = variant === "user";
  const fgColor = isUser ? onPrimaryColor : onSurfaceColor;
  const subColor = isUser ? onPrimaryColor : mutedColor;
  const activeFillColor = isUser ? onPrimaryColor : primaryColor;
  const inactiveBarColor = isUser ? "rgba(255,255,255,0.32)" : trackBgColor;
  const playBtnBg = isUser ? "rgba(255,255,255,0.22)" : primaryColor;
  const playBtnIcon = isUser ? onPrimaryColor : onPrimaryColor;
  const skipBg = isUser ? "rgba(255,255,255,0.16)" : surfaceColor;

  const progress =
    durationMs > 0 ? Math.min(1, Math.max(0, positionMs / durationMs)) : 0;

  const handleLayout = (e: LayoutChangeEvent) => {
    setBarWidth(e.nativeEvent.layout.width);
  };

  const handleScrub = (locationX: number) => {
    if (!hasAudioFile || barWidth <= 0 || durationMs <= 0) return;
    const ratio = Math.min(1, Math.max(0, locationX / barWidth));
    onSeekToMs(Math.round(ratio * durationMs));
  };

  return (
    <View style={styles.container}>
      <View style={styles.mainRow}>
        {/* Play / Pause / Stop Button */}
        <TouchableOpacity
          onPress={onTogglePlay}
          activeOpacity={0.8}
          accessibilityLabel={isPlaying || isStreamingAudio ? "Pause voice note" : "Play voice note"}
          style={[styles.playBtn, { backgroundColor: playBtnBg }]}
        >
          {isLoadingAudio ? (
            <ActivityIndicator size="small" color={playBtnIcon} />
          ) : (
            <Ionicons
              name={isPlaying || isStreamingAudio ? "pause" : "play"}
              size={18}
              color={playBtnIcon}
              style={!(isPlaying || isStreamingAudio) ? { marginLeft: 2 } : undefined}
            />
          )}
        </TouchableOpacity>

        {/* Interactive Waveform / Seekable Scrubber */}
        <View style={styles.scrubberColumn}>
          <Pressable
            onLayout={handleLayout}
            onPress={(e) => handleScrub(e.nativeEvent.locationX)}
            style={styles.waveformTouch}
          >
            <View style={styles.waveformRow}>
              {WAVE_BARS.map((heightRatio, idx) => {
                const barProgress = (idx + 0.5) / WAVE_BARS.length;
                const isFilled = isStreamingAudio
                  ? idx % 3 === 0
                  : barProgress <= progress;
                return (
                  <View
                    key={idx}
                    style={[
                      styles.waveBar,
                      {
                        height: Math.max(5, Math.round(heightRatio * 22)),
                        backgroundColor: isFilled
                          ? activeFillColor
                          : inactiveBarColor,
                      },
                    ]}
                  />
                );
              })}
            </View>
          </Pressable>

          {/* Timestamps & Seek -5s / +5s Controls */}
          <View style={styles.metaRow}>
            <Text style={[styles.timeText, { color: subColor, opacity: isUser ? 0.9 : 1 }]}>
              {isStreamingAudio
                ? "Streaming voice..."
                : isLoadingAudio
                  ? "Preparing voice..."
                  : `${formatDuration(positionMs)} / ${formatDuration(durationMs)}`}
            </Text>

            {hasAudioFile && !isStreamingAudio ? (
              <View style={styles.skipRow}>
                <TouchableOpacity
                  onPress={() => onSkipByMs(-5000)}
                  activeOpacity={0.7}
                  style={[styles.skipPill, { backgroundColor: skipBg }]}
                >
                  <Ionicons name="play-back" size={11} color={fgColor} />
                  <Text style={[styles.skipText, { color: fgColor }]}>5s</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => onSkipByMs(5000)}
                  activeOpacity={0.7}
                  style={[styles.skipPill, { backgroundColor: skipBg }]}
                >
                  <Text style={[styles.skipText, { color: fgColor }]}>5s</Text>
                  <Ionicons name="play-forward" size={11} color={fgColor} />
                </TouchableOpacity>
              </View>
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    width: "100%",
    minWidth: 215,
  },
  mainRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  playBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: "center",
    justifyContent: "center",
  },
  scrubberColumn: {
    flex: 1,
    gap: 5,
  },
  waveformTouch: {
    paddingVertical: 4,
    justifyContent: "center",
  },
  waveformRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 24,
    gap: 2,
  },
  waveBar: {
    flex: 1,
    borderRadius: 2,
    maxWidth: 4,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  timeText: {
    fontSize: 11.5,
    fontWeight: "600",
  },
  skipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  skipPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 999,
  },
  skipText: {
    fontSize: 10.5,
    fontWeight: "700",
  },
});
