import { useState } from "react";
import { useToast } from "../../../shared/ui/ToastProvider";
import {
  firebaseCleanup,
  CleanupReport,
} from "../../../infrastructure/firebase/firebaseCleanup";

/**
 * Read-only cloud diagnostics controller.
 * Destructive cleanup (quick/full) is intentionally NOT exposed until rewritten against the
 * nested { data: {...} } sync schema with a dry-run preview and a correct field allowlist.
 */
export function useFirebaseCleanupModal() {
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [lastReport, setLastReport] = useState<CleanupReport | null>(null);
  const { showSuccess, showError } = useToast();

  const analyzeFirebaseData = async () => {
    setIsAnalyzing(true);
    try {
      const report = await firebaseCleanup.analyzeFirebaseData();
      setLastReport(report);

      if (report.errors.length > 0) {
        showError(
          `Analysis completed with ${report.errors.length} errors. Check console for details.`,
        );
      } else {
        showSuccess("Cloud data analysis completed (no changes made).");
      }
    } catch (error) {
      console.error("Firebase analysis failed:", error);
      showError(
        `Analysis failed: ${error instanceof Error ? error.message : "Unknown error"}`,
      );
    } finally {
      setIsAnalyzing(false);
    }
  };

  return {
    isAnalyzing,
    isCleaning: false,
    lastReport,
    analyzeFirebaseData,
  };
}

export type FirebaseCleanupModalController = ReturnType<typeof useFirebaseCleanupModal>;
