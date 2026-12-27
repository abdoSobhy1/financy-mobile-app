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
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import com.facebook.react.HeadlessJsTaskService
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

class FinancyCashWidgetProvider : AppWidgetProvider() {

  companion object {
    private const val TAG = "FinancyCashWidget"
    const val ACTION_SELECT_AMOUNT = "com.sobhy.financy.widget.ACTION_SELECT_AMOUNT"
    const val ACTION_SELECT_CATEGORY = "com.sobhy.financy.widget.ACTION_SELECT_CATEGORY"
    const val ACTION_UNDO_LAST = "com.sobhy.financy.widget.ACTION_UNDO_LAST"
    const val ACTION_REFRESH = "com.sobhy.financy.widget.ACTION_REFRESH"

    private const val EXTRA_AMOUNT = "extra_amount"
    private const val EXTRA_CATEGORY_ID = "extra_category_id"
    private const val EXTRA_CATEGORY_NAME = "extra_category_name"
    private const val EXTRA_TX_ID = "extra_tx_id"
    private const val DOUBLE_TAP_DEBOUNCE_MS = 1500L

    private val DEFAULT_CATEGORIES = listOf(
      Pair("widget_default_food", "أكل"),
      Pair("widget_default_transport", "مواصلات"),
      Pair("widget_default_coffee", "قهوة"),
      Pair("widget_default_shopping", "مشتريات"),
    )

    private val DEFAULT_AMOUNTS = listOf(20, 50, 100)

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

    private fun actionIntent(context: Context, action: String, requestCode: Int, extras: Bundle.() -> Unit = {}): PendingIntent {
      val intent = Intent(context, FinancyCashWidgetProvider::class.java).apply {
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
      val currencyShort = snapshot.optString("currencyShortLabel", "ج")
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
        if (categories.none { it.second == def.second }) {
          categories.add(def)
        }
      }

      val selectedAmount = prefs.getInt(WidgetPrefsStore.KEY_SELECTED_AMOUNT, -1)
      val selectedCategoryId = prefs.getString(WidgetPrefsStore.KEY_SELECTED_CATEGORY_ID, null)
      val undoTxId = prefs.getString(WidgetPrefsStore.KEY_UNDO_TX_ID, null)
      val undoLabel = prefs.getString(WidgetPrefsStore.KEY_UNDO_LABEL, null)
      val undoExpiresAt = prefs.getLong(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT, 0L)
      val showUndo = !undoTxId.isNullOrBlank() && !undoLabel.isNullOrBlank() && System.currentTimeMillis() < undoExpiresAt

      val compact = isCompactLayout(options)
      val layoutRes = if (compact) R.layout.widget_cash_4x1 else R.layout.widget_cash_4x2
      val views = RemoteViews(context.packageName, layoutRes)

      // Row 1: Today spent + Safe to spend (or 10s Undo banner)
      if (showUndo) {
        views.setViewVisibility(R.id.widget_summary_row, View.GONE)
        views.setViewVisibility(R.id.widget_undo_row, View.VISIBLE)
        views.setTextViewText(R.id.widget_undo_text, undoLabel)
        views.setOnClickPendingIntent(
          R.id.widget_undo_btn,
          actionIntent(context, ACTION_UNDO_LAST, 9001) {
            putString(EXTRA_TX_ID, undoTxId)
          }
        )
      } else {
        views.setViewVisibility(R.id.widget_summary_row, View.VISIBLE)
        views.setViewVisibility(R.id.widget_undo_row, View.GONE)
        views.setTextViewText(R.id.widget_today_text, "النهاردة صرفت $todayText $currencyShort")
        views.setTextViewText(R.id.widget_safe_text, "تقدر تصرف $safeText $currencyShort بأمان")
      }

      // Row 2: Amount chips (20 / 50 / 100 / مبلغ آخر)
      val amountViewIds = intArrayOf(R.id.widget_amt_1, R.id.widget_amt_2, R.id.widget_amt_3)
      for (i in 0..2) {
        val amt = presetAmounts[i]
        val isSelected = selectedAmount == amt
        val isHighlighted = !isSelected && !selectedCategoryId.isNullOrBlank()
        views.setTextViewText(amountViewIds[i], "$amt")
        views.setInt(
          amountViewIds[i],
          "setBackgroundResource",
          when {
            isSelected -> R.drawable.widget_chip_selected_bg
            isHighlighted -> R.drawable.widget_chip_pulse_bg
            else -> R.drawable.widget_chip_bg
          }
        )
        views.setOnClickPendingIntent(
          amountViewIds[i],
          actionIntent(context, ACTION_SELECT_AMOUNT, 100 + i) {
            putInt(EXTRA_AMOUNT, amt)
          }
        )
      }

      val otherAmountUri = if (!selectedCategoryId.isNullOrBlank()) {
        "financy://quick-add?wallet=cash&focus=amount&categoryId=${Uri.encode(selectedCategoryId)}"
      } else {
        "financy://quick-add?wallet=cash&focus=amount"
      }
      views.setOnClickPendingIntent(R.id.widget_amt_other, deepLinkIntent(context, otherAmountUri, 200))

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
          views.setOnClickPendingIntent(
            catViewIds[i],
            actionIntent(context, ACTION_SELECT_CATEGORY, 300 + i) {
              putString(EXTRA_CATEGORY_ID, catId)
              putString(EXTRA_CATEGORY_NAME, catName)
            }
          )
        }

        views.setOnClickPendingIntent(
          R.id.widget_voice_btn,
          deepLinkIntent(context, "financy://voice-capture?autoStart=true", 401)
        )
        views.setOnClickPendingIntent(
          R.id.widget_quick_add_btn,
          deepLinkIntent(context, "financy://quick-add?wallet=cash&focus=amount", 402)
        )

        if (hasCashWallet) {
          views.setTextViewText(R.id.widget_cash_balance, "كاش: $cashText $currencyShort")
          views.setOnClickPendingIntent(
            R.id.widget_cash_balance,
            deepLinkIntent(context, "financy://quick-add?wallet=cash&focus=amount", 403)
          )
        } else {
          views.setTextViewText(R.id.widget_cash_balance, "أضف محفظة كاش +")
          views.setOnClickPendingIntent(
            R.id.widget_cash_balance,
            deepLinkIntent(context, "financy://wallets?createCash=true", 404)
          )
        }
      } else {
        views.setOnClickPendingIntent(
          R.id.widget_voice_btn,
          deepLinkIntent(context, "financy://voice-capture?autoStart=true", 411)
        )
      }

      manager.updateAppWidget(appWidgetId, views)
    }

    fun dispatchHeadlessTask(
      context: Context,
      bundle: Bundle,
      pendingResult: BroadcastReceiver.PendingResult?
    ) {
      try {
        HeadlessJsTaskService.acquireWakeLockNow(context.applicationContext)
      } catch (_: Exception) {}

      val app = context.applicationContext as? ReactApplication
      val reactHost = app?.reactHost
      if (reactHost == null) {
        try {
          pendingResult?.finish()
        } catch (_: Exception) {}
        return
      }

      UiThreadUtil.runOnUiThread {
        val currentContext = reactHost.currentReactContext
        if (currentContext != null) {
          startTask(currentContext, bundle, pendingResult)
        } else {
          val listener = object : ReactInstanceEventListener {
            override fun onReactContextInitialized(reactContext: ReactContext) {
              reactHost.removeReactInstanceEventListener(this)
              startTask(reactContext, bundle, pendingResult)
            }
          }
          reactHost.addReactInstanceEventListener(listener)
          reactHost.start()
        }
      }
    }

    private fun startTask(
      reactContext: ReactContext,
      bundle: Bundle,
      pendingResult: BroadcastReceiver.PendingResult?
    ) {
      try {
        val taskConfig = HeadlessJsTaskConfig(
          "WidgetHeadlessTask",
          Arguments.fromBundle(bundle),
          15000,
          true
        )
        val taskContext = HeadlessJsTaskContext.getInstance(reactContext)
        var targetId = -1
        val listener = object : HeadlessJsTaskEventListener {
          override fun onHeadlessJsTaskStart(taskId: Int) {}
          override fun onHeadlessJsTaskFinish(taskId: Int) {
            if (taskId == targetId) {
              taskContext.removeTaskEventListener(this)
              try {
                pendingResult?.finish()
              } catch (_: Exception) {}
            }
          }
        }
        taskContext.addTaskEventListener(listener)
        UiThreadUtil.runOnUiThread {
          try {
            targetId = taskContext.startTask(taskConfig)
          } catch (e: Exception) {
            Log.e(TAG, "Failed to start WidgetHeadlessTask", e)
            taskContext.removeTaskEventListener(listener)
            try {
              pendingResult?.finish()
            } catch (_: Exception) {}
          }
        }
      } catch (e: Exception) {
        Log.e(TAG, "Error in WidgetHeadlessTask start", e)
        try {
          pendingResult?.finish()
        } catch (_: Exception) {}
      }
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

  override fun onReceive(context: Context, intent: Intent) {
    super.onReceive(context, intent)
    val action = intent.action ?: return
    val prefs = WidgetPrefsStore.prefs(context)

    when (action) {
      ACTION_SELECT_AMOUNT -> {
        val amount = intent.getIntExtra(EXTRA_AMOUNT, -1)
        if (amount <= 0) return

        val existingCatId = prefs.getString(WidgetPrefsStore.KEY_SELECTED_CATEGORY_ID, null)
        val existingCatName = prefs.getString(WidgetPrefsStore.KEY_SELECTED_CATEGORY_NAME, null)
        val currentAmt = prefs.getInt(WidgetPrefsStore.KEY_SELECTED_AMOUNT, -1)

        if (!existingCatId.isNullOrBlank()) {
          // Second tap completes 2-tap cash expense (Category -> Amount)
          triggerQuickLog(context, amount, existingCatId, existingCatName ?: "")
        } else if (currentAmt == amount) {
          // Toggle off if tapped twice
          prefs.edit().remove(WidgetPrefsStore.KEY_SELECTED_AMOUNT).apply()
          updateAllWidgets(context)
        } else {
          // First tap highlights amount and pulses categories
          prefs.edit()
            .putInt(WidgetPrefsStore.KEY_SELECTED_AMOUNT, amount)
            .remove(WidgetPrefsStore.KEY_UNDO_TX_ID)
            .apply()
          updateAllWidgets(context)
        }
      }

      ACTION_SELECT_CATEGORY -> {
        val catId = intent.getStringExtra(EXTRA_CATEGORY_ID) ?: return
        val catName = intent.getStringExtra(EXTRA_CATEGORY_NAME) ?: ""
        val existingAmt = prefs.getInt(WidgetPrefsStore.KEY_SELECTED_AMOUNT, -1)
        val currentCatId = prefs.getString(WidgetPrefsStore.KEY_SELECTED_CATEGORY_ID, null)

        if (existingAmt > 0) {
          // Second tap completes 2-tap cash expense (Amount -> Category)
          triggerQuickLog(context, existingAmt, catId, catName)
        } else if (currentCatId == catId) {
          prefs.edit()
            .remove(WidgetPrefsStore.KEY_SELECTED_CATEGORY_ID)
            .remove(WidgetPrefsStore.KEY_SELECTED_CATEGORY_NAME)
            .apply()
          updateAllWidgets(context)
        } else {
          prefs.edit()
            .putString(WidgetPrefsStore.KEY_SELECTED_CATEGORY_ID, catId)
            .putString(WidgetPrefsStore.KEY_SELECTED_CATEGORY_NAME, catName)
            .remove(WidgetPrefsStore.KEY_UNDO_TX_ID)
            .apply()
          updateAllWidgets(context)
        }
      }

      ACTION_UNDO_LAST -> {
        val txId = intent.getStringExtra(EXTRA_TX_ID)
          ?: prefs.getString(WidgetPrefsStore.KEY_UNDO_TX_ID, null)
          ?: return
        prefs.edit()
          .remove(WidgetPrefsStore.KEY_UNDO_TX_ID)
          .remove(WidgetPrefsStore.KEY_UNDO_LABEL)
          .remove(WidgetPrefsStore.KEY_UNDO_EXPIRES_AT)
          .apply()
        updateAllWidgets(context)

        val pending = try { goAsync() } catch (_: Exception) { null }
        dispatchHeadlessTask(
          context,
          Bundle().apply {
            putString("action", "UNDO")
            putString("transactionId", txId)
          },
          pending
        )
      }

      ACTION_REFRESH -> {
        updateAllWidgets(context)
        val pending = try { goAsync() } catch (_: Exception) { null }
        dispatchHeadlessTask(context, Bundle().apply { putString("action", "REFRESH") }, pending)
      }
    }
  }

  private fun triggerQuickLog(context: Context, amount: Int, categoryId: String, categoryName: String) {
    val prefs = WidgetPrefsStore.prefs(context)
    val now = System.currentTimeMillis()
    val fp = "$amount::$categoryId"
    val lastFp = prefs.getString(WidgetPrefsStore.KEY_LAST_LOG_FINGERPRINT, null)
    val lastAt = prefs.getLong(WidgetPrefsStore.KEY_LAST_LOG_AT, 0L)
    if (lastFp == fp && now - lastAt <= DOUBLE_TAP_DEBOUNCE_MS) {
      return
    }

    prefs.edit()
      .putString(WidgetPrefsStore.KEY_LAST_LOG_FINGERPRINT, fp)
      .putLong(WidgetPrefsStore.KEY_LAST_LOG_AT, now)
      .remove(WidgetPrefsStore.KEY_SELECTED_AMOUNT)
      .remove(WidgetPrefsStore.KEY_SELECTED_CATEGORY_ID)
      .remove(WidgetPrefsStore.KEY_SELECTED_CATEGORY_NAME)
      .apply()
    updateAllWidgets(context)

    val pending = try { goAsync() } catch (_: Exception) { null }
    dispatchHeadlessTask(
      context,
      Bundle().apply {
        putString("action", "LOG_CASH")
        putDouble("amount", amount.toDouble())
        putString("categoryId", categoryId)
        putString("categoryName", categoryName)
      },
      pending
    )
  }
}

class FinancyWidgetRefreshReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context?, intent: Intent?) {
    if (context == null || intent?.action == null) return
    FinancyCashWidgetProvider.updateAllWidgets(context)
    val pending = try { goAsync() } catch (_: Exception) { null }
    FinancyCashWidgetProvider.dispatchHeadlessTask(
      context,
      Bundle().apply { putString("action", "REFRESH") },
      pending
    )
  }
}
