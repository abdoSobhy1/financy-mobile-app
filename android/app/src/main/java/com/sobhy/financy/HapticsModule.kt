package com.sobhy.financy

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.HapticFeedbackConstants
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager

class HapticsModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "HapticsModule"

  @ReactMethod
  fun trigger(style: String?) {
    val kind = style ?: "key"
    val activity = reactContext.currentActivity

    if (activity != null) {
      activity.runOnUiThread {
        try {
          val decorView = activity.window?.decorView
          val constant = when (kind) {
            "tick" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
              HapticFeedbackConstants.TEXT_HANDLE_MOVE
            } else {
              HapticFeedbackConstants.CLOCK_TICK
            }
            "medium" -> HapticFeedbackConstants.CONTEXT_CLICK
            "confirm" -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
              HapticFeedbackConstants.CONFIRM
            } else {
              HapticFeedbackConstants.CONTEXT_CLICK
            }
            else -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O_MR1) {
              HapticFeedbackConstants.KEYBOARD_PRESS
            } else {
              HapticFeedbackConstants.KEYBOARD_TAP
            }
          }

          @Suppress("DEPRECATION")
          val flags = HapticFeedbackConstants.FLAG_IGNORE_VIEW_SETTING
          val performed = decorView?.performHapticFeedback(constant, flags) == true
          if (!performed) {
            fallbackVibrate(kind)
          }
        } catch (_: Exception) {
          fallbackVibrate(kind)
        }
      }
      return
    }

    fallbackVibrate(kind)
  }

  private fun fallbackVibrate(kind: String) {
    try {
      val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        val vm = reactContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
        vm?.defaultVibrator
      } else {
        @Suppress("DEPRECATION")
        reactContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
      } ?: return

      if (!vibrator.hasVibrator()) return

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val effectId = when (kind) {
          "tick" -> VibrationEffect.EFFECT_TICK
          "medium", "confirm" -> VibrationEffect.EFFECT_CLICK
          else -> VibrationEffect.EFFECT_TICK
        }
        vibrator.vibrate(VibrationEffect.createPredefined(effectId))
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val ms = when (kind) {
          "tick" -> 8L
          "medium", "confirm" -> 16L
          else -> 10L
        }
        vibrator.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE))
      } else {
        @Suppress("DEPRECATION")
        vibrator.vibrate(10L)
      }
    } catch (_: Exception) {
      // Ignore haptics errors on unsupported devices
    }
  }
}

class HapticsPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(HapticsModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
