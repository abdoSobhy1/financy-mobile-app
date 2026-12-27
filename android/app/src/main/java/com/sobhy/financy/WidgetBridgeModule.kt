package com.sobhy.financy

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager

object WidgetPrefsStore {
  const val PREFS_NAME = "financy_widget_prefs"
  const val KEY_SNAPSHOT_JSON = "snapshot_json"
  const val KEY_SELECTED_AMOUNT = "selected_amount"
  const val KEY_SELECTED_CATEGORY_ID = "selected_category_id"
  const val KEY_SELECTED_CATEGORY_NAME = "selected_category_name"
  const val KEY_UNDO_TX_ID = "undo_tx_id"
  const val KEY_UNDO_LABEL = "undo_label"
  const val KEY_UNDO_EXPIRES_AT = "undo_expires_at"
  const val KEY_LAST_LOG_FINGERPRINT = "last_log_fingerprint"
  const val KEY_LAST_LOG_AT = "last_log_at"
  const val KEY_PENDING_LOG_JSON = "pending_log_json"

  fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
}

class WidgetBridgeModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val mainHandler = Handler(Looper.getMainLooper())
  private var clearUndoRunnable: Runnable? = null

  override fun getName(): String = "WidgetBridgeModule"

  @ReactMethod
  fun updateWidgetSnapshot(snapshotJson: String, promise: Promise) {
    try {
      WidgetPrefsStore.prefs(reactContext)
        .edit()
        .putString(WidgetPrefsStore.KEY_SNAPSHOT_JSON, snapshotJson)
        .apply()
      FinancyCashWidgetProvider.updateAllWidgets(reactContext)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_WIDGET_UPDATE", e)
    }
  }

  @ReactMethod
  fun showWidgetConfirmation(
    transactionId: String,
    amountText: String,
    categoryName: String,
    snapshotJson: String,
    promise: Promise
  ) {
    try {
      val expiresAt = System.currentTimeMillis() + 10_000L
      val label = "Logged $amountText · $categoryName ✓"
      WidgetPrefsStore.prefs(reactContext)
        .edit()
        .putString(WidgetPrefsStore.KEY_SNAPSHOT_JSON, snapshotJson)
        .putString(WidgetPrefsStore.KEY_UNDO_TX_ID, transactionId)
        .putString(WidgetPrefsStore.KEY_UNDO_LABEL, label)
        .putLong(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT, expiresAt)
        .remove(WidgetPrefsStore.KEY_PENDING_LOG_JSON)
        .apply()

      FinancyCashWidgetProvider.updateAllWidgets(reactContext)

      clearUndoRunnable?.let { mainHandler.removeCallbacks(it) }
      val runnable = Runnable {
        val prefs = WidgetPrefsStore.prefs(reactContext)
        if (prefs.getString(WidgetPrefsStore.KEY_UNDO_TX_ID, null) == transactionId) {
          prefs.edit()
            .remove(WidgetPrefsStore.KEY_UNDO_TX_ID)
            .remove(WidgetPrefsStore.KEY_UNDO_LABEL)
            .remove(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT)
            .apply()
          FinancyCashWidgetProvider.updateAllWidgets(reactContext)
        }
      }
      clearUndoRunnable = runnable
      mainHandler.postDelayed(runnable, 10_200L)

      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_WIDGET_CONFIRM", e)
    }
  }

  @ReactMethod
  fun clearWidgetConfirmation(snapshotJson: String, promise: Promise) {
    try {
      clearUndoRunnable?.let { mainHandler.removeCallbacks(it) }
      WidgetPrefsStore.prefs(reactContext)
        .edit()
        .putString(WidgetPrefsStore.KEY_SNAPSHOT_JSON, snapshotJson)
        .remove(WidgetPrefsStore.KEY_UNDO_TX_ID)
        .remove(WidgetPrefsStore.KEY_UNDO_LABEL)
        .remove(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT)
        .apply()
      FinancyCashWidgetProvider.updateAllWidgets(reactContext)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_WIDGET_CLEAR", e)
    }
  }

  /**
   * Returns and clears any durable pending quick-log that was interrupted by OS process kill
   * before HeadlessJS finished persisting it to SQLite.
   */
  @ReactMethod
  fun consumePendingWidgetLog(promise: Promise) {
    try {
      val prefs = WidgetPrefsStore.prefs(reactContext)
      val pending = prefs.getString(WidgetPrefsStore.KEY_PENDING_LOG_JSON, null)
      if (!pending.isNullOrBlank()) {
        prefs.edit().remove(WidgetPrefsStore.KEY_PENDING_LOG_JSON).apply()
      }
      promise.resolve(pending)
    } catch (e: Exception) {
      promise.reject("ERR_WIDGET_PENDING", e)
    }
  }
}

class WidgetBridgePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(WidgetBridgeModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
