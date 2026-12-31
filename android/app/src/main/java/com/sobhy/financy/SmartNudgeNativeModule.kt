package com.sobhy.financy

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import com.facebook.react.uimanager.ViewManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native Android Smart Nudge store, alarm scheduler, notification poster,
 * and action dispatcher.
 *
 * Replaces expo-notifications' JS TaskManager background-response pipeline on
 * Android for Quick Log (RemoteInput), No Spend Today, Snooze 2h, and Dismiss
 * so actions complete reliably even when the app process is killed and the
 * Android RemoteInput loading spinner clears immediately in native code.
 */
object SmartNudgeStore {
  private const val TAG = "FinancySmartNudge"
  private const val PREFS_NAME = "financy_smart_nudges_native_v1"
  private const val KEY_SCHEDULED_NUDGES = "scheduled_nudges_map"
  private const val KEY_PENDING_ACTIONS = "pending_nudge_actions"
  private const val KEY_CLAIMED_KEYS = "claimed_response_keys"

  const val CHANNEL_ID = "financy_smart_nudges"
  const val CHANNEL_NAME = "Smart Reminders"
  const val NOTIFICATION_TAG = "financy_smart_nudge"
  const val RESULT_NOTIFICATION_TAG = "financy_smart_nudge_result"
  const val KEY_QUICK_REPLY_TEXT = "financy_quick_reply_text"

  const val ACTION_FIRE_NUDGE = "com.sobhy.financy.ACTION_FIRE_SMART_NUDGE"
  const val ACTION_QUICK_REPLY = "com.sobhy.financy.ACTION_NUDGE_QUICK_REPLY"
  const val ACTION_CLEAN_DAY = "com.sobhy.financy.ACTION_NUDGE_CLEAN_DAY"
  const val ACTION_SNOOZE = "com.sobhy.financy.ACTION_NUDGE_SNOOZE"
  const val ACTION_DISMISS = "com.sobhy.financy.ACTION_NUDGE_DISMISS"

  const val EXTRA_IDENTIFIER = "identifier"
  const val EXTRA_NOTIF_INT_ID = "notifIntId"
  const val EXTRA_ACTION_ID = "actionIdentifier"
  const val EXTRA_TEMPLATE_ID = "templateId"
  const val EXTRA_INTENT = "intent"
  const val EXTRA_TONE = "tone"
  const val EXTRA_TRIGGER = "trigger"
  const val EXTRA_SCHEDULED_AT_MS = "scheduledAtMs"

  const val JS_ACTION_QUICK_REPLY = "NUDGE_QUICK_REPLY"
  const val JS_ACTION_CLEAN_DAY = "NUDGE_CLEAN_DAY"
  const val JS_ACTION_SNOOZE = "NUDGE_SNOOZE"
  const val JS_ACTION_DISMISS = "expo.modules.notifications.actions.DISMISS"

  private const val HEADLESS_TASK_NAME = "NudgeActionHeadlessTask"
  // Strictly inside Android's 10-second BroadcastReceiver.goAsync() budget so
  // pendingResult.finish() is guaranteed to run before any ANR threshold.
  private const val HEADLESS_GO_ASYNC_BUDGET_MS = 8_500L
  private const val HEADLESS_TASK_TIMEOUT_MS = 8_500L
  private const val HEADLESS_WAKE_LOCK_TIMEOUT_MS = 9_500L
  private const val HEADLESS_WAKE_LOCK_TAG = "Financy:SmartNudgeHeadless"

  fun prefs(context: Context): SharedPreferences =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  fun notificationIntId(identifier: String): Int = identifier.hashCode()

  private fun requestCodeFor(identifier: String, suffix: String): Int =
    "$identifier::$suffix".hashCode()

  private fun loadScheduledMap(context: Context): JSONObject {
    val raw = prefs(context).getString(KEY_SCHEDULED_NUDGES, null) ?: return JSONObject()
    return try {
      JSONObject(raw)
    } catch (_: Exception) {
      JSONObject()
    }
  }

  private fun saveScheduledMap(context: Context, map: JSONObject) {
    prefs(context).edit().putString(KEY_SCHEDULED_NUDGES, map.toString()).commit()
  }

  fun ensureChannel(context: Context, isMinimal: Boolean) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
    val channel = NotificationChannel(
      CHANNEL_ID,
      CHANNEL_NAME,
      NotificationManager.IMPORTANCE_DEFAULT,
    ).apply {
      lockscreenVisibility = if (isMinimal) {
        NotificationCompat.VISIBILITY_PRIVATE
      } else {
        NotificationCompat.VISIBILITY_PUBLIC
      }
      enableVibration(true)
    }
    nm.createNotificationChannel(channel)
  }

  fun scheduleNudge(context: Context, payload: JSONObject) {
    val identifier = payload.optString("identifier", "").trim()
    val scheduledAtMs = payload.optLong("scheduledAtMs", 0L)
    if (identifier.isEmpty() || scheduledAtMs <= 0L) return

    val map = loadScheduledMap(context)
    map.put(identifier, payload)
    saveScheduledMap(context, map)
    scheduleAlarm(context, identifier, scheduledAtMs)
  }

  fun getScheduledPayload(context: Context, identifier: String): JSONObject? {
    val map = loadScheduledMap(context)
    return map.optJSONObject(identifier)
  }

  fun removeScheduledPayload(context: Context, identifier: String) {
    val map = loadScheduledMap(context)
    if (map.has(identifier)) {
      map.remove(identifier)
      saveScheduledMap(context, map)
    }
  }

  fun getAllScheduledAsJson(context: Context): String {
    val map = loadScheduledMap(context)
    val nowMs = System.currentTimeMillis()
    val result = JSONArray()
    val keys = map.keys()
    while (keys.hasNext()) {
      val id = keys.next()
      val obj = map.optJSONObject(id) ?: continue
      val scheduledAtMs = obj.optLong("scheduledAtMs", 0L)
      if (scheduledAtMs > nowMs) {
        result.put(obj)
      }
    }
    return result.toString()
  }

  fun cancelScheduledNudges(context: Context, includeSnooze: Boolean) {
    val map = loadScheduledMap(context)
    val keep = JSONObject()
    val keys = map.keys()
    while (keys.hasNext()) {
      val id = keys.next()
      val isSnooze = id.startsWith("smart-nudge-snooze-")
      if (!includeSnooze && isSnooze) {
        map.optJSONObject(id)?.let { keep.put(id, it) }
      } else {
        cancelAlarm(context, id)
      }
    }
    saveScheduledMap(context, keep)
  }

  fun rescheduleAllFutureAlarms(context: Context) {
    val map = loadScheduledMap(context)
    val nowMs = System.currentTimeMillis()
    val keep = JSONObject()
    val keys = map.keys()
    while (keys.hasNext()) {
      val id = keys.next()
      val obj = map.optJSONObject(id) ?: continue
      val scheduledAtMs = obj.optLong("scheduledAtMs", 0L)
      if (scheduledAtMs > nowMs - 60_000L) {
        keep.put(id, obj)
        scheduleAlarm(context, id, maxOf(scheduledAtMs, nowMs + 5_000L))
      }
    }
    saveScheduledMap(context, keep)
  }

  private fun buildAlarmPendingIntent(context: Context, identifier: String): PendingIntent {
    val intent = Intent(context.applicationContext, FinancyNudgeAlarmReceiver::class.java).apply {
      action = ACTION_FIRE_NUDGE
      putExtra(EXTRA_IDENTIFIER, identifier)
    }
    val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    return PendingIntent.getBroadcast(
      context.applicationContext,
      requestCodeFor(identifier, "alarm"),
      intent,
      flags,
    )
  }

  fun scheduleAlarm(context: Context, identifier: String, triggerAtMs: Long) {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    val pi = buildAlarmPendingIntent(context, identifier)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        alarmManager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
      } else {
        alarmManager.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
      }
    } catch (e: Exception) {
      Log.w(TAG, "setAndAllowWhileIdle failed, falling back to set(): ${e.message}")
      try {
        alarmManager.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
      } catch (inner: Exception) {
        Log.e(TAG, "Failed to schedule nudge alarm: ${inner.message}")
      }
    }
  }

  fun cancelAlarm(context: Context, identifier: String) {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    val pi = buildAlarmPendingIntent(context, identifier)
    try {
      alarmManager.cancel(pi)
      pi.cancel()
    } catch (_: Exception) {}
  }

  fun postNudgeNotification(context: Context, payload: JSONObject) {
    val appCtx = context.applicationContext
    val identifier = payload.optString("identifier", "smart-nudge-${System.currentTimeMillis()}")
    val title = payload.optString("title", "Financy reminder")
    val body = payload.optString("body", "Log a cash spend in two taps.")
    val isMinimal = payload.optString("lockScreenDetail", "minimal") != "full"
    val primaryQuickAction = payload.optString("primaryQuickAction", "quick_cash")
    val templateId = payload.optString("templateId", "")
    val intentName = payload.optString("intent", "cash_capture")
    val tone = payload.optString("tone", "playful")
    val trigger = payload.optString("trigger", "")
    val scheduledAtMs = payload.optLong("scheduledAtMs", System.currentTimeMillis())
    val notifIntId = notificationIntId(identifier)

    ensureChannel(appCtx, isMinimal)

    val manager = NotificationManagerCompat.from(appCtx)
    if (!manager.areNotificationsEnabled()) {
      return
    }

    val tapIntent = Intent(appCtx, MainActivity::class.java).apply {
      action = Intent.ACTION_VIEW
      data = Uri.parse("financy://quick-add?wallet=cash&focus=amount")
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val contentPi = PendingIntent.getActivity(
      appCtx,
      requestCodeFor(identifier, "content"),
      tapIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    fun buildActionBroadcastIntent(actionName: String, jsActionId: String): Intent =
      Intent(appCtx, FinancyNudgeActionReceiver::class.java).apply {
        action = actionName
        putExtra(EXTRA_IDENTIFIER, identifier)
        putExtra(EXTRA_NOTIF_INT_ID, notifIntId)
        putExtra(EXTRA_ACTION_ID, jsActionId)
        putExtra(EXTRA_TEMPLATE_ID, templateId)
        putExtra(EXTRA_INTENT, intentName)
        putExtra(EXTRA_TONE, tone)
        putExtra(EXTRA_TRIGGER, trigger)
        putExtra(EXTRA_SCHEDULED_AT_MS, scheduledAtMs)
      }

    val deletePi = PendingIntent.getBroadcast(
      appCtx,
      requestCodeFor(identifier, "dismiss"),
      buildActionBroadcastIntent(ACTION_DISMISS, JS_ACTION_DISMISS),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val cleanDayPi = PendingIntent.getBroadcast(
      appCtx,
      requestCodeFor(identifier, "clean_day"),
      buildActionBroadcastIntent(ACTION_CLEAN_DAY, JS_ACTION_CLEAN_DAY),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val snoozePi = PendingIntent.getBroadcast(
      appCtx,
      requestCodeFor(identifier, "snooze"),
      buildActionBroadcastIntent(ACTION_SNOOZE, JS_ACTION_SNOOZE),
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

    val smallIcon = if (appCtx.applicationInfo.icon != 0) {
      appCtx.applicationInfo.icon
    } else {
      android.R.drawable.ic_dialog_info
    }

    val builder = NotificationCompat.Builder(appCtx, CHANNEL_ID)
      .setSmallIcon(smallIcon)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setVisibility(
        if (isMinimal) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC
      )
      .setAutoCancel(true)
      .setDefaults(NotificationCompat.DEFAULT_SOUND)
      .setContentIntent(contentPi)
      .setDeleteIntent(deletePi)

    // Action 1: Primary Quick Action (Quick Log RemoteInput OR Voice)
    if (primaryQuickAction == "voice") {
      val voiceIntent = Intent(appCtx, MainActivity::class.java).apply {
        action = Intent.ACTION_VIEW
        data = Uri.parse("financy://voice-capture")
        flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
      }
      val voicePi = PendingIntent.getActivity(
        appCtx,
        requestCodeFor(identifier, "voice"),
        voiceIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
      )
      builder.addAction(NotificationCompat.Action.Builder(0, "Voice", voicePi).build())
    } else {
      val replyFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
      } else {
        PendingIntent.FLAG_UPDATE_CURRENT
      }
      val replyPi = PendingIntent.getBroadcast(
        appCtx,
        requestCodeFor(identifier, "quick_reply"),
        buildActionBroadcastIntent(ACTION_QUICK_REPLY, JS_ACTION_QUICK_REPLY),
        replyFlags,
      )
      val remoteInput = RemoteInput.Builder(KEY_QUICK_REPLY_TEXT)
        .setLabel("e.g. Transport 70")
        .build()
      val quickReplyAction = NotificationCompat.Action.Builder(0, "Quick Log", replyPi)
        .addRemoteInput(remoteInput)
        .setAllowGeneratedReplies(false)
        .build()
      builder.addAction(quickReplyAction)
    }

    // Action 2: No Spend Yet
    builder.addAction(NotificationCompat.Action.Builder(0, "No Spend Yet", cleanDayPi).build())

    // Action 3: Snooze 2h
    builder.addAction(NotificationCompat.Action.Builder(0, "Snooze 2h", snoozePi).build())

    try {
      manager.notify(NOTIFICATION_TAG, notifIntId, builder.build())
    } catch (se: SecurityException) {
      Log.w(TAG, "POST_NOTIFICATIONS denied; skipping nudge display: ${se.message}")
    }
  }

  fun postResultNotification(
    context: Context,
    identifier: String,
    title: String,
    body: String,
    deepLinkUrl: String,
    isMinimal: Boolean,
  ) {
    val appCtx = context.applicationContext
    ensureChannel(appCtx, isMinimal)
    val manager = NotificationManagerCompat.from(appCtx)
    if (!manager.areNotificationsEnabled()) return

    val tapIntent = Intent(appCtx, MainActivity::class.java).apply {
      action = Intent.ACTION_VIEW
      data = Uri.parse(deepLinkUrl.ifBlank { "financy://pending-review" })
      flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
    }
    val contentPi = PendingIntent.getActivity(
      appCtx,
      requestCodeFor(identifier, "result"),
      tapIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val smallIcon = if (appCtx.applicationInfo.icon != 0) {
      appCtx.applicationInfo.icon
    } else {
      android.R.drawable.ic_dialog_info
    }

    val notification = NotificationCompat.Builder(appCtx, CHANNEL_ID)
      .setSmallIcon(smallIcon)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(NotificationCompat.PRIORITY_DEFAULT)
      .setVisibility(
        if (isMinimal) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC
      )
      .setAutoCancel(true)
      .setSilent(true)
      .setContentIntent(contentPi)
      .build()

    try {
      manager.notify(RESULT_NOTIFICATION_TAG, notificationIntId(identifier), notification)
    } catch (se: SecurityException) {
      Log.w(TAG, "POST_NOTIFICATIONS denied for result notification: ${se.message}")
    }
  }

  fun dismissNotification(context: Context, identifier: String) {
    try {
      NotificationManagerCompat.from(context.applicationContext)
        .cancel(NOTIFICATION_TAG, notificationIntId(identifier))
    } catch (_: Exception) {}
  }

  @Synchronized
  fun isResponseHandled(context: Context, responseKey: String): Boolean {
    if (responseKey.isBlank()) return false
    val raw = prefs(context).getString(KEY_CLAIMED_KEYS, null)
    val list = try {
      if (raw.isNullOrBlank()) JSONArray() else JSONArray(raw)
    } catch (_: Exception) {
      JSONArray()
    }
    for (i in 0 until list.length()) {
      if (list.optString(i) == responseKey) return true
    }
    return false
  }

  @Synchronized
  fun markResponseHandled(context: Context, responseKey: String): Boolean {
    if (responseKey.isBlank()) return false
    val raw = prefs(context).getString(KEY_CLAIMED_KEYS, null)
    val list = try {
      if (raw.isNullOrBlank()) JSONArray() else JSONArray(raw)
    } catch (_: Exception) {
      JSONArray()
    }
    for (i in 0 until list.length()) {
      if (list.optString(i) == responseKey) return false
    }
    val next = JSONArray()
    val start = maxOf(0, list.length() - 119)
    for (i in start until list.length()) {
      next.put(list.optString(i))
    }
    next.put(responseKey)
    prefs(context).edit().putString(KEY_CLAIMED_KEYS, next.toString()).commit()
    return true
  }

  @Synchronized
  fun releaseNativeResponseKey(context: Context, responseKey: String) {
    if (responseKey.isBlank()) return
    val raw = prefs(context).getString(KEY_CLAIMED_KEYS, null) ?: return
    val list = try {
      JSONArray(raw)
    } catch (_: Exception) {
      return
    }
    val next = JSONArray()
    for (i in 0 until list.length()) {
      val item = list.optString(i)
      if (item != responseKey) {
        next.put(item)
      }
    }
    prefs(context).edit().putString(KEY_CLAIMED_KEYS, next.toString()).commit()
  }

  /**
   * Durably enqueues a pending Smart Nudge action using synchronous commit().
   * Returns false if the action was already handled/acknowledged OR is already
   * queued pending execution, without permanently claiming before JS succeeds.
   */
  @Synchronized
  fun enqueuePendingAction(context: Context, actionJson: JSONObject): Boolean {
    val responseKey = actionJson.optString("responseKey", "")
    if (responseKey.isNotBlank() && isResponseHandled(context, responseKey)) {
      return false
    }
    val raw = prefs(context).getString(KEY_PENDING_ACTIONS, null)
    val list = try {
      if (raw.isNullOrBlank()) JSONArray() else JSONArray(raw)
    } catch (_: Exception) {
      JSONArray()
    }
    for (i in 0 until list.length()) {
      if (list.optJSONObject(i)?.optString("responseKey") == responseKey) {
        return false
      }
    }
    val next = JSONArray()
    val start = maxOf(0, list.length() - 39)
    for (i in start until list.length()) {
      next.put(list.get(i))
    }
    next.put(actionJson)
    prefs(context).edit().putString(KEY_PENDING_ACTIONS, next.toString()).commit()
    return true
  }

  @Synchronized
  fun getPendingActionsJson(context: Context): String =
    prefs(context).getString(KEY_PENDING_ACTIONS, "[]") ?: "[]"

  /**
   * Atomically removes the action from pending queue AND marks its responseKey
   * permanently handled only AFTER JS has finished handling it. Uses synchronous
   * commit() so ack state survives immediate process death.
   */
  @Synchronized
  fun acknowledgePendingAction(context: Context, responseKey: String) {
    val sp = prefs(context)
    val rawPending = sp.getString(KEY_PENDING_ACTIONS, null)
    val nextPending = JSONArray()
    if (!rawPending.isNullOrBlank()) {
      try {
        val list = JSONArray(rawPending)
        for (i in 0 until list.length()) {
          val item = list.optJSONObject(i) ?: continue
          if (item.optString("responseKey") != responseKey) {
            nextPending.put(item)
          }
        }
      } catch (_: Exception) {}
    }

    val rawHandled = sp.getString(KEY_CLAIMED_KEYS, null)
    val handledList = try {
      if (rawHandled.isNullOrBlank()) JSONArray() else JSONArray(rawHandled)
    } catch (_: Exception) {
      JSONArray()
    }
    var alreadyHandled = false
    for (i in 0 until handledList.length()) {
      if (handledList.optString(i) == responseKey) {
        alreadyHandled = true
        break
      }
    }
    val nextHandled = JSONArray()
    val start = maxOf(0, handledList.length() - 119)
    for (i in start until handledList.length()) {
      nextHandled.put(handledList.optString(i))
    }
    if (!alreadyHandled && responseKey.isNotBlank()) {
      nextHandled.put(responseKey)
    }

    sp.edit()
      .putString(KEY_PENDING_ACTIONS, nextPending.toString())
      .putString(KEY_CLAIMED_KEYS, nextHandled.toString())
      .commit()
  }

  @Synchronized
  fun clearAllState(context: Context) {
    cancelScheduledNudges(context, true)
    prefs(context).edit().clear().commit()
  }

  fun dispatchActionHeadlessTask(
    context: Context,
    bundle: Bundle,
    pendingResult: BroadcastReceiver.PendingResult?,
  ) {
    val appCtx = context.applicationContext
    val finished = AtomicBoolean(false)
    val mainHandler = Handler(Looper.getMainLooper())

    // Timed partial wake lock released explicitly on ALL exit paths (and capped
    // by timeout even if the process dies unexpectedly).
    val wakeLock: PowerManager.WakeLock? = try {
      val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
      pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, HEADLESS_WAKE_LOCK_TAG)?.apply {
        setReferenceCounted(false)
        acquire(HEADLESS_WAKE_LOCK_TIMEOUT_MS)
      }
    } catch (e: Exception) {
      Log.w(TAG, "Could not acquire timed wake lock: ${e.message}")
      null
    }

    var activeReactHost: com.facebook.react.ReactHost? = null
    var activeInstanceListener: ReactInstanceEventListener? = null
    var activeTaskContext: HeadlessJsTaskContext? = null
    var activeTaskListener: HeadlessJsTaskEventListener? = null
    var timeoutRunnable: Runnable? = null

    fun finishOnce(reason: String) {
      if (!finished.compareAndSet(false, true)) return
      timeoutRunnable?.let { mainHandler.removeCallbacks(it) }
      timeoutRunnable = null

      val host = activeReactHost
      val instListener = activeInstanceListener
      activeInstanceListener = null
      if (host != null && instListener != null) {
        try {
          host.removeReactInstanceEventListener(instListener)
        } catch (_: Exception) {}
      }

      val taskCtx = activeTaskContext
      val tListener = activeTaskListener
      activeTaskListener = null
      if (taskCtx != null && tListener != null) {
        try {
          taskCtx.removeTaskEventListener(tListener)
        } catch (_: Exception) {}
      }

      try {
        if (wakeLock?.isHeld == true) {
          wakeLock.release()
        }
      } catch (_: Exception) {}

      try {
        pendingResult?.finish()
      } catch (_: Exception) {}

      if (reason != "completed") {
        Log.w(TAG, "Headless Smart Nudge dispatch exited ($reason); pending action remains queued if unacknowledged.")
      }
    }

    val app = appCtx as? ReactApplication
    val reactHost = app?.reactHost
    if (reactHost == null) {
      finishOnce("no_react_host")
      return
    }
    activeReactHost = reactHost

    // Failsafe timeout strictly within Android's 10s goAsync() budget so neither
    // pendingResult nor the wake lock can ever leak if React init hangs or fails.
    val failsafe = Runnable {
      finishOnce("go_async_timeout")
    }
    timeoutRunnable = failsafe
    mainHandler.postDelayed(failsafe, HEADLESS_GO_ASYNC_BUDGET_MS)

    UiThreadUtil.runOnUiThread {
      if (finished.get()) return@runOnUiThread
      try {
        val currentContext = reactHost.currentReactContext
        if (currentContext != null) {
          startTaskOnContext(
            reactContext = currentContext,
            bundle = bundle,
            onTaskRegistered = { ctx, listener ->
              activeTaskContext = ctx
              activeTaskListener = listener
            },
            finishOnce = ::finishOnce,
          )
        } else {
          val listener = object : ReactInstanceEventListener {
            override fun onReactContextInitialized(reactContext: ReactContext) {
              if (finished.get()) return
              try {
                reactHost.removeReactInstanceEventListener(this)
              } catch (_: Exception) {}
              activeInstanceListener = null
              startTaskOnContext(
                reactContext = reactContext,
                bundle = bundle,
                onTaskRegistered = { ctx, taskListener ->
                  activeTaskContext = ctx
                  activeTaskListener = taskListener
                },
                finishOnce = ::finishOnce,
              )
            }
          }
          activeInstanceListener = listener
          reactHost.addReactInstanceEventListener(listener)
          reactHost.start()
        }
      } catch (e: Exception) {
        Log.e(TAG, "Failed to initialize ReactHost for $HEADLESS_TASK_NAME", e)
        finishOnce("react_init_failed")
      }
    }
  }

  private fun startTaskOnContext(
    reactContext: ReactContext,
    bundle: Bundle,
    onTaskRegistered: (HeadlessJsTaskContext, HeadlessJsTaskEventListener) -> Unit,
    finishOnce: (String) -> Unit,
  ) {
    try {
      val taskConfig = HeadlessJsTaskConfig(
        HEADLESS_TASK_NAME,
        Arguments.fromBundle(bundle),
        HEADLESS_TASK_TIMEOUT_MS,
        true,
      )
      val headlessJsTaskContext = HeadlessJsTaskContext.getInstance(reactContext)
      var targetTaskId = -1
      val taskListener = object : HeadlessJsTaskEventListener {
        override fun onHeadlessJsTaskStart(taskId: Int) {}
        override fun onHeadlessJsTaskFinish(taskId: Int) {
          if (taskId == targetTaskId) {
            finishOnce("completed")
          }
        }
      }
      onTaskRegistered(headlessJsTaskContext, taskListener)
      headlessJsTaskContext.addTaskEventListener(taskListener)
      UiThreadUtil.runOnUiThread {
        try {
          targetTaskId = headlessJsTaskContext.startTask(taskConfig)
        } catch (e: Exception) {
          Log.e(TAG, "Failed to start $HEADLESS_TASK_NAME", e)
          finishOnce("start_task_failed")
        }
      }
    } catch (e: Exception) {
      Log.e(TAG, "Error starting $HEADLESS_TASK_NAME", e)
      finishOnce("task_setup_failed")
    }
  }
}

/**
 * Non-exported receiver triggered by AlarmManager when a scheduled Smart Nudge
 * is due. Displays the native notification with RemoteInput + Snooze + No Spend.
 */
class FinancyNudgeAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context?, intent: Intent?) {
    if (context == null || intent?.action != SmartNudgeStore.ACTION_FIRE_NUDGE) return
    val identifier = intent.getStringExtra(SmartNudgeStore.EXTRA_IDENTIFIER) ?: return
    val payload = SmartNudgeStore.getScheduledPayload(context, identifier) ?: return
    SmartNudgeStore.removeScheduledPayload(context, identifier)
    SmartNudgeStore.postNudgeNotification(context, payload)
  }
}

/**
 * Non-exported receiver handling Smart Nudge notification actions natively:
 * - Quick Log (RemoteInput direct text reply)
 * - No Spend Today
 * - Snooze 2h
 * - Dismiss (swipe-away deleteIntent)
 *
 * Immediately cancels the notification in native code so Android's RemoteInput
 * loading spinner clears at once even when the app is killed, durably queues
 * the action, and dispatches NudgeActionHeadlessTask via ReactHost.
 */
class FinancyNudgeActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context?, intent: Intent?) {
    if (context == null || intent == null) return
    val action = intent.action ?: return
    if (
      action != SmartNudgeStore.ACTION_QUICK_REPLY &&
      action != SmartNudgeStore.ACTION_CLEAN_DAY &&
      action != SmartNudgeStore.ACTION_SNOOZE &&
      action != SmartNudgeStore.ACTION_DISMISS
    ) {
      return
    }

    val identifier = intent.getStringExtra(SmartNudgeStore.EXTRA_IDENTIFIER) ?: return
    val notifIntId = intent.getIntExtra(
      SmartNudgeStore.EXTRA_NOTIF_INT_ID,
      SmartNudgeStore.notificationIntId(identifier),
    )
    val jsActionId = intent.getStringExtra(SmartNudgeStore.EXTRA_ACTION_ID) ?: when (action) {
      SmartNudgeStore.ACTION_QUICK_REPLY -> SmartNudgeStore.JS_ACTION_QUICK_REPLY
      SmartNudgeStore.ACTION_CLEAN_DAY -> SmartNudgeStore.JS_ACTION_CLEAN_DAY
      SmartNudgeStore.ACTION_SNOOZE -> SmartNudgeStore.JS_ACTION_SNOOZE
      else -> SmartNudgeStore.JS_ACTION_DISMISS
    }

    // 1. Immediately cancel the notification in native code (<1ms) AND sweep
    //    again after 250ms so Android / Samsung OneUI RemoteInput commit never
    //    leaves the notification lingering in the shade.
    val appCtx = context.applicationContext
    val dismissNow = {
      try {
        val mgr = NotificationManagerCompat.from(appCtx)
        mgr.cancel(SmartNudgeStore.NOTIFICATION_TAG, notifIntId)
        mgr.cancel(notifIntId)
      } catch (_: Exception) {}
    }
    dismissNow()
    try {
      Handler(Looper.getMainLooper()).postDelayed(dismissNow, 250L)
    } catch (_: Exception) {}

    val userText = if (action == SmartNudgeStore.ACTION_QUICK_REPLY) {
      RemoteInput.getResultsFromIntent(intent)
        ?.getCharSequence(SmartNudgeStore.KEY_QUICK_REPLY_TEXT)
        ?.toString()
        ?.trim()
        ?: ""
    } else {
      ""
    }

    // Empty Quick Log reply: dismiss spinner and open Quick Add instead of no-op.
    if (action == SmartNudgeStore.ACTION_QUICK_REPLY && userText.isEmpty()) {
      try {
        val openIntent = Intent(context.applicationContext, MainActivity::class.java).apply {
          this.action = Intent.ACTION_VIEW
          data = Uri.parse("financy://quick-add?wallet=cash&focus=amount")
          flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
        }
        context.applicationContext.startActivity(openIntent)
      } catch (_: Exception) {}
      return
    }

    val responseKey = "$identifier::$jsActionId"
    if (SmartNudgeStore.isResponseHandled(context, responseKey)) {
      return
    }

    val receivedAtMs = System.currentTimeMillis()
    val templateId = intent.getStringExtra(SmartNudgeStore.EXTRA_TEMPLATE_ID) ?: ""
    val intentName = intent.getStringExtra(SmartNudgeStore.EXTRA_INTENT) ?: "cash_capture"
    val tone = intent.getStringExtra(SmartNudgeStore.EXTRA_TONE) ?: "playful"
    val trigger = intent.getStringExtra(SmartNudgeStore.EXTRA_TRIGGER) ?: ""
    val scheduledAtMs = intent.getLongExtra(SmartNudgeStore.EXTRA_SCHEDULED_AT_MS, receivedAtMs)

    val actionJson = JSONObject().apply {
      put("responseKey", responseKey)
      put("nudgeId", identifier)
      put("actionIdentifier", jsActionId)
      put("userText", userText)
      put("templateId", templateId)
      put("intent", intentName)
      put("tone", tone)
      put("trigger", trigger)
      put("scheduledAtMs", scheduledAtMs)
      put("receivedAtMs", receivedAtMs)
    }
    // Enqueue durably with commit() BEFORE headless dispatch; permanent claim is
    // recorded only on acknowledgePendingAction() after JS succeeds so failures
    // never silently drop the action.
    if (!SmartNudgeStore.enqueuePendingAction(context, actionJson)) {
      return
    }

    val bundle = Bundle().apply {
      putString("responseKey", responseKey)
      putString("nudgeId", identifier)
      putString("actionIdentifier", jsActionId)
      putString("userText", userText)
      putString("templateId", templateId)
      putString("intent", intentName)
      putString("tone", tone)
      putString("trigger", trigger)
      putDouble("scheduledAtMs", scheduledAtMs.toDouble())
      putDouble("receivedAtMs", receivedAtMs.toDouble())
    }

    val pendingResult = try {
      goAsync()
    } catch (_: Exception) {
      null
    }
    SmartNudgeStore.dispatchActionHeadlessTask(context, bundle, pendingResult)
  }
}

class SmartNudgeNativeModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  override fun getName(): String = "SmartNudgeNativeModule"

  @ReactMethod
  fun scheduleNudge(payloadJson: String, promise: Promise) {
    try {
      SmartNudgeStore.scheduleNudge(reactContext, JSONObject(payloadJson))
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_SCHEDULE", e)
    }
  }

  @ReactMethod
  fun showNudgeNow(payloadJson: String, promise: Promise) {
    try {
      SmartNudgeStore.postNudgeNotification(reactContext, JSONObject(payloadJson))
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_SHOW", e)
    }
  }

  @ReactMethod
  fun cancelScheduledNudges(includeSnooze: Boolean, promise: Promise) {
    try {
      SmartNudgeStore.cancelScheduledNudges(reactContext, includeSnooze)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_CANCEL", e)
    }
  }

  @ReactMethod
  fun getScheduledNudges(promise: Promise) {
    try {
      promise.resolve(SmartNudgeStore.getAllScheduledAsJson(reactContext))
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_LIST", e)
    }
  }

  @ReactMethod
  fun showResultNotification(
    identifier: String,
    title: String,
    body: String,
    deepLinkUrl: String,
    isMinimal: Boolean,
    promise: Promise,
  ) {
    try {
      SmartNudgeStore.postResultNotification(
        reactContext,
        identifier,
        title,
        body,
        deepLinkUrl,
        isMinimal,
      )
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_RESULT", e)
    }
  }

  @ReactMethod
  fun dismissNudgeNotification(identifier: String, promise: Promise) {
    try {
      SmartNudgeStore.dismissNotification(reactContext, identifier)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_DISMISS", e)
    }
  }

  @ReactMethod
  fun getPendingActions(promise: Promise) {
    try {
      promise.resolve(SmartNudgeStore.getPendingActionsJson(reactContext))
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_PENDING", e)
    }
  }

  @ReactMethod
  fun acknowledgePendingAction(responseKey: String, promise: Promise) {
    try {
      SmartNudgeStore.acknowledgePendingAction(reactContext, responseKey)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_ACK", e)
    }
  }

  @ReactMethod
  fun clearAllState(promise: Promise) {
    try {
      SmartNudgeStore.clearAllState(reactContext)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ERR_NUDGE_CLEAR", e)
    }
  }
}

class SmartNudgeNativePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
    listOf(SmartNudgeNativeModule(reactContext))

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
