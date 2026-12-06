import React from "react";
import type { SharedValue } from "react-native-reanimated";
import type { LiveVoiceStatus } from "../services/aiLiveVoiceService";
import { AISmokeOrb, type OrbStatus } from "./AISmokeOrb";

interface MaterialYouFluidOrbProps {
  /** Diameter of the circular orb (or height when pillWidth is provided) */
  size: number;
  /** Optional width to render as a horizontal glowing pill (for compact bottom dock) */
  pillWidth?: number;
  status: LiveVoiceStatus | OrbStatus;
  isMuted?: boolean;
  micLevel?: number;
  outputAudioLevel?: SharedValue<number>;
  /** Show subtle unclipped outer ambient glow behind the orb */
  showOuterRipple?: boolean;
  /** Optional centered overlay content (e.g. Play icon when paused, ActivityIndicator) */
  children?: React.ReactNode;
}

/**
 * Financy Live Voice Orb powered by `@shopify/react-native-skia` SkSL 5-octave FBM
 * double-domain-warped smoke shader with smooth status saturation/speed transitions,
 * zero white specular glass shines, and unclipped GPU ambient glow.
 */
export const MaterialYouFluidOrb: React.FC<MaterialYouFluidOrbProps> = ({
  size,
  pillWidth,
  status,
  isMuted = false,
  micLevel = 0,
  outputAudioLevel,
  showOuterRipple = false,
  children,
}) => {
  return (
    <AISmokeOrb
      size={size}
      pillWidth={pillWidth}
      status={status}
      isMuted={isMuted}
      micLevel={micLevel}
      outputAudioLevel={outputAudioLevel}
      showAmbientGlow={showOuterRipple || !pillWidth}
    >
      {children}
    </AISmokeOrb>
  );
};
