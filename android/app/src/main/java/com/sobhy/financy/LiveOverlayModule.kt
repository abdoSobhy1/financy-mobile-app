package com.sobhy.financy

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.ContextCompat
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager

class LiveOverlayModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "LiveOverlayModule"

  @ReactMethod
  fun canDrawOverlays(promise: Promise) {
    try {
      val allowed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        Settings.canDrawOverlays(reactContext)
      } else {
        true
      }
      promise.resolve(allowed)
    } catch (_: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun requestOverlayPermission(promise: Promise) {
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        val intent = Intent(
          Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
          Uri.parse("package:${reactContext.packageName}")
        ).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        reactContext.startActivity(intent)
      }
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_OVERLAY_SETTINGS", e)
    }
  }

  private fun dispatchServiceAction(
    action: String,
    status: String? = null,
    isMuted: Boolean? = null,
    level: Double? = null,
    pendingCount: Int? = null,
    startForegroundService: Boolean = false
  ) {
    try {
      val intent = Intent(reactContext, LiveVoiceOverlayService::class.java).apply {
        this.action = action
        status?.let { putExtra(LiveVoiceOverlayService.EXTRA_STATUS, it) }
        isMuted?.let { putExtra(LiveVoiceOverlayService.EXTRA_MUTED, it) }
        level?.let { putExtra(LiveVoiceOverlayService.EXTRA_LEVEL, it.toFloat()) }
        pendingCount?.let { putExtra(LiveVoiceOverlayService.EXTRA_PENDING_COUNT, it) }
      }
      if (startForegroundService) {
        ContextCompat.startForegroundService(reactContext, intent)
      } else {
        reactContext.startService(intent)
      }
    } catch (_: Exception) {
    }
  }

  @ReactMethod
  fun startForegroundSession(status: String, isMuted: Boolean, pendingCount: Int) {
    dispatchServiceAction(
      action = LiveVoiceOverlayService.ACTION_START_FOREGROUND,
      status = status,
      isMuted = isMuted,
      pendingCount = pendingCount,
      startForegroundService = true
    )
  }

  @ReactMethod
  fun showFloatingOverlay(status: String, isMuted: Boolean, level: Double, pendingCount: Int) {
    dispatchServiceAction(
      action = LiveVoiceOverlayService.ACTION_SHOW_OVERLAY,
      status = status,
      isMuted = isMuted,
      level = level,
      pendingCount = pendingCount,
      startForegroundService = true
    )
  }

  @ReactMethod
  fun updateFloatingOverlay(status: String, isMuted: Boolean, level: Double, pendingCount: Int) {
    dispatchServiceAction(
      action = LiveVoiceOverlayService.ACTION_UPDATE,
      status = status,
      isMuted = isMuted,
      level = level,
      pendingCount = pendingCount,
      startForegroundService = false
    )
  }

  @ReactMethod
  fun hideFloatingOverlay() {
    dispatchServiceAction(action = LiveVoiceOverlayService.ACTION_HIDE_OVERLAY)
  }

  @ReactMethod
  fun stopForegroundSession() {
    dispatchServiceAction(action = LiveVoiceOverlayService.ACTION_STOP_ALL)
  }
}

class LiveOverlayPackage : ReactPackage {
  @Suppress("OVERRIDE_DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(LiveOverlayModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
