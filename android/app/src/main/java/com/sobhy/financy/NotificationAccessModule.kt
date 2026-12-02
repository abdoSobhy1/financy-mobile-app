package com.sobhy.financy

import android.content.ComponentName
import android.content.Intent
import android.provider.Settings
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager

class NotificationAccessModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "NotificationAccessModule"

  @ReactMethod
  fun isNotificationAccessEnabled(promise: Promise) {
    try {
      val enabledListeners = Settings.Secure.getString(
        reactContext.contentResolver,
        "enabled_notification_listeners"
      ) ?: ""
      val componentName = ComponentName(
        reactContext,
        BankNotificationListenerService::class.java
      )
      val flat = componentName.flattenToString()
      val shortFlat = componentName.flattenToShortString()
      val isEnabled = enabledListeners.split(":").any { entry ->
        val trimmed = entry.trim()
        trimmed.equals(flat, ignoreCase = true) ||
          trimmed.equals(shortFlat, ignoreCase = true) ||
          trimmed.startsWith("${reactContext.packageName}/", ignoreCase = true)
      }
      promise.resolve(isEnabled)
    } catch (e: Exception) {
      promise.resolve(false)
    }
  }

  @ReactMethod
  fun openNotificationAccessSettings(promise: Promise) {
    try {
      val intent = Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      reactContext.startActivity(intent)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_OPEN_NOTIF_SETTINGS", e)
    }
  }
}

class NotificationAccessPackage : ReactPackage {
  @Suppress("OVERRIDE_DEPRECATION")
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(NotificationAccessModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
