package com.sobhy.financy

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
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
    const val SELECTION_TTL_MS = 60_000L
    private const val HEADLESS_TIMEOUT_MS = 8500L
    private const val WAKELOCK_TIMEOUT_MS = 9000L

    fun selectedAmountKey(widgetId: Int) = "${WidgetPrefsStore.KEY_SELECTED_AMOUNT}_$widgetId"
    fun selectedCategoryIdKey(widgetId: Int) = "${WidgetPrefsStore.KEY_SELECTED_CATEGORY_ID}_$widgetId"
    fun selectedCategoryNameKey(widgetId: Int) = "${WidgetPrefsStore.KEY_SELECTED_CATEGORY_NAME}_$widgetId"
    fun selectedAtKey(widgetId: Int) = "${WidgetPrefsStore.KEY_SELECTED_AT}_$widgetId"

    fun isSelectionFresh(prefs: android.content.SharedPreferences, widgetId: Int): Boolean {
      val selectedAt = prefs.getLong(selectedAtKey(widgetId), 0L)
      return selectedAt > 0L && System.currentTimeMillis() - selectedAt <= SELECTION_TTL_MS
    }

    fun clearSelection(prefs: android.content.SharedPreferences, widgetId: Int) {
      prefs.edit()
        .remove(selectedAmountKey(widgetId))
        .remove(selectedCategoryIdKey(widgetId))
        .remove(selectedCategoryNameKey(widgetId))
        .remove(selectedAtKey(widgetId))
        .apply()
    }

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

    private fun isSystemNightMode(context: Context): Boolean {
      val mode = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
      return mode == Configuration.UI_MODE_NIGHT_YES
    }

    private fun openAppIntent(context: Context, requestCode: Int): PendingIntent {
      val intent = Intent(context, MainActivity::class.java).apply {
        action = Intent.ACTION_MAIN
        addCategory(Intent.CATEGORY_LAUNCHER)
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      return PendingIntent.getActivity(
        context,
        requestCode,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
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
     * Routes widget action broadcasts to the non-exported FinancyWidgetActionReceiver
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

    private fun parseHexColor(obj: JSONObject, key: String): Int? {
      val raw = obj.optString(key, "").trim()
      if (raw.isEmpty()) return null
      return try {
        Color.parseColor(raw)
      } catch (_: Exception) {
        null
      }
    }

    /**
     * Applies Financy's custom in-app Material 3 accent palette when the user selected
     * a fixed preset (Cobalt / Emerald / Violet / Cyan / Rose / Amber). When the user
     * uses Material 3 Dynamic (accentSeed == null), this is a no-op so Android 12+
     * Material You wallpaper resources (@android:color/system_*) remain authoritative.
     */
    private fun applyCustomAccentThemeIfNeeded(
      context: Context,
      views: RemoteViews,
      snapshot: JSONObject,
      compact: Boolean
    ) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
      val themeObj = snapshot.optJSONObject("theme") ?: return
      val accentSeed = themeObj.optString("accentSeed", "").trim()
      if (accentSeed.isEmpty()) return

      val paletteKey = if (isSystemNightMode(context)) "dark" else "light"
      val palette = themeObj.optJSONObject(paletteKey) ?: return

      val surface = parseHexColor(palette, "surface")
      val textPrimary = parseHexColor(palette, "textPrimary")
      val textSecondary = parseHexColor(palette, "textSecondary")
      val accentPrimary = parseHexColor(palette, "accentPrimary")
      val onAccentPrimary = parseHexColor(palette, "onAccentPrimary")
      val accentContainer = parseHexColor(palette, "accentContainer")
      val onAccentContainer = parseHexColor(palette, "onAccentContainer")
      val undoBg = parseHexColor(palette, "undoBg")
      val undoText = parseHexColor(palette, "undoText")
      val undoBtnBg = parseHexColor(palette, "undoBtnBg")
      val undoBtnText = parseHexColor(palette, "undoBtnText")

      surface?.let {
        views.setColorStateList(android.R.id.background, "setBackgroundTintList", ColorStateList.valueOf(it))
      }
      textPrimary?.let {
        views.setTextColor(R.id.widget_today_text, it)
      }
      textSecondary?.let {
        views.setTextColor(R.id.widget_today_label, it)
        if (!compact) {
          views.setTextColor(R.id.widget_cash_balance, it)
          views.setColorStateList(R.id.widget_wallet_icon, "setImageTintList", ColorStateList.valueOf(it))
        }
      }
      accentContainer?.let {
        val csl = ColorStateList.valueOf(it)
        views.setColorStateList(R.id.widget_safe_text, "setBackgroundTintList", csl)
        views.setColorStateList(R.id.widget_voice_btn, "setBackgroundTintList", csl)
      }
      onAccentContainer?.let {
        val csl = ColorStateList.valueOf(it)
        views.setTextColor(R.id.widget_safe_text, it)
        views.setColorStateList(R.id.widget_voice_icon, "setImageTintList", csl)
        if (!compact) {
          views.setTextColor(R.id.widget_voice_label, it)
        }
      }
      accentPrimary?.let {
        views.setColorStateList(R.id.widget_quick_add_btn, "setBackgroundTintList", ColorStateList.valueOf(it))
      }
      onAccentPrimary?.let {
        val csl = ColorStateList.valueOf(it)
        views.setColorStateList(R.id.widget_add_icon, "setImageTintList", csl)
        if (!compact) {
          views.setTextColor(R.id.widget_add_label, it)
        }
      }
      undoBg?.let {
        views.setColorStateList(R.id.widget_undo_row, "setBackgroundTintList", ColorStateList.valueOf(it))
      }
      undoText?.let {
        views.setTextColor(R.id.widget_undo_text, it)
      }
      undoBtnBg?.let {
        views.setColorStateList(R.id.widget_undo_btn, "setBackgroundTintList", ColorStateList.valueOf(it))
      }
      undoBtnText?.let {
        views.setTextColor(R.id.widget_undo_btn, it)
      }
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

      val currencyShort = snapshot.optString("currencyShortLabel", "EGP")
      val hasCashWallet = snapshot.optBoolean("hasCashWallet", true)
      val cashWalletName = snapshot.optString("cashWalletName", "Cash").ifBlank { "Cash" }
      val hideBalances = snapshot.optBoolean("hideBalances", false)

      // A snapshot from a previous day must never render as "Today".
      val snapshotDateKey = snapshot.optString("dateKey", "")
      val todayKey = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.US)
        .format(java.util.Date())
      val snapshotIsToday = snapshotDateKey == todayKey
      val todayText = when {
        hideBalances -> "••••"
        !snapshotIsToday -> "—"
        else -> snapshot.optString("todaySpentFormatted", "0")
      }
      val safeText = when {
        hideBalances -> "••••"
        !snapshotIsToday -> "—"
        else -> snapshot.optString("safeToSpendFormatted", "0")
      }
      val cashText = if (hideBalances) "••••" else snapshot.optString("cashBalanceFormatted", "0")

      val widgetMessage = prefs.getString(WidgetPrefsStore.KEY_WIDGET_MESSAGE, null)
      val widgetMessageExpiresAt = prefs.getLong(WidgetPrefsStore.KEY_WIDGET_MESSAGE_EXPIRES_AT, 0L)
      val showMessage = !widgetMessage.isNullOrBlank() &&
        System.currentTimeMillis() < widgetMessageExpiresAt

      val undoTxId = prefs.getString(WidgetPrefsStore.KEY_UNDO_TX_ID, null)
      val undoLabel = prefs.getString(WidgetPrefsStore.KEY_UNDO_LABEL, null)
      val undoExpiresAt = prefs.getLong(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT, 0L)
      val showUndo = !undoTxId.isNullOrBlank() && !undoLabel.isNullOrBlank() &&
        System.currentTimeMillis() < undoExpiresAt

      val compact = isCompactLayout(options)
      val layoutRes = if (compact) R.layout.widget_cash_4x1 else R.layout.widget_cash_4x2
      val views = RemoteViews(context.packageName, layoutRes)
      val reqBase = (appWidgetId and 0xFFFF) * 32

      // Apply optional Financy custom accent preset (no-op when Dynamic Material You is active)
      applyCustomAccentThemeIfNeeded(context, views, snapshot, compact)

      // Summary / Undo / Message header
      if (showMessage) {
        views.setViewVisibility(R.id.widget_summary_row, View.GONE)
        views.setViewVisibility(R.id.widget_undo_row, View.VISIBLE)
        views.setViewVisibility(R.id.widget_undo_btn, View.GONE)
        views.setTextViewText(R.id.widget_undo_text, widgetMessage)
      } else if (showUndo) {
        views.setViewVisibility(R.id.widget_summary_row, View.GONE)
        views.setViewVisibility(R.id.widget_undo_row, View.VISIBLE)
        views.setViewVisibility(R.id.widget_undo_btn, View.VISIBLE)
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
        val todayDisplay = if (hideBalances || !snapshotIsToday) todayText else "$todayText $currencyShort"
        val safeDisplay = when {
          hideBalances || !snapshotIsToday -> "Safe $safeText"
          compact -> "Safe $safeText/d"
          else -> "Safe $safeText/day"
        }
        views.setTextViewText(R.id.widget_today_text, todayDisplay)
        views.setTextViewText(R.id.widget_safe_text, safeDisplay)
        views.setContentDescription(R.id.widget_today_text, "Spent today $todayDisplay")
        views.setContentDescription(R.id.widget_safe_text, "Safe to spend $safeText $currencyShort per day")
      }

      // Click targets: Glance opens Financy Dashboard; Actions jump straight to Add / Voice
      val openDashboard = openAppIntent(context, reqBase + 2)
      val quickAddUri = if (hasCashWallet) {
        "financy://quick-add?wallet=cash&focus=amount"
      } else {
        "financy://wallets?createCash=true"
      }
      views.setOnClickPendingIntent(
        R.id.widget_quick_add_btn,
        deepLinkIntent(context, quickAddUri, reqBase + 3)
      )
      views.setOnClickPendingIntent(
        R.id.widget_voice_btn,
        deepLinkIntent(context, "financy://voice-capture?autoStart=true", reqBase + 4)
      )

      if (!compact) {
        views.setOnClickPendingIntent(R.id.widget_summary_row, openDashboard)
        views.setOnClickPendingIntent(R.id.widget_hero_area, openDashboard)
        if (hasCashWallet) {
          val cashDisplay = if (hideBalances) "$cashWalletName · $cashText" else "$cashWalletName · $cashText $currencyShort"
          views.setTextViewText(R.id.widget_cash_balance, cashDisplay)
          views.setContentDescription(R.id.widget_cash_balance, "$cashWalletName wallet balance $cashText $currencyShort")
          views.setOnClickPendingIntent(R.id.widget_cash_row, openDashboard)
        } else {
          views.setTextViewText(R.id.widget_cash_balance, "Add Cash Wallet")
          views.setContentDescription(R.id.widget_cash_balance, "Add a cash wallet")
          views.setOnClickPendingIntent(
            R.id.widget_cash_row,
            deepLinkIntent(context, "financy://wallets?createCash=true", reqBase + 5)
          )
        }
      } else {
        views.setOnClickPendingIntent(R.id.widget_summary_row, openDashboard)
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

      clearSelection(prefs, widgetId)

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
      editor.remove(selectedAtKey(id))
    }
    editor.apply()
  }
}

/**
 * Non-exported internal BroadcastReceiver handling widget actions (Undo / Refresh).
 */
class FinancyWidgetActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    val prefs = WidgetPrefsStore.prefs(context)

    when (action) {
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
    try {
      SmartNudgeStore.rescheduleAllFutureAlarms(context)
    } catch (_: Exception) {}
    FinancyCashWidgetProvider.updateAllWidgets(context)
    val pending = try { goAsync() } catch (_: Exception) { null }
    val forceReplan = action == Intent.ACTION_BOOT_COMPLETED ||
      action == Intent.ACTION_TIMEZONE_CHANGED ||
      action == Intent.ACTION_TIME_CHANGED
    FinancyCashWidgetProvider.dispatchHeadlessTask(
      context,
      Bundle().apply {
        putString("action", "REFRESH")
        putBoolean("forceReplan", forceReplan)
      },
      pending
    )
  }
}
