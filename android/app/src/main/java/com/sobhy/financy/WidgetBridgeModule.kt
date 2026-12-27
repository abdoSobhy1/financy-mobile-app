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
import org.json.JSONArray
import org.json.JSONObject

object WidgetPrefsStore {
  const val PREFS_NAME = "financy_widget_prefs"
  const val KEY_SNAPSHOT_JSON = "snapshot_json"
  const val KEY_SELECTED_AMOUNT = "selected_amount"
  const val KEY_SELECTED_CATEGORY_ID = "selected_category_id"
  const val KEY_SELECTED_CATEGORY_NAME = "selected_category_name"
  const val KEY_SELECTED_AT = "selected_at"
  const val KEY_UNDO_TX_ID = "undo_tx_id"
  const val KEY_UNDO_LABEL = "undo_label"
  const val KEY_UNDO_EXPIRES_AT = "undo_expires_at"
  const val KEY_LAST_LOG_FINGERPRINT = "last_log_fingerprint"
  const val KEY_LAST_LOG_AT = "last_log_at"
  const val KEY_PENDING_LOG_QUEUE = "pending_log_queue"
  private const val MAX_PENDING_QUEUE = 20

  val QUEUE_LOCK = Any()

  fun prefs(context: Context) =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun appendPendingLog(context: Context, entry: JSONObject) {
    synchronized(QUEUE_LOCK) {
      val p = prefs(context)
      val arr = readPendingQueueLocked(p)
      val key = entry.optString("idempotencyKey", "")
      if (key.isNotBlank()) {
        for (i in 0 until arr.length()) {
          if (arr.optJSONObject(i)?.optString("idempotencyKey") == key) {
            return
          }
        }
      }
      arr.put(entry)
      val trimmed = JSONArray()
      val start = maxOf(0, arr.length() - MAX_PENDING_QUEUE)
      for (i in start until arr.length()) {
        trimmed.put(arr.get(i))
      }
      p.edit().putString(KEY_PENDING_LOG_QUEUE, trimmed.toString()).commit()
    }
  }

  fun peekPendingLogs(context: Context): String {
    synchronized(QUEUE_LOCK) {
      return readPendingQueueLocked(prefs(context)).toString()
    }
  }

  fun removePendingLog(context: Context, idempotencyKey: String) {
    if (idempotencyKey.isBlank()) return
    synchronized(QUEUE_LOCK) {
      val p = prefs(context)
      val arr = readPendingQueueLocked(p)
      val next = JSONArray()
      for (i in 0 until arr.length()) {
        val item = arr.optJSONObject(i) ?: continue
        if (item.optString("idempotencyKey") != idempotencyKey) {
          next.put(item)
        }
      }
      p.edit().putString(KEY_PENDING_LOG_QUEUE, next.toString()).commit()
    }
  }

  private fun readPendingQueueLocked(p: android.content.SharedPreferences): JSONArray {
    val raw = p.getString(KEY_PENDING_LOG_QUEUE, null)
    if (raw.isNullOrBlank()) return JSONArray()
    return try {
      JSONArray(raw)
    } catch (_: Exception) {
      JSONArray()
    }
  }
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
    idempotencyKey: String?,
    promise: Promise
  ) {
    try {
      val expiresAt = System.currentTimeMillis() + 10_000L
      val label = "Logged $amountText · $categoryName ✓"
      if (!idempotencyKey.isNullOrBlank()) {
        WidgetPrefsStore.removePendingLog(reactContext, idempotencyKey)
      }
      WidgetPrefsStore.prefs(reactContext)
        .edit()
        .putString(WidgetPrefsStore.KEY_SNAPSHOT_JSON, snapshotJson)
        .putString(WidgetPrefsStore.KEY_UNDO_TX_ID, transactionId)
        .putString(WidgetPrefsStore.KEY_UNDO_LABEL, label)
        .putLong(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT, expiresAt)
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
   * Non-destructively peeks at all durable pending quick-logs (JSON array string).
   * Call `acknowledgePendingWidgetLog(idempotencyKey)` ONLY after SQLite persistence succeeds.
   */
  @ReactMethod
  fun getPendingWidgetLogs(promise: Promise) {
    try {
      promise.resolve(WidgetPrefsStore.peekPendingLogs(reactContext))
    } catch (e: Exception) {
      promise.reject("ERR_WIDGET_PENDING", e)
    }
  }

  /**
   * Atomically removes a single persisted quick-log from the durable pending queue by idempotencyKey.
   */
  @ReactMethod
  fun acknowledgePendingWidgetLog(idempotencyKey: String, promise: Promise) {
    try {
      WidgetPrefsStore.removePendingLog(reactContext, idempotencyKey)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_WIDGET_ACK", e)
    }
  }
}

class WidgetBridgePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(WidgetBridgeModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
