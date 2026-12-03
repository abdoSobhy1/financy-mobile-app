package com.sobhy.financy

import android.content.Context
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager

class HapticsModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "HapticsModule"

  private fun getVibrator(): Vibrator? {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val vm = reactContext.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
      vm?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      reactContext.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    }
  }

  /**
   * Drives the hardware linear haptic motor directly via VibratorManager /
   * VibrationEffect primitives (PRIMITIVE_TICK, PRIMITIVE_LOW_TICK, PRIMITIVE_CLICK)
   * using default vibration usage so crisp in-app haptics still work reliably even
   * when system-wide touch interaction haptics are disabled on Samsung/Android.
   */
  @ReactMethod
  fun trigger(style: String?) {
    val kind = style ?: "key"
    try {
      val vibrator = getVibrator() ?: return
      if (!vibrator.hasVibrator()) return

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val (primitiveId, scale) = when (kind) {
          "tick" -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
              vibrator.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_LOW_TICK)
            ) {
              VibrationEffect.Composition.PRIMITIVE_LOW_TICK to 0.65f
            } else {
              VibrationEffect.Composition.PRIMITIVE_TICK to 0.50f
            }
          }
          "medium" -> VibrationEffect.Composition.PRIMITIVE_CLICK to 0.72f
          "confirm" -> VibrationEffect.Composition.PRIMITIVE_CLICK to 0.88f
          else -> VibrationEffect.Composition.PRIMITIVE_TICK to 0.60f
        }

        if (vibrator.areAllPrimitivesSupported(primitiveId)) {
          val effect = VibrationEffect.startComposition()
            .addPrimitive(primitiveId, scale)
            .compose()
          vibrator.vibrate(effect)
          return
        }
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        val effectId = when (kind) {
          "tick", "key" -> VibrationEffect.EFFECT_TICK
          "medium", "confirm" -> VibrationEffect.EFFECT_CLICK
          else -> VibrationEffect.EFFECT_TICK
        }
        vibrator.vibrate(VibrationEffect.createPredefined(effectId))
        return
      }

      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val (ms, amp) = when (kind) {
          "tick" -> 8L to 120
          "key" -> 10L to 150
          "medium" -> 14L to 190
          "confirm" -> 18L to 220
          else -> 10L to 150
        }
        vibrator.vibrate(VibrationEffect.createOneShot(ms, amp))
      } else {
        @Suppress("DEPRECATION")
        vibrator.vibrate(12L)
      }
    } catch (_: Exception) {
      // Ignore haptics errors on unsupported devices
    }
  }
}

class HapticsPackage : ReactPackage {
  @Suppress("DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(HapticsModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
