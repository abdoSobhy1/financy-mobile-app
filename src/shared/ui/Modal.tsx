import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Modal as RNModal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { Ionicons } from "@expo/vector-icons";
import {
  Gesture,
  GestureDetector,
  GestureHandlerRootView,
  ScrollView as GHScrollView,
} from "react-native-gesture-handler";
import Animated, {
  Easing,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useAppTheme } from "../theme/ThemeProvider";
import { triggerHaptic } from "../utils/haptics";
import { ToastOverlay } from "./ToastProvider";

export interface ModalProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  /** Optional custom header rendered inside the top swipe-to-dismiss handle zone */
  header?: React.ReactNode;
  /** Optional pinned footer rendered below the modal body */
  footer?: React.ReactNode;
  animationType?: "slide" | "fade" | "none";
  presentationStyle?: "fullScreen" | "pageSheet" | "formSheet" | "overFullScreen";
  showCloseButton?: boolean;
  /** Show top drag handle pill (default true) */
  showHandle?: boolean;
  /** Allow dismissing via backdrop tap, swipe-down, or back button (default true) */
  dismissible?: boolean;
  /** Allow swiping down from anywhere on the sheet (great for compact non-scrolling modals) */
  dragAnywhere?: boolean;
  /** Size sheet naturally to fit its content instead of forcing a flex body */
  autoHeight?: boolean;
  scrollable?: boolean;
  scrollContentStyle?: StyleProp<ViewStyle>;
  keyboardAvoiding?: boolean;
  sheetStyle?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
}

const SLIDE_IN_MS = 260;
const SLIDE_OUT_MS = 200;

const Modal: React.FC<ModalProps> = ({
  visible,
  onClose,
  title,
  children,
  header,
  footer,
  showCloseButton = true,
  showHandle = true,
  dismissible = true,
  dragAnywhere = false,
  autoHeight = false,
  scrollable = false,
  scrollContentStyle,
  keyboardAvoiding = true,
  sheetStyle,
  contentStyle,
}) => {
  const { colors, glass, isDark, typography, radius, spacing } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();

  const [mounted, setMounted] = useState(visible);
  const isClosingRef = useRef(false);
  const prevVisibleRef = useRef(false);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const windowHeightRef = useRef(windowHeight);
  windowHeightRef.current = windowHeight;

  const sheetHeight = useSharedValue(420);
  const scrollOffsetY = useSharedValue(0);
  const isDragging = useSharedValue(0);
  const translateY = useSharedValue(windowHeight);
  const backdropOpacity = useSharedValue(0);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  const animateOpen = useCallback(() => {
    clearCloseTimer();
    isClosingRef.current = false;
    isDragging.value = 0;
    scrollOffsetY.value = 0;
    translateY.value = windowHeightRef.current;
    backdropOpacity.value = 0;

    requestAnimationFrame(() => {
      backdropOpacity.value = withTiming(1, {
        duration: 210,
        easing: Easing.out(Easing.quad),
      });
      translateY.value = withTiming(0, {
        duration: SLIDE_IN_MS,
        easing: Easing.out(Easing.cubic),
      });
    });
  }, [clearCloseTimer, isDragging, scrollOffsetY, translateY, backdropOpacity]);

  const animateDismiss = useCallback(
    (notifyParent: boolean) => {
      if (isClosingRef.current) return;
      isClosingRef.current = true;
      clearCloseTimer();

      const targetY = Math.max(sheetHeight.value + 60, windowHeightRef.current * 0.7);
      backdropOpacity.value = withTiming(0, {
        duration: SLIDE_OUT_MS,
        easing: Easing.in(Easing.quad),
      });
      translateY.value = withTiming(targetY, {
        duration: SLIDE_OUT_MS,
        easing: Easing.in(Easing.cubic),
      });

      // Deterministic JS timer avoids Reanimated worklet callback drops on Android Modal windows
      closeTimerRef.current = setTimeout(() => {
        closeTimerRef.current = null;
        isClosingRef.current = false;
        prevVisibleRef.current = false;
        setMounted(false);
        if (notifyParent) {
          onCloseRef.current();
        }
      }, SLIDE_OUT_MS + 16);
    },
    [clearCloseTimer, sheetHeight, backdropOpacity, translateY],
  );

  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;

    if (visible && !wasVisible) {
      setMounted(true);
      animateOpen();
    } else if (!visible && wasVisible && !isClosingRef.current) {
      animateDismiss(false);
    }
  }, [visible, animateOpen, animateDismiss]);

  const handleRequestDismiss = useCallback(() => {
    if (!dismissible) return;
    triggerHaptic("tick");
    animateDismiss(true);
  }, [dismissible, animateDismiss]);

  const headerPanGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(dismissible)
        .activeOffsetY(6)
        .onBegin(() => {
          isDragging.value = 1;
        })
        .onUpdate((e) => {
          translateY.value = Math.max(0, e.translationY);
        })
        .onEnd((e) => {
          const threshold = Math.min(sheetHeight.value * 0.22, 100);
          if (e.translationY > threshold || e.velocityY > 600) {
            runOnJS(handleRequestDismiss)();
          } else {
            isDragging.value = 0;
            translateY.value = withTiming(0, {
              duration: 180,
              easing: Easing.out(Easing.cubic),
            });
          }
        })
        .onFinalize((_, success) => {
          if (!success) {
            isDragging.value = 0;
          }
        }),
    [dismissible, sheetHeight, isDragging, translateY, handleRequestDismiss],
  );

  // Scroll-coordinated pull-down gesture so swiping down from the top of a scrollable body also dismisses
  const nativeScrollGesture = useMemo(() => Gesture.Native(), []);

  const bodyScrollPanGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(dismissible && scrollable && !dragAnywhere)
        .activeOffsetY(10)
        .failOffsetX([-12, 12])
        .simultaneousWithExternalGesture(nativeScrollGesture)
        .onUpdate((e) => {
          if (scrollOffsetY.value <= 2 && e.translationY > 0) {
            isDragging.value = 1;
            translateY.value = e.translationY;
          }
        })
        .onEnd((e) => {
          if (isDragging.value !== 1) return;
          const threshold = Math.min(sheetHeight.value * 0.22, 100);
          if (
            translateY.value > threshold ||
            (scrollOffsetY.value <= 2 && e.velocityY > 700 && translateY.value > 24)
          ) {
            runOnJS(handleRequestDismiss)();
          } else {
            isDragging.value = 0;
            translateY.value = withTiming(0, {
              duration: 180,
              easing: Easing.out(Easing.cubic),
            });
          }
        })
        .onFinalize((_, success) => {
          if (!success) {
            isDragging.value = 0;
          }
        }),
    [
      dismissible,
      scrollable,
      dragAnywhere,
      nativeScrollGesture,
      scrollOffsetY,
      sheetHeight,
      isDragging,
      translateY,
      handleRequestDismiss,
    ],
  );

  const backdropStyle = useAnimatedStyle(() => {
    const dragFade =
      isDragging.value === 1
        ? interpolate(
            translateY.value,
            [0, Math.max(sheetHeight.value, 240)],
            [1, 0],
            Extrapolation.CLAMP,
          )
        : 1;
    return {
      opacity: backdropOpacity.value * dragFade,
    };
  });

  const sheetAnimStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: translateY.value }],
  }));

  if (!mounted) return null;

  const flatSheetStyle = StyleSheet.flatten(sheetStyle);
  const hasExplicitHeight = flatSheetStyle?.height !== undefined;
  // Scrollable sheets without an explicit height (e.g. VoiceEntryEditorModal,
  // WalletEditorModal, AiSettingsModal) must NOT use flex:1 inside a minHeight:40%
  // container, otherwise Yoga collapses the ScrollView to ~130dp and hides fields.
  const useFlexBody = !autoHeight && (!scrollable || hasExplicitHeight);

  const topDragRegion = (
    <View>
      {showHandle && (
        <View style={styles.handleHitArea}>
          <View
            style={[
              styles.handle,
              { backgroundColor: colors.outline },
            ]}
          />
        </View>
      )}

      {header ? (
        header
      ) : title || showCloseButton ? (
        <View
          style={[
            styles.header,
            {
              borderBottomColor: colors.outlineVariant,
              paddingHorizontal: spacing.lg,
              paddingVertical: spacing.md,
            },
          ]}>
          {title && (
            <Text
              style={[
                typography.h3,
                { flex: 1, color: colors.onSurface, marginRight: spacing.md },
              ]}
              numberOfLines={1}>
              {title}
            </Text>
          )}

          {showCloseButton && dismissible && (
            <TouchableOpacity
              style={[
                styles.closeButton,
                {
                  backgroundColor: isDark ? "rgba(255, 255, 255, 0.10)" : "rgba(15, 23, 42, 0.06)",
                  borderColor: glass.specularEdge,
                },
              ]}
              onPress={handleRequestDismiss}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Ionicons
                name="close"
                size={17}
                color={colors.onSurface}
              />
            </TouchableOpacity>
          )}
        </View>
      ) : null}
    </View>
  );

  const bodyNode = scrollable ? (
    <GestureDetector gesture={bodyScrollPanGesture}>
      <View style={useFlexBody ? { flex: 1 } : { flexShrink: 1 }}>
        <GestureDetector gesture={nativeScrollGesture}>
          <GHScrollView
            style={useFlexBody ? { flex: 1 } : { flexGrow: 0, flexShrink: 1 }}
            contentContainerStyle={[
              useFlexBody
                ? { flexGrow: 1, paddingBottom: spacing.xl }
                : { paddingBottom: spacing.lg },
              scrollContentStyle,
            ]}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            nestedScrollEnabled
            bounces={false}
            scrollEventThrottle={16}
            onScroll={(e) => {
              scrollOffsetY.value = e.nativeEvent.contentOffset.y;
            }}>
            {children}
          </GHScrollView>
        </GestureDetector>
      </View>
    </GestureDetector>
  ) : (
    children
  );

  const sheetCard = (
    <Animated.View
      onLayout={(e) => {
        const h = e.nativeEvent.layout.height;
        if (h > 0) sheetHeight.value = h;
      }}
      style={[
        styles.modal,
        useFlexBody && styles.defaultFlexSheet,
        {
          maxHeight: Math.round(windowHeight * 0.88),
          backgroundColor: glass.modalSurface,
          borderTopLeftRadius: 34,
          borderTopRightRadius: 34,
          borderColor: glass.specularEdge,
          paddingBottom: Math.max(insets.bottom, spacing.md),
        },
        sheetStyle,
        sheetAnimStyle,
      ]}>
      <LinearGradient
        pointerEvents="none"
        colors={[
          isDark ? "rgba(255, 255, 255, 0.11)" : "rgba(255, 255, 255, 0.65)",
          "rgba(255, 255, 255, 0.0)",
        ]}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 0.22 }}
        style={StyleSheet.absoluteFill}
      />
      {dragAnywhere ? (
        topDragRegion
      ) : (
        <GestureDetector gesture={headerPanGesture}>{topDragRegion}</GestureDetector>
      )}

      <View
        style={[
          useFlexBody ? { flex: 1 } : scrollable ? { flexShrink: 1 } : undefined,
          !contentStyle && {
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.md,
            paddingBottom: spacing.md,
          },
          contentStyle,
        ]}>
        {bodyNode}
      </View>

      {footer}
    </Animated.View>
  );

  const wrappedSheet = dragAnywhere ? (
    <GestureDetector gesture={headerPanGesture}>{sheetCard}</GestureDetector>
  ) : (
    sheetCard
  );

  const overlayContent = (
    <View style={styles.root}>
      {/* Visual dimmed scrim */}
      <Animated.View
        pointerEvents="none"
        style={[styles.backdrop, backdropStyle]}
      />

      {/* Direct tap-to-dismiss area occupying all space above the sheet */}
      <Pressable
        style={styles.backdropTapArea}
        onPress={handleRequestDismiss}
        accessibilityLabel="Close modal"
      />

      {/* Bottom Sheet */}
      {wrappedSheet}
    </View>
  );

  return (
    <RNModal
      visible={mounted}
      transparent
      animationType="none"
      presentationStyle="overFullScreen"
      statusBarTranslucent
      onRequestClose={handleRequestDismiss}>
      <GestureHandlerRootView style={styles.gestureRoot}>
        {keyboardAvoiding ? (
          <KeyboardAvoidingView
            style={styles.gestureRoot}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
            keyboardVerticalOffset={0}>
            {overlayContent}
          </KeyboardAvoidingView>
        ) : (
          overlayContent
        )}
        <ToastOverlay visible={visible} priority={1} />
      </GestureHandlerRootView>
    </RNModal>
  );
};

const styles = StyleSheet.create({
  gestureRoot: {
    flex: 1,
  },
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0, 0, 0, 0.54)",
  },
  backdropTapArea: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  modal: {
    width: "100%",
    maxHeight: "88%",
    borderWidth: 1,
    borderBottomWidth: 0,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.22,
    shadowRadius: 14,
    elevation: 24,
  },
  defaultFlexSheet: {
    minHeight: "40%",
  },
  handleHitArea: {
    width: "100%",
    alignItems: "center",
    paddingTop: 10,
    paddingBottom: 6,
  },
  handle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    opacity: 0.65,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
  },
  closeButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },
});

export default Modal;
