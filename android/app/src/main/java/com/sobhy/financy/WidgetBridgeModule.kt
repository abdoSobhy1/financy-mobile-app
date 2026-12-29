package com.sobhy.financy

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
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
  const val KEY_WIDGET_MESSAGE = "widget_message"
  const val KEY_WIDGET_MESSAGE_EXPIRES_AT = "widget_message_expires_at"
  // 0.3: raised from 20 — trimming silently destroyed the oldest unlogged
  // expenses. Entries are tiny; 200 is still bounded.
  private const val MAX_PENDING_QUEUE = 200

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
      if (start > 0) {
        Log.w(
          "FinancyWidget",
          "Pending widget queue full: dropping $start oldest unlogged entries"
        )
      }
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
    synchronized(QUEUE_LOCK) {
      val p = prefs(context)
      val arr = readPendingQueueLocked(p)
      val next = JSONArray()
      // 0.3: a blank key acks ONE keyless legacy entry (entries written
      // before idempotency keys existed), so they drain exactly once
      // instead of re-logging on every drain.
      var removedKeyless = false
      for (i in 0 until arr.length()) {
        val item = arr.optJSONObject(i) ?: continue
        val itemKey = item.optString("idempotencyKey")
        if (idempotencyKey.isBlank()) {
          if (itemKey.isBlank() && !removedKeyless) {
            removedKeyless = true
            continue
          }
          next.put(item)
        } else if (itemKey != idempotencyKey) {
          next.put(item)
        }
      }
      p.edit().putString(KEY_PENDING_LOG_QUEUE, next.toString()).commit()
    }
  }

  /** B7: wipe every widget pref (snapshot, selection, undo, pending queue). */
  fun clearAll(context: Context) {
    synchronized(QUEUE_LOCK) {
      prefs(context).edit().clear().commit()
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

  /**
   * Shows a transient feedback message on the widget (e.g. no Cash wallet),
   * so a tap is never a silent no-op.
   */
  @ReactMethod
  fun showWidgetMessage(message: String, snapshotJson: String, promise: Promise) {
    try {
      WidgetPrefsStore.prefs(reactContext)
        .edit()
        .putString(WidgetPrefsStore.KEY_SNAPSHOT_JSON, snapshotJson)
        .putString(WidgetPrefsStore.KEY_WIDGET_MESSAGE, message)
        .putLong(
          WidgetPrefsStore.KEY_WIDGET_MESSAGE_EXPIRES_AT,
          System.currentTimeMillis() + 6_000L
        )
        .apply()
      FinancyCashWidgetProvider.updateAllWidgets(reactContext)
      mainHandler.postDelayed({
        FinancyCashWidgetProvider.updateAllWidgets(reactContext)
      }, 6_200L)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_WIDGET_MESSAGE", e)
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
  /**
   * B7: sign-out / account switch — clears snapshot, selection, undo state,
   * and the pending quick-log queue so no balances or unlogged amounts from
   * the outgoing user survive on the home screen or drain into the next user.
   */
  @ReactMethod
  fun clearWidgetState(promise: Promise) {
    try {
      clearUndoRunnable?.let { mainHandler.removeCallbacks(it) }
      WidgetPrefsStore.clearAll(reactContext)
      FinancyCashWidgetProvider.updateAllWidgets(reactContext)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_WIDGET_CLEAR_STATE", e)
    }
  }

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
