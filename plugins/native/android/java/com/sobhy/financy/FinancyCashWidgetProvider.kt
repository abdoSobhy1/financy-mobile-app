package com.sobhy.financy

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import androidx.core.content.ContextCompat
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class FinancyCashWidgetProvider : AppWidgetProvider() {

  companion object {
    private const val TAG = "FinancyCashWidget"
    const val ACTION_SELECT_AMOUNT = "com.sobhy.financy.widget.ACTION_SELECT_AMOUNT"
    const val ACTION_SELECT_CATEGORY = "com.sobhy.financy.widget.ACTION_SELECT_CATEGORY"
    const val ACTION_UNDO_LAST = "com.sobhy.financy.widget.ACTION_UNDO_LAST"
    const val ACTION_REFRESH = "com.sobhy.financy.widget.ACTION_REFRESH"

    const val EXTRA_WIDGET_ID = "extra_widget_id"
    const val EXTRA_AMOUNT = "extra_amount"
    const val EXTRA_CATEGORY_ID = "extra_category_id"
    const val EXTRA_CATEGORY_NAME = "extra_category_name"
    const val EXTRA_TX_ID = "extra_tx_id"
    private const val DOUBLE_TAP_DEBOUNCE_MS = 1500L
    private const val HEADLESS_TIMEOUT_MS = 8500L
    private const val WAKELOCK_TIMEOUT_MS = 9000L

    private val DEFAULT_CATEGORIES = listOf(
      Pair("widget_default_food", "Food"),
      Pair("widget_default_transport", "Transport"),
      Pair("widget_default_coffee", "Coffee"),
      Pair("widget_default_shopping", "Shopping"),
    )

    private val DEFAULT_AMOUNTS = listOf(20, 50, 100)

    fun selectedAmountKey(widgetId: Int) = "${WidgetPrefsStore.KEY_SELECTED_AMOUNT}_$widgetId"
    fun selectedCategoryIdKey(widgetId: Int) = "${WidgetPrefsStore.KEY_SELECTED_CATEGORY_ID}_$widgetId"
    fun selectedCategoryNameKey(widgetId: Int) = "${WidgetPrefsStore.KEY_SELECTED_CATEGORY_NAME}_$widgetId"

    fun updateAllWidgets(context: Context) {
      val manager = AppWidgetManager.getInstance(context)
      val ids = manager.getAppWidgetIds(ComponentName(context, FinancyCashWidgetProvider::class.java))
      if (ids.isEmpty()) return
      for (id in ids) {
        val options = manager.getAppWidgetOptions(id)
        updateSingleWidget(context, manager, id, options)
      }
    }

    private fun isCompactLayout(options: Bundle?): Boolean {
      if (options == null) return false
      val minHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 120)
      return minHeight in 1..95
    }

    private fun deepLinkIntent(context: Context, uriString: String, requestCode: Int): PendingIntent {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(uriString), context, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      return PendingIntent.getActivity(
        context,
        requestCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }

    /**
     * Routes all widget tap broadcasts to the non-exported FinancyWidgetActionReceiver
     * so third-party apps cannot spoof taps, inject expenses, or delete transactions.
     */
    private fun internalActionIntent(
      context: Context,
      action: String,
      requestCode: Int,
      extras: Bundle.() -> Unit = {}
    ): PendingIntent {
      val intent = Intent(context, FinancyWidgetActionReceiver::class.java).apply {
        this.action = action
        putExtras(Bundle().apply(extras))
      }
      return PendingIntent.getBroadcast(
        context,
        requestCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }

    fun updateSingleWidget(
      context: Context,
      manager: AppWidgetManager,
      appWidgetId: Int,
      options: Bundle?
    ) {
      val prefs = WidgetPrefsStore.prefs(context)
      val snapshotRaw = prefs.getString(WidgetPrefsStore.KEY_SNAPSHOT_JSON, null)
      val snapshot = try {
        if (!snapshotRaw.isNullOrBlank()) JSONObject(snapshotRaw) else JSONObject()
      } catch (_: Exception) {
        JSONObject()
      }

      val todayText = snapshot.optString("todaySpentFormatted", "0")
      val safeText = snapshot.optString("safeToSpendFormatted", "0")
      val cashText = snapshot.optString("cashBalanceFormatted", "0")
      val currencyShort = snapshot.optString("currencyShortLabel", "EGP")
      val hasCashWallet = snapshot.optBoolean("hasCashWallet", true)

      val presetAmounts = mutableListOf<Int>()
      val amountsArr: JSONArray? = snapshot.optJSONArray("presetAmounts")
      if (amountsArr != null) {
        for (i in 0 until amountsArr.length()) {
          val v = amountsArr.optInt(i, 0)
          if (v > 0) presetAmounts.add(v)
        }
      }
      while (presetAmounts.size < 3) {
        presetAmounts.add(DEFAULT_AMOUNTS[presetAmounts.size])
      }

      val categories = mutableListOf<Pair<String, String>>()
      val catsArr: JSONArray? = snapshot.optJSONArray("topCategories")
      if (catsArr != null) {
        for (i in 0 until catsArr.length()) {
          val obj = catsArr.optJSONObject(i) ?: continue
          val cid = obj.optString("id", "")
          val cname = obj.optString("name", "")
          if (cid.isNotBlank() && cname.isNotBlank()) {
            categories.add(Pair(cid, cname))
          }
        }
      }
      for (def in DEFAULT_CATEGORIES) {
        if (categories.size >= 4) break
        if (categories.none { it.second.equals(def.second, ignoreCase = true) }) {
          categories.add(def)
        }
      }

      val selectedAmount = prefs.getInt(selectedAmountKey(appWidgetId), -1)
      val selectedCategoryId = prefs.getString(selectedCategoryIdKey(appWidgetId), null)
      val undoTxId = prefs.getString(WidgetPrefsStore.KEY_UNDO_TX_ID, null)
      val undoLabel = prefs.getString(WidgetPrefsStore.KEY_UNDO_LABEL, null)
      val undoExpiresAt = prefs.getLong(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT, 0L)
      val showUndo = !undoTxId.isNullOrBlank() && !undoLabel.isNullOrBlank() && System.currentTimeMillis() < undoExpiresAt

      val compact = isCompactLayout(options)
      val layoutRes = if (compact) R.layout.widget_cash_4x1 else R.layout.widget_cash_4x2
      val views = RemoteViews(context.packageName, layoutRes)

      val primaryTextColor = ContextCompat.getColor(context, R.color.widget_text_primary)
      val selectedTextColor = ContextCompat.getColor(context, R.color.widget_selected_text)
      val reqBase = (appWidgetId and 0xFFFF) * 32

      // Row 1: Today spent + Safe-to-Spend pill (or 10s Undo banner)
      if (showUndo) {
        views.setViewVisibility(R.id.widget_summary_row, View.GONE)
        views.setViewVisibility(R.id.widget_undo_row, View.VISIBLE)
        views.setTextViewText(R.id.widget_undo_text, undoLabel)
        views.setOnClickPendingIntent(
          R.id.widget_undo_btn,
          internalActionIntent(context, ACTION_UNDO_LAST, reqBase + 1) {
            putString(EXTRA_TX_ID, undoTxId)
            putInt(EXTRA_WIDGET_ID, appWidgetId)
          }
        )
      } else {
        views.setViewVisibility(R.id.widget_summary_row, View.VISIBLE)
        views.setViewVisibility(R.id.widget_undo_row, View.GONE)
        views.setTextViewText(R.id.widget_today_text, "Today · $todayText $currencyShort")
        views.setTextViewText(
          R.id.widget_safe_text,
          if (compact) "Safe $safeText $currencyShort" else "Safe $safeText $currencyShort/day"
        )
        views.setContentDescription(R.id.widget_today_text, "Spent today $todayText $currencyShort")
        views.setContentDescription(R.id.widget_safe_text, "Safe to spend $safeText $currencyShort per day")
      }

      // Row 2: Amount chips (20 / 50 / 100 / Other)
      val amountViewIds = intArrayOf(R.id.widget_amt_1, R.id.widget_amt_2, R.id.widget_amt_3)
      for (i in 0..2) {
        val amt = presetAmounts[i]
        views.setTextViewText(amountViewIds[i], "$amt")
        if (compact) {
          // Compact 4x1 has no category row: 1 tap launches Quick Add with amount prefilled
          views.setInt(amountViewIds[i], "setBackgroundResource", R.drawable.widget_chip_bg)
          views.setTextColor(amountViewIds[i], primaryTextColor)
          views.setContentDescription(amountViewIds[i], "Quick log $amt $currencyShort")
          views.setOnClickPendingIntent(
            amountViewIds[i],
            deepLinkIntent(
              context,
              "financy://quick-add?wallet=cash&amount=$amt&focus=category",
              reqBase + 2 + i
            )
          )
        } else {
          val isSelected = selectedAmount == amt
          val isHighlighted = !isSelected && !selectedCategoryId.isNullOrBlank()
          views.setInt(
            amountViewIds[i],
            "setBackgroundResource",
            when {
              isSelected -> R.drawable.widget_chip_selected_bg
              isHighlighted -> R.drawable.widget_chip_pulse_bg
              else -> R.drawable.widget_chip_bg
            }
          )
          views.setTextColor(
            amountViewIds[i],
            if (isSelected) selectedTextColor else primaryTextColor
          )
          views.setContentDescription(amountViewIds[i], "Select $amt $currencyShort")
          views.setOnClickPendingIntent(
            amountViewIds[i],
            internalActionIntent(context, ACTION_SELECT_AMOUNT, reqBase + 2 + i) {
              putInt(EXTRA_AMOUNT, amt)
              putInt(EXTRA_WIDGET_ID, appWidgetId)
            }
          )
        }
      }

      val otherAmountUri = if (!compact && !selectedCategoryId.isNullOrBlank()) {
        "financy://quick-add?wallet=cash&focus=amount&categoryId=${Uri.encode(selectedCategoryId)}"
      } else if (!compact && selectedAmount > 0) {
        "financy://quick-add?wallet=cash&amount=$selectedAmount&focus=amount"
      } else {
        "financy://quick-add?wallet=cash&focus=amount"
      }
      views.setOnClickPendingIntent(R.id.widget_amt_other, deepLinkIntent(context, otherAmountUri, reqBase + 6))

      // Row 3 & Row 4 (4x2 only)
      if (!compact) {
        val catViewIds = intArrayOf(R.id.widget_cat_1, R.id.widget_cat_2, R.id.widget_cat_3, R.id.widget_cat_4)
        for (i in 0..3) {
          val (catId, catName) = categories[i]
          val isSelected = selectedCategoryId == catId
          val isHighlighted = !isSelected && selectedAmount > 0
          views.setTextViewText(catViewIds[i], catName)
          views.setInt(
            catViewIds[i],
            "setBackgroundResource",
            when {
              isSelected -> R.drawable.widget_chip_selected_bg
              isHighlighted -> R.drawable.widget_chip_pulse_bg
              else -> R.drawable.widget_cat_chip_bg
            }
          )
          views.setTextColor(
            catViewIds[i],
            if (isSelected) selectedTextColor else primaryTextColor
          )
          views.setContentDescription(catViewIds[i], "Log expense in $catName")
          views.setOnClickPendingIntent(
            catViewIds[i],
            internalActionIntent(context, ACTION_SELECT_CATEGORY, reqBase + 10 + i) {
              putString(EXTRA_CATEGORY_ID, catId)
              putString(EXTRA_CATEGORY_NAME, catName)
              putInt(EXTRA_WIDGET_ID, appWidgetId)
            }
          )
        }

        views.setOnClickPendingIntent(
          R.id.widget_voice_btn,
          deepLinkIntent(context, "financy://voice-capture?autoStart=true", reqBase + 15)
        )
        views.setOnClickPendingIntent(
          R.id.widget_quick_add_btn,
          deepLinkIntent(context, "financy://quick-add?wallet=cash&focus=amount", reqBase + 16)
        )

        if (hasCashWallet) {
          views.setTextViewText(R.id.widget_cash_balance, "Cash · $cashText $currencyShort")
          views.setContentDescription(R.id.widget_cash_balance, "Cash wallet balance $cashText $currencyShort")
          views.setOnClickPendingIntent(
            R.id.widget_cash_balance,
            deepLinkIntent(context, "financy://quick-add?wallet=cash&focus=amount", reqBase + 17)
          )
        } else {
          views.setTextViewText(R.id.widget_cash_balance, "Add Cash Wallet +")
          views.setContentDescription(R.id.widget_cash_balance, "Add a cash wallet")
          views.setOnClickPendingIntent(
            R.id.widget_cash_balance,
            deepLinkIntent(context, "financy://wallets?createCash=true", reqBase + 18)
          )
        }
      } else {
        views.setOnClickPendingIntent(
          R.id.widget_voice_btn,
          deepLinkIntent(context, "financy://voice-capture?autoStart=true", reqBase + 19)
        )
      }

      manager.updateAppWidget(appWidgetId, views)
    }

    /**
     * Runs a bounded HeadlessJS widget task with a local, timeout-guarded WakeLock
     * and an 8.5s failsafe timer so BroadcastReceiver.goAsync() never ANRs or leaks WakeLocks.
     */
    fun dispatchHeadlessTask(
      context: Context,
      bundle: Bundle,
      pendingResult: BroadcastReceiver.PendingResult?
    ) {
      val appCtx = context.applicationContext
      val powerManager = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
      val wakeLock = try {
        powerManager?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "$TAG:HeadlessTask")?.apply {
          setReferenceCounted(false)
          acquire(WAKELOCK_TIMEOUT_MS)
        }
      } catch (_: Exception) {
        null
      }

      val finished = AtomicBoolean(false)
      val handler = Handler(Looper.getMainLooper())
      var reactListener: ReactInstanceEventListener? = null
      var taskListener: HeadlessJsTaskEventListener? = null
      var taskContextRef: HeadlessJsTaskContext? = null
      val app = appCtx as? ReactApplication
      val reactHost = app?.reactHost

      fun finishOnce() {
        if (!finished.compareAndSet(false, true)) return
        reactListener?.let {
          try { reactHost?.removeReactInstanceEventListener(it) } catch (_: Exception) {}
          reactListener = null
        }
        taskListener?.let {
          try { taskContextRef?.removeTaskEventListener(it) } catch (_: Exception) {}
          taskListener = null
        }
        try {
          if (wakeLock != null && wakeLock.isHeld) {
            wakeLock.release()
          }
        } catch (_: Exception) {}
        try {
          pendingResult?.finish()
        } catch (_: Exception) {}
      }

      if (reactHost == null) {
        finishOnce()
        return
      }

      val timeoutRunnable = Runnable {
        Log.w(TAG, "WidgetHeadlessTask reached failsafe timeout; releasing BroadcastReceiver")
        finishOnce()
      }
      handler.postDelayed(timeoutRunnable, HEADLESS_TIMEOUT_MS)

      fun finishAndCancelTimeout() {
        handler.removeCallbacks(timeoutRunnable)
        finishOnce()
      }

      fun startTask(reactContext: ReactContext) {
        if (finished.get()) return
        try {
          val taskConfig = HeadlessJsTaskConfig(
            "WidgetHeadlessTask",
            Arguments.fromBundle(bundle),
            HEADLESS_TIMEOUT_MS,
            true
          )
          val taskContext = HeadlessJsTaskContext.getInstance(reactContext)
          taskContextRef = taskContext
          val targetId = AtomicInteger(-1)
          val listener = object : HeadlessJsTaskEventListener {
            override fun onHeadlessJsTaskStart(taskId: Int) {}
            override fun onHeadlessJsTaskFinish(taskId: Int) {
              val currentTarget = targetId.get()
              if (currentTarget != -1 && taskId == currentTarget) {
                finishAndCancelTimeout()
              }
            }
          }
          taskListener = listener
          taskContext.addTaskEventListener(listener)
          UiThreadUtil.runOnUiThread {
            if (finished.get()) return@runOnUiThread
            try {
              val id = taskContext.startTask(taskConfig)
              targetId.set(id)
              if (!taskContext.isTaskRunning(id)) {
                finishAndCancelTimeout()
              }
            } catch (e: Exception) {
              Log.e(TAG, "Failed to start WidgetHeadlessTask", e)
              finishAndCancelTimeout()
            }
          }
        } catch (e: Exception) {
          Log.e(TAG, "Error in WidgetHeadlessTask start", e)
          finishAndCancelTimeout()
        }
      }

      UiThreadUtil.runOnUiThread {
        if (finished.get()) return@runOnUiThread
        val currentContext = reactHost.currentReactContext
        if (currentContext != null) {
          startTask(currentContext)
        } else {
          val listener = object : ReactInstanceEventListener {
            override fun onReactContextInitialized(reactContext: ReactContext) {
              reactHost.removeReactInstanceEventListener(this)
              reactListener = null
              startTask(reactContext)
            }
          }
          reactListener = listener
          reactHost.addReactInstanceEventListener(listener)
          try {
            reactHost.start()
          } catch (e: Exception) {
            Log.e(TAG, "Failed to start ReactHost for widget task", e)
            finishAndCancelTimeout()
          }
        }
      }
    }

    internal fun triggerQuickLog(
      context: Context,
      widgetId: Int,
      amount: Int,
      categoryId: String,
      categoryName: String,
      pendingResult: BroadcastReceiver.PendingResult?
    ) {
      val prefs = WidgetPrefsStore.prefs(context)
      val now = System.currentTimeMillis()
      val fp = "$amount::$categoryId"
      val lastFp = prefs.getString(WidgetPrefsStore.KEY_LAST_LOG_FINGERPRINT, null)
      val lastAt = prefs.getLong(WidgetPrefsStore.KEY_LAST_LOG_AT, 0L)

      // Always clear selection so chips never stay stuck highlighted on debounce
      prefs.edit()
        .remove(selectedAmountKey(widgetId))
        .remove(selectedCategoryIdKey(widgetId))
        .remove(selectedCategoryNameKey(widgetId))
        .apply()

      if (lastFp == fp && now - lastAt <= DOUBLE_TAP_DEBOUNCE_MS) {
        updateAllWidgets(context)
        try { pendingResult?.finish() } catch (_: Exception) {}
        return
      }

      val idempotencyKey = UUID.randomUUID().toString()
      val pendingEntry = JSONObject().apply {
        put("idempotencyKey", idempotencyKey)
        put("amount", amount)
        put("categoryId", categoryId)
        put("categoryName", categoryName)
        put("createdAt", now)
      }

      WidgetPrefsStore.appendPendingLog(context, pendingEntry)
      prefs.edit()
        .putString(WidgetPrefsStore.KEY_LAST_LOG_FINGERPRINT, fp)
        .putLong(WidgetPrefsStore.KEY_LAST_LOG_AT, now)
        .apply()
      updateAllWidgets(context)

      dispatchHeadlessTask(
        context,
        Bundle().apply {
          putString("action", "LOG_CASH")
          putString("idempotencyKey", idempotencyKey)
          putDouble("amount", amount.toDouble())
          putString("categoryId", categoryId)
          putString("categoryName", categoryName)
        },
        pendingResult
      )
    }
  }

  override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
    for (id in appWidgetIds) {
      updateSingleWidget(context, appWidgetManager, id, appWidgetManager.getAppWidgetOptions(id))
    }
    val pending = try { goAsync() } catch (_: Exception) { null }
    dispatchHeadlessTask(context, Bundle().apply { putString("action", "REFRESH") }, pending)
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle
  ) {
    updateSingleWidget(context, appWidgetManager, appWidgetId, newOptions)
  }

  override fun onDeleted(context: Context, appWidgetIds: IntArray) {
    super.onDeleted(context, appWidgetIds)
    val editor = WidgetPrefsStore.prefs(context).edit()
    for (id in appWidgetIds) {
      editor.remove(selectedAmountKey(id))
      editor.remove(selectedCategoryIdKey(id))
      editor.remove(selectedCategoryNameKey(id))
    }
    editor.apply()
  }
}

/**
 * Non-exported internal BroadcastReceiver handling all widget tap actions.
 * Prevents external apps from spoofing taps, injecting expenses, or deleting transactions.
 */
class FinancyWidgetActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    val prefs = WidgetPrefsStore.prefs(context)
    val widgetId = intent.getIntExtra(FinancyCashWidgetProvider.EXTRA_WIDGET_ID, 0)
    val amtKey = FinancyCashWidgetProvider.selectedAmountKey(widgetId)
    val catIdKey = FinancyCashWidgetProvider.selectedCategoryIdKey(widgetId)
    val catNameKey = FinancyCashWidgetProvider.selectedCategoryNameKey(widgetId)

    when (action) {
      FinancyCashWidgetProvider.ACTION_SELECT_AMOUNT -> {
        val amount = intent.getIntExtra(FinancyCashWidgetProvider.EXTRA_AMOUNT, -1)
        if (amount <= 0) return

        val existingCatId = prefs.getString(catIdKey, null)
        val existingCatName = prefs.getString(catNameKey, null)
        val currentAmt = prefs.getInt(amtKey, -1)

        if (!existingCatId.isNullOrBlank()) {
          val pending = try { goAsync() } catch (_: Exception) { null }
          FinancyCashWidgetProvider.triggerQuickLog(
            context, widgetId, amount, existingCatId, existingCatName ?: "", pending
          )
        } else if (currentAmt == amount) {
          prefs.edit().remove(amtKey).apply()
          FinancyCashWidgetProvider.updateAllWidgets(context)
        } else {
          prefs.edit()
            .putInt(amtKey, amount)
            .remove(WidgetPrefsStore.KEY_UNDO_TX_ID)
            .apply()
          FinancyCashWidgetProvider.updateAllWidgets(context)
        }
      }

      FinancyCashWidgetProvider.ACTION_SELECT_CATEGORY -> {
        val catId = intent.getStringExtra(FinancyCashWidgetProvider.EXTRA_CATEGORY_ID) ?: return
        val catName = intent.getStringExtra(FinancyCashWidgetProvider.EXTRA_CATEGORY_NAME) ?: ""
        val existingAmt = prefs.getInt(amtKey, -1)
        val currentCatId = prefs.getString(catIdKey, null)

        if (existingAmt > 0) {
          val pending = try { goAsync() } catch (_: Exception) { null }
          FinancyCashWidgetProvider.triggerQuickLog(
            context, widgetId, existingAmt, catId, catName, pending
          )
        } else if (currentCatId == catId) {
          prefs.edit()
            .remove(catIdKey)
            .remove(catNameKey)
            .apply()
          FinancyCashWidgetProvider.updateAllWidgets(context)
        } else {
          prefs.edit()
            .putString(catIdKey, catId)
            .putString(catNameKey, catName)
            .remove(WidgetPrefsStore.KEY_UNDO_TX_ID)
            .apply()
          FinancyCashWidgetProvider.updateAllWidgets(context)
        }
      }

      FinancyCashWidgetProvider.ACTION_UNDO_LAST -> {
        val requestedTxId = intent.getStringExtra(FinancyCashWidgetProvider.EXTRA_TX_ID)
        val activeUndoId = prefs.getString(WidgetPrefsStore.KEY_UNDO_TX_ID, null)
        val expiresAt = prefs.getLong(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT, 0L)
        if (
          activeUndoId.isNullOrBlank() ||
          System.currentTimeMillis() >= expiresAt ||
          (requestedTxId != null && requestedTxId != activeUndoId)
        ) {
          FinancyCashWidgetProvider.updateAllWidgets(context)
          return
        }

        prefs.edit()
          .remove(WidgetPrefsStore.KEY_UNDO_TX_ID)
          .remove(WidgetPrefsStore.KEY_UNDO_LABEL)
          .remove(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT)
          .apply()
        FinancyCashWidgetProvider.updateAllWidgets(context)

        val pending = try { goAsync() } catch (_: Exception) { null }
        FinancyCashWidgetProvider.dispatchHeadlessTask(
          context,
          Bundle().apply {
            putString("action", "UNDO")
            putString("transactionId", activeUndoId)
          },
          pending
        )
      }

      FinancyCashWidgetProvider.ACTION_REFRESH -> {
        FinancyCashWidgetProvider.updateAllWidgets(context)
        val pending = try { goAsync() } catch (_: Exception) { null }
        FinancyCashWidgetProvider.dispatchHeadlessTask(
          context,
          Bundle().apply { putString("action", "REFRESH") },
          pending
        )
      }
    }
  }
}

class FinancyWidgetRefreshReceiver : BroadcastReceiver() {
  companion object {
    private val ALLOWED_SYSTEM_ACTIONS = setOf(
      Intent.ACTION_BOOT_COMPLETED,
      Intent.ACTION_MY_PACKAGE_REPLACED,
      Intent.ACTION_DATE_CHANGED,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED,
    )
  }

  override fun onReceive(context: Context?, intent: Intent?) {
    val action = intent?.action ?: return
    if (context == null || action !in ALLOWED_SYSTEM_ACTIONS) return
    FinancyCashWidgetProvider.updateAllWidgets(context)
    val pending = try { goAsync() } catch (_: Exception) { null }
    FinancyCashWidgetProvider.dispatchHeadlessTask(
      context,
      Bundle().apply { putString("action", "REFRESH") },
      pending
    )
  }
}
