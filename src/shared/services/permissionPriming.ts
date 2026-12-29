import { AlertService } from "./AlertService";

/**
 * In-app explanation shown before the OS permission prompt, so the user
 * understands why Financy is asking before Android asks.
 * Resolves true only when the user taps Continue.
 */
export function confirmPermissionPriming(input: {
  title: string;
  message: string;
}): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const settle = (value: boolean) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    AlertService.alert(input.title, input.message, [
      { text: "Not now", style: "cancel", onPress: () => settle(false) },
      { text: "Continue", onPress: () => settle(true) },
    ]);
  });
}

export const SMS_PERMISSION_PRIMING = {
  title: "Detect bank SMS automatically?",
  message:
    "Financy can read bank and InstaPay SMS on this device to pre-fill transactions for your review. Messages are parsed locally and are not uploaded. Android will ask for SMS permission next.",
};

export const NOTIFICATION_PERMISSION_PRIMING = {
  title: "Allow smart nudges?",
  message:
    "Financy sends a few local reminders a day to help you log cash before you forget. They are scheduled on this device, use your own numbers, and you can pause them anytime. Android will ask for notification permission next.",
};

export const CAMERA_PERMISSION_PRIMING = {
  title: "Use camera to attach a photo?",
  message:
    "Financy uses the camera only when you take a photo to send in AI chat. Metadata including location is stripped before upload, and the photo is sent only when you press Send.",
};

export const GALLERY_PERMISSION_PRIMING = {
  title: "Access photos to attach an image?",
  message:
    "Financy accesses only the photo you select to attach to AI chat. Location and camera metadata are removed before upload, and nothing leaves your device until you press Send.",
};
